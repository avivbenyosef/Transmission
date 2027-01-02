<p align="center">
  <img src="Assets/icon-preview.png" alt="Transmission app icon" width="160">
</p>

<h1 align="center">Transmission</h1>

A webcam app for macOS with two ways to leave a video call. Hold two fingers
to your forehead to dissolve into streaks of light, or reach both arms straight up
to get pulled up by a tractor beam. The room stays on screen for a beat,
then Transmission leaves the call.

**Preview with `V` (teleport) or `B` (abduction).** Neither preview hangs up.
Choose **Active exit** to enable one gesture at a time. The choice is saved.
Outside Practice mode, the selected gesture can leave a real call, even
without OBS. You need OBS Virtual Camera for other people
to see you disappear.

## Demo

https://github.com/user-attachments/assets/81c0d150-ef71-4e22-b721-9cb4233501dc

## Build and run

Requires macOS, Google Chrome, Python 3.9+, Node.js and npm. Run from Terminal
in the project directory. On first launch, the script downloads MediaPipe and
its face, hand, pose and segmentation models. Subsequent launches use the local copies.

```sh
./run.sh
```

On first launch:

1. Allow camera access in Chrome. Choose your physical webcam, not OBS Virtual Camera.
2. Press `S` (**Scan Room**) and step completely out of view for five seconds.
3. When the panel says **Room locked**, sit back down and press `V` to preview.
4. Turn on **Practice mode** and hold your index and middle fingertips against
   your forehead for about half a second. Curl your other fingers.
5. After returning, select **Alien abduction** under **Active exit**.
   Reach both arms straight up and hold until the beam lifts you.
   Start with your shoulders and elbows visible. Your hands can go above
   the frame. If the camera sees your elbows rise through the top edge,
   it remembers the reach for up to 750 ms while your shoulders stay visible.
   Finger position and palm direction don't matter.

Keep the camera window open. Covering it with another window is fine, but
minimizing it freezes the picture. Press `Ctrl+C` in Terminal to stop the server.

### Show the effect to other people

Install [OBS Studio](https://obsproject.com/) or use Homebrew:

```sh
brew install --cask obs
```

1. Open OBS, grant **Screen & System Audio Recording** when prompted, then
   quit and reopen OBS.
2. Click **Start Virtual Camera**. If macOS asks for approval, enable
   **OBS Virtual Camera** in **System Settings → General → Login Items & Extensions
   → Camera Extensions**, then reopen OBS.
3. In **Settings → Video**, set both resolutions to `1280×720`.
4. Under **Sources → + → macOS Screen Capture**, choose **Window Capture**.
   Select **[Google Chrome] Vanish Cam** (the current window title) and
   uncheck **Show Cursor**.
5. Right-click the source and choose **Transform → Edit Transform**. Set
   **Positional Alignment** to **Bottom Left** and **Position** to X `0`,
   Y `720` to crop out the title bar.
6. Click **Start Virtual Camera** if it isn't running. In your call app,
   select **OBS Virtual Camera** instead of your webcam.

If OBS is closed, `./run.sh` starts it with the virtual camera on. If OBS is
already open, start the virtual camera yourself. After reopening the camera
window or restarting your Mac, double-click the OBS source and reselect the window.

### Let Transmission leave a call

macOS assigns permissions to the app that launched the server. If you ran
`./run.sh` from Terminal, grant them to Terminal.

- **Google Meet:** Allow Terminal to control Chrome or Search when prompted.
  In Search, also enable **Settings → Developer → Let scripts change a tab's address**.
- **Zoom and Slack:** Enable Terminal in **System Settings → Privacy & Security
  → Accessibility** and allow access to System Events when prompted.

Run `python3 calls.py` during a call to check detection without leaving.
Confirm the **Will end** line in the panel before turning off **Practice mode**.

## Behavior and limits

- `V` previews teleport, `B` previews abduction, `R` brings you back, and `A`
  arms or disarms the selected gesture. Previews don't change the selection.
- `D` shows tracking for the active exit. For abduction, each shoulder number
  matches a hint. Green arms are ready; orange arms need adjustment.
  **Reached overhead** means the tracker recognized an arm leaving through the top.
  `H` pins the panel. OBS captures both overlays.
- `S` starts a new scan or cancels the countdown. The scan stays in memory.
  Rescan after moving the camera, switching cameras or reloading the page.
  Without a scan, Transmission learns the visible background as you move.
- Each vanish matches the scan's brightness to the visible room. By default,
  the camera stays live around your silhouette. If shadows give you away,
  uncheck **Keep background live while gone** to use the full scan instead.
- The detector masks people, not identities. Someone walking behind you may
  disappear too. The sound plays on your speakers, not through the virtual camera.
- **Meet:** Transmission closes matching tabs in Chrome and loads a blank page
  in matching Search tabs. This affects **all matching tabs**, including pre-join
  screens. Close unrelated Meet tabs before using the gesture.
- **Zoom:** Transmission chooses **Leave meeting**, never **End meeting for all**.
  If you're the host, you may still need to assign a new host.
- **Slack:** Transmission looks for a window titled `Huddle: …` before sending
  the leave shortcut. That title hasn't been verified in a live huddle.
  Both Slack and Zoom automation depend on English interface labels.

## Structure

```text
run.sh                       # Start the local server, Chrome window and OBS
setup.sh                     # Download the runtime and models
server.py                    # Serve the app and local call controls
calls.py                     # Detect and leave calls on macOS
public/
  index.html                 # Camera window and controls
  style.css                  # Preview and settings panel
  app.js                     # Camera, room scan, gesture bindings and call controls
  gesture.js                 # Recognize gestures from landmarks
  sequence.js                # Hold, exit, hang-up event and return
  effects/teleport.js        # Teleport visuals, sound and animation durations
  effects/abduction.js       # Tractor beam, lift and return
  effects/abduction-sound.js # Synthesized beam hum and pitch sweep
  drawing.js                 # Shared canvas and interpolation helpers
  exposure.js                # Match the scan to the current room brightness
test/
  gesture.test.mjs
  sequence.test.mjs
  exposure.test.mjs
  page.check.mjs
```

Chrome processes camera frames locally. The Python server listens on
`127.0.0.1:4747` and handles call detection and hang-up requests.

`bindings` in `app.js` pairs each detector with its effect. Only the selected
detector runs. Switching exits during a hold cancels that hold.
Once the exit starts, the same effect plays through the return.

Each effect supplies `vanishMs`, `appearMs`, `drawCharge`, `drawVanish`,
`drawAppear` and `playSound`. Drawing methods receive a canvas context,
the current frame (including `drawRoom` and `cutPerson`) and progress from
0 to 1. Only `app.js` decides whether to act on a hang-up event.

## Checks

```sh
npm test
node test/page.check.mjs /path/to/person.y4m
```

The unit tests cover gesture detection, effect timing and brightness matching.
The page check needs the downloaded models and a Y4M clip of a person. It uses
headless Chrome, a fake camera and a dry-run server. With no argument it looks
for `test/fixtures/person.y4m`, which isn't included in the repository.

### Hands-on acceptance test

1. Scan the empty room, then press `V`. Check that the lighting stays consistent
   and no silhouette remains. Press `R` to return.
2. Press `B` to check that only you lift off, then try both gestures in
   **Practice mode**. Confirm that you disappear and the
   call stays connected.
3. Select **OBS Virtual Camera** in a call preview. Cover the camera window
   without minimizing it and check that the picture keeps moving.
4. In a solo test call, verify **Will end**, turn off **Practice mode** and
   repeat the gesture. The empty room should appear before you leave.
