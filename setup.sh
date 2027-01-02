#!/bin/bash
# Downloads the MediaPipe runtime and models into public/vendor so the app runs offline.
set -euo pipefail
cd "$(dirname "$0")"
V=public/vendor
TV_VERSION=1.5.0
mkdir -p "$V/models" "$V/tasks-vision"
if [ ! -f "$V/tasks-vision/vision_bundle.mjs" ]; then
  tmp=$(mktemp -d)
  (cd "$tmp" && npm pack --silent "@mediapipe/tasks-vision@$TV_VERSION" >/dev/null && tar -xzf mediapipe-tasks-vision-*.tgz)
  cp "$tmp/package/vision_bundle.mjs" "$V/tasks-vision/"
  cp -R "$tmp/package/wasm" "$V/tasks-vision/"
  cp "$tmp/package/vision.d.ts" "$V/tasks-vision/" 2>/dev/null || true
  rm -rf "$tmp"
fi
base=https://storage.googleapis.com/mediapipe-models
fetch() {
  [ -s "$V/models/$1" ] && return 0
  curl -fsSL -o "$V/models/$1.part" "$2"
  mv "$V/models/$1.part" "$V/models/$1"
}
fetch face_landmarker.task "$base/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
fetch hand_landmarker.task "$base/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
fetch pose_landmarker_lite.task "$base/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
fetch selfie_multiclass_256x256.tflite "$base/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite"
echo "vendor files ready"
