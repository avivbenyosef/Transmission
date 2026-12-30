#!/bin/bash
# Starts Vanish Cam: the local server, the camera window, and the OBS virtual camera when OBS is installed.
# Run it from Terminal. macOS gives the call-control permissions to the app that starts it.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${VANISH_PORT:-4747}"
URL="http://127.0.0.1:$PORT/"
PROFILE="$HOME/Library/Application Support/VanishCam/chrome-profile"

[ -f public/vendor/tasks-vision/vision_bundle.mjs ] || ./setup.sh

# True when the program that answers on the port is Vanish Cam, not something else.
is_ours() {
  local page
  page=$(curl -fsS --max-time 2 "$URL" 2>/dev/null) || return 1
  [[ $page == *'name="vanish-token"'* ]]
}

if is_ours; then
  echo "Vanish Cam is already running on port $PORT. Opening the window only."
  SERVER=""
elif curl -s --max-time 2 -o /dev/null "$URL"; then
  echo "Port $PORT is used by another program. Start with another port: VANISH_PORT=4750 ./run.sh"
  exit 1
else
  # VANISH_DRY_RUN=1 reports the call that would end, but does not end it.
  python3 server.py --port "$PORT" ${VANISH_DRY_RUN:+--dry-run} &
  SERVER=$!
  trap 'kill "$SERVER" 2>/dev/null || true' EXIT INT TERM
  started=""
  for _ in $(seq 1 50); do
    kill -0 "$SERVER" 2>/dev/null || { echo "The server did not start."; exit 1; }
    if is_ours; then started=1; break; fi
    sleep 0.1
  done
  [ -n "$started" ] || { echo "The server did not answer on port $PORT."; exit 1; }
fi

# A separate Chrome profile is required. Chrome ignores these switches when they are
# added to a profile that is already running, and without the first one the picture
# freezes as soon as another window covers this one.
mkdir -p "$PROFILE"
open -na "Google Chrome" --args \
  --user-data-dir="$PROFILE" \
  --app="$URL" \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-background-timer-throttling \
  --autoplay-policy=no-user-gesture-required \
  --no-first-run --no-default-browser-check \
  --window-size=1280,748

if [ -d /Applications/OBS.app ]; then
  if ! pgrep -xq OBS; then
    open -a OBS --args --startvirtualcam --disable-missing-files-check
    echo "Started OBS with its virtual camera."
  else
    echo "OBS is already running. If its virtual camera is off, click Start Virtual Camera in OBS."
  fi
else
  echo "OBS is not installed. The gesture still ends your call, but people in the call will not see the effect."
  echo "See README.md, section 'Let the call see the effect'."
fi

if [ -n "$SERVER" ]; then
  echo "Vanish Cam is running. Do not minimize its window (covering it is fine). Press Ctrl+C here to stop."
  wait "$SERVER"
else
  echo "The window is open. The server runs in the Terminal window that started it first."
fi
