# Vanish Cam

Put two fingers on your forehead and hold. You vanish from the picture, then the call ends.

Works with Zoom, Slack huddles and Google Meet (in Chrome or in the Search browser) on macOS.

## Try it now (1 minute, no install)

1. Run `./run.sh` from Terminal.
2. Allow the camera when Chrome asks.
3. Press S (Scan Room) and step completely out of frame for 5 seconds. Return when the panel says Room locked. S cancels a countdown or starts a fresh scan. Rescan after moving the camera, switching cameras or reloading. The snapshot stays in memory only. Without a scan the app learns the background automatically.
4. Put your index and middle fingertips on your forehead and hold for about half a second.

Without a call running, the app shows "No active call found" and nothing else happens.

Press `V` to preview. The camera stays live around your silhouette; the scan fills
the area you block. Keep the camera still. The detector masks people, not identities,
so another person entering the frame can disappear too.
Each vanish matches the scan's brightness to the visible room before the effect starts.
If a cast shadow gives away the effect, uncheck **Keep background
live while gone** to show the full frozen scan instead. No rescan is needed.

Keys in the window: `V` test the effect (never ends a call), `R` come back, `A` arm or disarm,
`D` show what the tracker sees, `H` pin the settings panel.

## Let it end your calls

The first real hang-up needs macOS permissions for Terminal (the app that started `run.sh`):

- Zoom and Slack: System Settings > Privacy & Security > Accessibility > turn on Terminal.
- Google Meet: macOS asks once to let Terminal control Google Chrome or Search. Click Allow.
- Google Meet in Search: also turn on Settings > Developer > "Let scripts change a tab's address" in Search.
  Search has no script command to close a tab, so the app leaves the call by loading a blank page in the Meet tab.

Check it safely during a real call: run `python3 calls.py`. It prints the call it would end and changes nothing.
The settings panel shows the same thing in its "Will end" line.

## Let the call see the effect

Call apps read a camera, so the effect must be published as one. OBS Studio does that.
One-time setup, about 10 minutes:

1. `brew update && brew install --cask obs`
2. Open OBS. When macOS asks, allow Screen & System Audio Recording, then reopen OBS.
3. Click Start Virtual Camera. When macOS asks, open System Settings > General >
   Login Items & Extensions > Camera Extensions, turn on OBS Virtual Camera, then reopen OBS.
4. In OBS: Settings > Video > set both resolutions to 1280x720.
5. Run `./run.sh`, then in OBS: Sources > + > macOS Screen Capture > Method "Window Capture" >
   Window "[Google Chrome] Vanish Cam" > untick "Show cursor".
6. Right-click the source > Transform > Edit Transform > Positional Alignment "Bottom Left",
   Position X 0, Y 720. This pushes the window title bar out of the picture.
7. Click Start Virtual Camera in OBS.
8. In Zoom, Slack and Meet, pick the camera "OBS Virtual Camera".

After that, `./run.sh` starts OBS with its virtual camera on, when OBS is closed.
When OBS is already open, click Start Virtual Camera yourself.

After you close the Vanish Cam window or restart the Mac, OBS loses the window:
double-click the source in OBS and pick "[Google Chrome] Vanish Cam" again.

## Limits

- Do not minimize the Vanish Cam window. A minimized window stops drawing and the call sees a
  frozen picture. Covering it with other windows is fine. The app sends a notification when this happens.
- The sound plays on your speakers only.
- Zoom, as the host: the app chooses "Leave meeting", never "End meeting for all". If Zoom then asks
  you to pick a new host, the app stops there.
- Google Meet: the app closes the Meet tab in Chrome, or blanks it in Search. It does the same to a Meet tab that is on the pre-join screen.
- Zoom and Slack control reads English button names.
- Slack: the app leaves a huddle only when it sees a Slack window titled "Huddle: ...". That title is not
  confirmed in a live huddle yet. When it does not match, the app sends nothing, so it can never start a huddle.

## Tests

- `npm test`: gesture and state logic.
- `node test/page.check.mjs`: the whole page in headless Chrome with a fake camera.
