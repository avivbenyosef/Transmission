"""Finds the call that is active on this Mac and leaves it. Standard library only.

    detect()  -> {"target": "zoom" | "slack" | "meet" | None, "label": str, "note": str}
    hang_up() -> {"ok": bool, "target": ..., "message": str}

macOS permissions go to the app that started this Python process
(Terminal.app when you run it from Terminal):
  Zoom, Slack : Accessibility, and Automation > System Events
  Google Meet : Automation > Google Chrome, or Automation > Search
                (Search also needs Settings > Developer > "Let scripts change a tab's address")

Run `python3 calls.py` during a call to see what would be ended. It changes nothing.
"""
import ctypes
import ctypes.util
import json
import os
import re
import struct
import subprocess
import threading
import time

ZOOM, SLACK, MEET = "zoom", "slack", "meet"

# Meeting-code URLs only: https://meet.google.com/abc-defg-hij (+ optional ?query)
MEET_CALL_RE = r"^https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}([/?#]|$)"
CHROME_MAIN_RE = re.compile(r"^\s*(\d+)\s+(\S.*?/Google Chrome\.app/Contents/MacOS/Google Chrome)(\s.*)?$")


class HangupError(RuntimeError):
    pass


def _osa(script, *args, lang="AppleScript", timeout=25):
    p = subprocess.run(["/usr/bin/osascript", "-l", lang, "-e", script, *map(str, args)],
                       capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        err = p.stderr.strip()
        if ("-1719" in err or "-25211" in err or "assistive access" in err
                or "(1002)" in err or "not allowed to send keystrokes" in err):
            raise PermissionError("Accessibility is not granted to the responsible app: " + err)
        if "-1743" in err:
            raise PermissionError("Automation (Apple Events) consent was denied: " + err)
        raise HangupError(err)
    return p.stdout.strip()


def _running(exact_name):
    return subprocess.run(["/usr/bin/pgrep", "-x", exact_name], capture_output=True).returncode == 0


# --------------------------------------------------------------------------
# Microphone signal (CoreAudio process objects, macOS 14.4+). No TCC permission.
# Returns the bundle ids of the processes that currently run audio input.
# --------------------------------------------------------------------------
def _mic_users():
    try:
        ca = ctypes.CDLL(ctypes.util.find_library("CoreAudio"))
        cf = ctypes.CDLL(ctypes.util.find_library("CoreFoundation"))
        u32, vp = ctypes.c_uint32, ctypes.c_void_p
        fcc = lambda s: struct.unpack(">I", s.encode())[0]

        class Addr(ctypes.Structure):
            _fields_ = [("sel", u32), ("scope", u32), ("elem", u32)]

        ca.AudioObjectGetPropertyDataSize.argtypes = [u32, ctypes.POINTER(Addr), u32, vp, ctypes.POINTER(u32)]
        ca.AudioObjectGetPropertyData.argtypes = [u32, ctypes.POINTER(Addr), u32, vp, ctypes.POINTER(u32), vp]
        cf.CFStringGetCString.argtypes = [vp, ctypes.c_char_p, ctypes.c_long, u32]
        cf.CFRelease.argtypes = [vp]

        def get(obj, sel, ctype):
            val, size = ctype(), u32(ctypes.sizeof(ctype))
            err = ca.AudioObjectGetPropertyData(obj, ctypes.byref(Addr(fcc(sel), fcc("glob"), 0)), 0, None,
                                                ctypes.byref(size), ctypes.byref(val))
            return None if err else val

        addr, size = Addr(fcc("prs#"), fcc("glob"), 0), u32(0)       # kAudioHardwarePropertyProcessObjectList
        if ca.AudioObjectGetPropertyDataSize(1, ctypes.byref(addr), 0, None, ctypes.byref(size)):
            return set()
        objs = (u32 * (size.value // 4))()
        if ca.AudioObjectGetPropertyData(1, ctypes.byref(addr), 0, None, ctypes.byref(size), objs):
            return set()
        users = set()
        for obj in objs:
            running = get(obj, "piri", u32)                          # kAudioProcessPropertyIsRunningInput
            if not (running and running.value):
                continue
            ref = get(obj, "pbid", vp)                               # kAudioProcessPropertyBundleID
            if ref and ref.value:
                buf = ctypes.create_string_buffer(512)
                if cf.CFStringGetCString(ref, buf, 512, 0x08000100):
                    users.add(buf.value.decode())
                cf.CFRelease(ref)
        return users
    except Exception:
        return set()


def _mic_used_by(prefix):
    return any(b.startswith(prefix) for b in _mic_users())


# --------------------------------------------------------------------------
# Zoom (UI scripting through System Events; needs Accessibility)
# --------------------------------------------------------------------------
ZOOM_AS = r'''
on run argv
	set mode to item 1 of argv -- "detect" | "leave" | "end_all"
	if not my inMeeting() then return "no-meeting"
	if mode is "detect" then return "meeting"

	set how to my requestLeave()
	if how is "" then return "error:no-leave-control"

	set clicked to false
	repeat 40 times
		delay 0.15
		if not my inMeeting() then return "left:" & how
		if not clicked then
			if mode is "end_all" then
				set clicked to my clickButton({"End meeting for all", "End webinar for all"})
			end if
			if not clicked then set clicked to my clickButton({"Leave meeting", "Leave webinar"})
		end if
	end repeat
	if clicked then return "error:still-in-meeting-after-confirm"
	return "error:confirm-button-not-found"
end run

on zoomProcs()
	tell application "System Events"
		return (every application process whose bundle identifier is "us.zoom.xos" or bundle identifier is "us.zoom.ZoomMeeting")
	end tell
end zoomProcs

on isMeetingWindowName(n)
	return (n contains "Zoom Meeting") or (n contains "Zoom Webinar")
end isMeetingWindowName

on inMeeting()
	tell application "System Events"
		repeat with p in my zoomProcs()
			try
				if exists (menu bar item "Meeting" of menu bar 1 of p) then return true
			end try
			repeat with w in (windows of p)
				try
					if my isMeetingWindowName((name of w) as text) then return true
				end try
			end repeat
		end repeat
	end tell
	return false
end inMeeting

-- Ask Zoom to leave. Opens the leave prompt, or leaves at once when
-- "Ask me to confirm when I leave a meeting" is off.
on requestLeave()
	tell application "System Events"
		-- 1. red close button of the meeting window (same action as Cmd+W)
		repeat with p in my zoomProcs()
			repeat with w in (windows of p)
				try
					if my isMeetingWindowName((name of w) as text) then
						click (first button of w whose subrole is "AXCloseButton")
						return "close-button"
					end if
				end try
			end repeat
		end repeat
		-- 2. Zoom status item in the macOS menu bar (needs "Add Zoom Workplace to MacOS menu bar")
		repeat with p in my zoomProcs()
			repeat with label in {"Leave meeting", "End meeting"}
				try
					set mi to menu item (contents of label) of menu 1 of menu bar item 1 of menu bar 2 of p
					if exists mi then
						click mi
						return "status-menu"
					end if
				end try
			end repeat
		end repeat
		-- 3. last resort: focus the meeting window and send Cmd+W
		repeat with p in my zoomProcs()
			repeat with w in (windows of p)
				try
					if my isMeetingWindowName((name of w) as text) then
						set frontmost of p to true
						perform action "AXRaise" of w
						delay 0.3
						if not (frontmost of p) then return ""
						keystroke "w" using {command down}
						return "cmd-w"
					end if
				end try
			end repeat
		end repeat
	end tell
	return ""
end requestLeave

on buttonLabel(e)
	tell application "System Events"
		repeat with getter in {1, 2, 3}
			try
				if (contents of getter) is 1 then set n to (name of e) as text
				if (contents of getter) is 2 then set n to (title of e) as text
				if (contents of getter) is 3 then set n to (description of e) as text
				if n is not "" then return n
			end try
		end repeat
	end tell
	return ""
end buttonLabel

-- Click the first button whose label equals one of the labels (AppleScript
-- text comparison ignores case). Windows other than the meeting window first.
on clickButton(labels)
	tell application "System Events"
		repeat with pass in {1, 2}
			repeat with p in my zoomProcs()
				repeat with w in (windows of p)
					try
						set wn to ""
						try
							set wn to (name of w) as text
						end try
						set isMeetingWindow to my isMeetingWindowName(wn)
						if ((contents of pass) is 1 and not isMeetingWindow) or ((contents of pass) is 2 and isMeetingWindow) then
							repeat with e in (entire contents of w)
								try
									if class of e is button then
										set n to my buttonLabel(e)
										repeat with l in labels
											if n is (contents of l) then
												click e
												return true
											end if
										end repeat
									end if
								end try
							end repeat
						end if
					end try
				end repeat
			end repeat
		end repeat
	end tell
	return false
end clickButton
'''


def _zoom(mode):
    return _osa(ZOOM_AS, mode, timeout=40)


# --------------------------------------------------------------------------
# Slack huddle (System Events; needs Accessibility)
# --------------------------------------------------------------------------
SLACK_AS = r'''
on run argv
	set mode to item 1 of argv -- "detect" | "leave"
	tell application "System Events"
		set ps to (every application process whose bundle identifier is "com.tinyspeck.slackmacgap")
		if (count of ps) is 0 then return "not-running"
		set p to item 1 of ps
		if mode is "detect" then
			repeat with w in (windows of p)
				try
					if ((name of w) as text) starts with "Huddle:" then return "huddle-window"
				end try
			end repeat
			return "no-huddle-window"
		end if
		set frontmost of p to true
		delay 0.4
		if not (frontmost of p) then return "error:slack-not-frontmost"
		keystroke "h" using {command down, shift down}
		return "sent"
	end tell
end run
'''


def _slack_huddle_window():
    """True / False / None (unknown). True only when Slack shows a window titled "Huddle: ..."."""
    try:
        return _osa(SLACK_AS, "detect") == "huddle-window"
    except PermissionError:
        return None


def _slack_in_huddle():
    """True / False / None (unknown). Mic first: it needs no permission."""
    if _mic_used_by("com.tinyspeck.slackmacgap"):
        return True
    return _slack_huddle_window()


# --------------------------------------------------------------------------
# Google Meet (Apple Events to Chrome, addressed by PID; needs Automation only)
# --------------------------------------------------------------------------
MEET_JXA = r'''
function run(argv) {
  var app = Application(parseInt(argv[0], 10));   // by PID: never launches Chrome, picks one instance
  var re = new RegExp(argv[1]);
  var doClose = argv[2] === "close";
  var hits = [];
  app.windows().forEach(function (w) {
    w.tabs().forEach(function (t) {
      var url = t.url();
      if (re.test(url)) {
        hits.push({url: url, title: t.title()});
        if (doClose) { t.close(); }
      }
    });
  });
  return JSON.stringify(hits);
}
'''


def _chrome_pids():
    """PIDs of Chrome browser (main) processes. The Vanish Cam window's own Chrome is skipped:
    asking it would make macOS show a "control Google Chrome" prompt to people who do not use Chrome."""
    out = subprocess.run(["/bin/ps", "-axww", "-o", "pid=,command="], capture_output=True, text=True).stdout
    pids = []
    for line in out.splitlines():
        m = CHROME_MAIN_RE.match(line)
        if not m:
            continue
        rest = m.group(3) or ""
        if "--type=" in rest:
            continue
        if "--headless" in rest or "VanishCam/chrome-profile" in rest:
            continue
        pids.append(int(m.group(1)))
    return pids


def _meet_tabs(close=False):
    hits = []
    for pid in _chrome_pids():
        # One Chrome that does not answer must not hide a Meet tab in another one.
        try:
            out = _osa(MEET_JXA, pid, MEET_CALL_RE, "close" if close else "list", lang="JavaScript")
            hits += json.loads(out or "[]")
        except (HangupError, subprocess.TimeoutExpired, ValueError):
            continue
    return hits


# --------------------------------------------------------------------------
# Google Meet in the Search browser (Apple Events; needs Automation only)
# Search lets a script read tab addresses. It has no "close tab" command, so the
# call is left by loading about:blank in the Meet tab. Search allows that only with
# Settings > Developer > "Let scripts change a tab's address" turned on.
# --------------------------------------------------------------------------
SEARCH_ID = "com.officecommun.search"
SEARCH_SETTING_NOTE = (
    "Turn on Settings > Developer > \"Let scripts change a tab's address\" in Search "
    "so Vanish Cam can leave a Google Meet call there."
)
SEARCH_AS = r'''
on run argv
	set mode to item 1 of argv -- "list" | "leave"
	if application id "com.officecommun.search" is not running then return ""
	set hits to {}
	tell application id "com.officecommun.search"
		repeat with w in (get windows)
			set theTabs to {}
			try
				set theTabs to (get tabs of w)
			end try
			repeat with t in theTabs
				set u to ""
				try
					set u to (URL of t) as text
				end try
				if my isMeetCallURL(u) then
					if mode is "leave" then set URL of t to "about:blank"
					set end of hits to u
				end if
			end repeat
		end repeat
	end tell
	set AppleScript's text item delimiters to linefeed
	return hits as text
end run

on isMeetCallURL(u)
	set prefix to "https://meet.google.com/"
	set n to length of prefix
	if u does not start with prefix then return false
	if (length of u) < n + 12 then return false
	if (length of u) > n + 12 then
		if character (n + 13) of u is not in {"?", "/", "#"} then return false
	end if
	set code to text (n + 1) thru (n + 12) of u
	if character 4 of code is not "-" or character 9 of code is not "-" then return false
	repeat with i in {1, 2, 3, 5, 6, 7, 8, 10, 11, 12}
		if character i of code is not in "abcdefghijklmnopqrstuvwxyz" then return false
	end repeat
	return true
end isMeetCallURL
'''


def _search_installed():
    return os.path.isdir("/Applications/Search.app")


def _search_meet_tabs(leave=False):
    """Addresses of the Google Meet call tabs in Search. With leave, each one loads about:blank."""
    if not _search_installed() or not _running("Search"):
        return []
    out = _osa(SEARCH_AS, "leave" if leave else "list")
    return [line for line in out.splitlines() if line]


# --------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------
LABELS = {ZOOM: "Zoom meeting", SLACK: "Slack huddle", MEET: "Google Meet tab"}
ACCESS_NOTE = (
    "Allow Accessibility for the app that started Vanish Cam (System Settings > "
    "Privacy & Security > Accessibility) so it can end Zoom and Slack calls."
)

_lock = threading.Lock()


def _find():
    """Returns (target, note). Read-only."""
    note = ""
    if _running("zoom.us"):
        try:
            if _zoom("detect") == "meeting":
                return ZOOM, note
        except PermissionError:
            note = ACCESS_NOTE
            # Without Accessibility, a Zoom process that records audio is the best sign of a meeting.
            if _mic_used_by("us.zoom."):
                return ZOOM, note
        except (HangupError, subprocess.TimeoutExpired):
            pass
    if _running("Slack"):
        try:
            huddle = _slack_in_huddle()
        except (HangupError, subprocess.TimeoutExpired):
            huddle = False
        if huddle is None:
            note = ACCESS_NOTE
        elif huddle:
            return SLACK, note
    for browser, tabs in (("Google Chrome", _meet_tabs), ("Search", _search_meet_tabs)):
        try:
            if tabs():
                return MEET, note
        except PermissionError:
            note = "Allow Vanish Cam to control %s (System Settings > Privacy & Security > Automation)." % browser
        except (HangupError, subprocess.TimeoutExpired, ValueError):
            pass
    return None, note


def detect():
    target, note = _find()
    return {"target": target, "label": LABELS.get(target, ""), "note": note}


def _quiet(tabs):
    try:
        return tabs()
    except (PermissionError, HangupError, subprocess.TimeoutExpired, ValueError):
        return []


def _leave_meet():
    """Leaves Google Meet in every browser that has a call tab open."""
    left = False
    problem = ""
    if _quiet(_meet_tabs):
        _meet_tabs(close=True)
        left = True
    if _quiet(_search_meet_tabs):
        try:
            _search_meet_tabs(leave=True)
            left = True
        except HangupError as error:
            # Search refuses the change while its developer setting is off.
            problem = "%s (%s)" % (SEARCH_SETTING_NOTE, error)
    time.sleep(0.8)
    if _quiet(_meet_tabs) or _quiet(_search_meet_tabs):
        return False, problem or "A Google Meet tab is still open"
    if left:
        return True, "Left the Google Meet call"
    return False, problem or "No Google Meet tab was found"


def _leave(target):
    if target == ZOOM:
        result = _zoom("leave")
        if result.startswith("left"):
            return True, "Left the Zoom meeting"
        return False, "Zoom did not leave the meeting (%s)" % result

    if target == SLACK:
        # Cmd+Shift+H is a toggle. It starts a huddle when none is active, so it is sent once and only when sure.
        if not _slack_huddle_window():
            return False, "No Slack huddle window was found, so nothing was sent"
        result = _osa(SLACK_AS, "leave")
        if result != "sent":
            return False, "Slack did not take the shortcut (%s)" % result
        for _ in range(20):
            time.sleep(0.25)
            if not _slack_in_huddle():
                return True, "Left the Slack huddle"
        return False, "The shortcut was sent, but the Slack huddle still looks active"

    if target == MEET:
        return _leave_meet()

    raise ValueError("unknown target: %r" % (target,))


def hang_up(dry_run=False):
    """Leaves the active call. With dry_run it only reports the call it would leave."""
    if not _lock.acquire(blocking=False):
        return {"ok": False, "target": None, "message": "A hang-up is already running"}
    try:
        target, note = _find()
        if target is None:
            return {"ok": False, "target": None, "message": note or "No active call found"}
        if dry_run:
            return {"ok": True, "target": target, "message": "Dry run: would end the %s" % LABELS[target]}
        try:
            ok, message = _leave(target)
        except PermissionError:
            ok, message = False, ACCESS_NOTE
        except subprocess.TimeoutExpired as error:
            ok, message = False, "Could not end the %s: no answer after %d seconds" % (LABELS[target], error.timeout)
        except HangupError as error:
            ok, message = False, "Could not end the %s: %s" % (LABELS[target], error)
        return {"ok": ok, "target": target, "message": message}
    finally:
        _lock.release()


def notify(text):
    """Shows a macOS notification. Used when the camera window stops drawing."""
    script = 'on run argv\ndisplay notification (item 1 of argv) with title "Vanish Cam"\nend run'
    try:
        _osa(script, text, timeout=10)
        return True
    except (HangupError, PermissionError, subprocess.TimeoutExpired):
        return False


if __name__ == "__main__":
    print(json.dumps({**detect(), "mic": sorted(_mic_users()), "chrome_pids": _chrome_pids()}, indent=2))
