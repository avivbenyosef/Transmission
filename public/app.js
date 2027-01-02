import {
  FilesetResolver,
  FaceLandmarker,
  HandLandmarker,
  PoseLandmarker,
  ImageSegmenter,
} from './vendor/tasks-vision/vision_bundle.mjs';
import { evaluateGesture, createReachTracker, DEFAULTS, HAND } from './gesture.js';
import { createMachine, SEQUENCE_DEFAULTS } from './sequence.js';
import { teleport } from './effects/teleport.js';
import { abduction } from './effects/abduction.js';
import { makeCanvas, smooth } from './drawing.js';
import { roomGain } from './exposure.js';

let token = document.querySelector('meta[name="vanish-token"]').content;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------- settings ----------

const SETTINGS_KEY = 'vanish-cam-settings';
const settings = {
  practice: false,
  liveBackground: true,
  sound: true,
  strict: true,
  debug: false,
  armed: true,
  holdMs: SEQUENCE_DEFAULTS.holdMs,
  tolerance: DEFAULTS.tolerance,
  deviceId: '',
  ...readSettings(),
};

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

// ---------- state ----------

const video = $('cam');
const out = $('out');
const outCtx = out.getContext('2d', { alpha: false });
const debugCanvas = $('debug');
const debugCtx = debugCanvas.getContext('2d');

const bindings = {
  foreheadTouch: { name: 'Teleport', prompt: 'Two fingers on forehead', track: trackForehead, effect: teleport },
  handsRaised: { name: 'Alien abduction', prompt: 'Reach both arms straight up', track: trackArms, effect: abduction },
};
if (!Object.hasOwn(bindings, settings.gesture)) settings.gesture = 'foreheadTouch';
const exits = Object.fromEntries(Object.entries(bindings).map(([id, binding]) => [id, binding.effect]));
const machine = createMachine({ exits, holdMs: settings.holdMs });
const reachTracker = createReachTracker();
machine.setArmed(settings.armed);

let W = 0;
let H = 0;
let stream = null;
let tasks = null;
let running = false;
let lastTimestamp = 0;
let lastFrameAt = 0;
let fpsSmooth = 0;

// Face landmarks often drop while the hand covers the face, so the last face is reused for a short time.
const FACE_MEMORY_MS = 1500;
// While idle a remembered face is trusted only briefly, so a hold cannot start against a face that left.
const FACE_MEMORY_IDLE_MS = 300;
let lastFace = null;
let lastFaceAt = -Infinity;
let lastContact = null;
let lastSpanPx = 80;

// The next "hangup" event is ignored when the effect was started by the test button.
let skipHangup = false;

// ---------- canvases ----------

let plate; // background seen so far. Transparent where the person always stood.
let room; // plate with the holes filled. Frozen when the effect starts.
let scratch; // frame with the person cut out
let person; // frame with the background cut out
let levels = []; // shrinking copies of the plate, used to fill holes
const coverageProbe = makeCanvas(64, 36, { willReadFrequently: true });
let plateCoverage = 0;
let plateLocked = false;
let scanDeadline = 0;

function resetPlate() {
  plate.ctx.clearRect(0, 0, W, H);
  plateCoverage = 0;
  plateLocked = false;
  scanDeadline = 0;
}

function toggleScan() {
  if (!running || machine.state !== 'IDLE') return;
  reachTracker.reset();
  // Cancelling a rescan keeps the previous capture intact.
  scanDeadline = scanDeadline ? 0 : performance.now() + 5000;
  showHud();
  refreshPanel();
}
let roomReady = false;

// Mask buffers, sized to the segmentation model output.
let mask = null;

function allocate(width, height) {
  reachTracker.reset();
  W = width;
  H = height;
  for (const canvas of [out, debugCanvas]) {
    canvas.width = W;
    canvas.height = H;
  }
  // A size change during the effect must not show the person again, so the frozen room is carried over.
  const oldRoom = roomReady ? room : null;
  plate = makeCanvas(W, H);
  room = makeCanvas(W, H, { alpha: false });
  scratch = makeCanvas(W, H);
  person = makeCanvas(W, H);
  levels = [];
  let w = W;
  let h = H;
  while (w > 1 || h > 1) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    levels.push(makeCanvas(w, h, w === 1 && h === 1 ? { willReadFrequently: true } : undefined));
  }
  resetPlate();
  if (oldRoom) room.ctx.drawImage(oldRoom.canvas, 0, 0, W, H);
  roomReady = !!oldRoom;
}

// ---------- segmentation mask ----------

const MASK_LOW = 0.35;
const MASK_HIGH = 0.65;
// The segmenter returns one value per frame pixel. The mask is reduced to about this width before use.
const MASK_WIDTH = 320;
// Extra margin around the person that is never learned as background, in mask pixels.
const DILATE = 6;
// At 720p, hide another ~56px around the body before blending into the live room.
const LIVE_MARGIN = 14;
const LIVE_FEATHER = 12;
const MASK_HOLD_MS = 180;

function allocateMask(w, h) {
  const soft = makeCanvas(w, h);
  const wide = makeCanvas(w, h);
  mask = {
    w,
    h,
    soft,
    wide,
    softImage: soft.ctx.createImageData(w, h),
    wideImage: wide.ctx.createImageData(w, h),
    binary: new Uint8Array(w * h),
    hideUntil: new Float64Array(w * h),
    pass: new Uint8Array(w * h),
    box: null,
    ready: false,
  };
  mask.softImage.data.fill(255);
  mask.wideImage.data.fill(255);
}

/** Receives the background confidence (1 = background) from the segmenter, one value per frame pixel. */
function updateMask(background, sourceW, sourceH, now, live) {
  const step = Math.max(1, Math.ceil(sourceW / MASK_WIDTH));
  const w = Math.floor(sourceW / step);
  const h = Math.floor(sourceH / step);
  if (!w || !h) return;
  if (!mask || mask.w !== w || mask.h !== h) allocateMask(w, h);
  const { binary, pass } = mask;
  const soft = mask.softImage.data;
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0, i = 0; y < h; y++) {
    const sourceRow = y * step * sourceW;
    for (let x = 0; x < w; x++, i++) {
      const p = 1 - background[sourceRow + x * step];
      let alpha = (p - MASK_LOW) / (MASK_HIGH - MASK_LOW);
      alpha = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
      soft[i * 4 + 3] = alpha * alpha * (3 - 2 * alpha) * 255;
      const on = p > 0.15 ? 1 : 0;
      // Bridge short tracking gaps without leaving a permanent trail.
      if (on) mask.hideUntil[i] = now + MASK_HOLD_MS;
      binary[i] = on || (live && mask.hideUntil[i] > now) ? 1 : 0;
      if (on) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  mask.soft.ctx.putImageData(mask.softImage, 0, 0);

  // Distance to the nearest person pixel in each row, then each column.
  // Keep the safety margin fully opaque; feather only OUTSIDE that margin.
  const margin = live ? LIVE_MARGIN : DILATE;
  const limit = margin + (live ? LIVE_FEATHER : 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let distance = limit;
    for (let x = 0; x < w; x++) {
      distance = binary[row + x] ? 0 : Math.min(limit, distance + 1);
      pass[row + x] = distance;
    }
    for (let x = w - 2; x >= 0; x--) {
      pass[row + x] = Math.min(pass[row + x], pass[row + x + 1] + 1);
    }
  }
  const wide = mask.wideImage.data;
  for (let i = w; i < pass.length; i++) {
    pass[i] = Math.min(pass[i], pass[i - w] + 1);
  }
  for (let i = pass.length - 1; i >= 0; i--) {
    if (i + w < pass.length) pass[i] = Math.min(pass[i], pass[i + w] + 1);
    wide[i * 4 + 3] = 255 * (1 - smooth(margin, limit, pass[i]));
  }
  mask.wide.ctx.putImageData(mask.wideImage, 0, 0);
  mask.box =
    maxX >= 0
      ? { x: minX / w, y: minY / h, w: (maxX - minX + 1) / w, h: (maxY - minY + 1) / h }
      : null;
  mask.ready = true;
}

// ---------- background plate ----------

const LEARN_RATE = 0.3;

/** Punch out the person, including a margin for hair and moving fingers. */
function cutBackground() {
  const s = scratch.ctx;
  s.globalCompositeOperation = 'copy';
  s.drawImage(video, 0, 0, W, H);
  s.globalCompositeOperation = 'destination-out';
  s.drawImage(mask.wide.canvas, 0, 0, W, H);
  s.globalCompositeOperation = 'source-over';
  return scratch.canvas;
}

function learnPlate() {
  plate.ctx.globalAlpha = LEARN_RATE;
  plate.ctx.drawImage(cutBackground(), 0, 0);
  plate.ctx.globalAlpha = 1;
}

function drawRoom(ctx) {
  ctx.drawImage(room.canvas, 0, 0);
  // If segmentation drops out, keep the clean room rather than flashing the user.
  if (settings.liveBackground && mask?.ready) ctx.drawImage(cutBackground(), 0, 0);
}

function sampleRoom(source) {
  const { canvas, ctx } = coverageProbe;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

function measureCoverage() {
  const data = sampleRoom(plate.canvas);
  let seen = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 215) seen++;
  plateCoverage = seen / (data.length / 4);
}

/**
 * Builds the empty room from the plate. Areas that were never seen are filled
 * from coarser and coarser averages of the pixels around them.
 */
function buildRoom() {
  if (plateLocked) {
    // Match exposure once per vanish, never modifying the original scan.
    const gain = mask?.ready
      ? roomGain(sampleRoom(plate.canvas), sampleRoom(cutBackground()))
      : 1;
    room.ctx.save();
    room.ctx.filter = `brightness(${gain})`;
    room.ctx.drawImage(plate.canvas, 0, 0);
    room.ctx.restore();
    roomReady = true;
    return;
  }
  measureCoverage();
  const r = room.ctx;
  r.globalAlpha = 1;
  r.globalCompositeOperation = 'source-over';
  if (plateCoverage < 0.05) {
    // Nothing learned yet. A heavy blur of the live frame is the best available stand-in.
    r.filter = 'blur(48px)';
    r.drawImage(video, 0, 0, W, H);
    r.filter = 'none';
    roomReady = true;
    return;
  }
  let source = plate.canvas;
  for (const level of levels) {
    level.ctx.clearRect(0, 0, level.canvas.width, level.canvas.height);
    level.ctx.drawImage(source, 0, 0, level.canvas.width, level.canvas.height);
    source = level.canvas;
  }
  const last = levels[levels.length - 1];
  const [red, green, blue] = last.ctx.getImageData(0, 0, 1, 1).data;
  r.fillStyle = `rgb(${red}, ${green}, ${blue})`;
  r.fillRect(0, 0, W, H);
  r.imageSmoothingEnabled = true;
  r.imageSmoothingQuality = 'high';
  for (let i = levels.length - 1; i >= 0; i--) {
    // Drawn twice so half-covered pixels at the hole edge become solid.
    r.drawImage(levels[i].canvas, 0, 0, W, H);
    r.drawImage(levels[i].canvas, 0, 0, W, H);
  }
  r.drawImage(plate.canvas, 0, 0);
  r.drawImage(plate.canvas, 0, 0);
  roomReady = true;
}

// ---------- effect drawing ----------

function cutPerson() {
  const p = person.ctx;
  p.globalCompositeOperation = 'copy';
  p.drawImage(video, 0, 0, W, H);
  if (mask && mask.ready) {
    p.globalCompositeOperation = 'destination-in';
    p.drawImage(mask.soft.canvas, 0, 0, W, H);
  }
  p.globalCompositeOperation = 'source-over';
  return person.canvas;
}

function effectFrame() {
  return { width: W, height: H, video, mask, contact: lastContact, spanPx: lastSpanPx, drawRoom, cutPerson };
}

function render(snap) {
  const ctx = outCtx;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  switch (snap.state) {
    case 'HOLDING':
      ctx.drawImage(video, 0, 0, W, H);
      machine.effect.drawCharge(ctx, effectFrame(), snap.progress);
      break;
    case 'VANISHING':
      machine.effect.drawVanish(ctx, effectFrame(), snap.progress);
      break;
    case 'GONE':
    case 'DONE':
      drawRoom(ctx);
      break;
    case 'APPEARING':
      machine.effect.drawAppear(ctx, effectFrame(), snap.progress);
      break;
    default:
      ctx.drawImage(video, 0, 0, W, H);
  }
}

function drawArm(ctx, arm, number) {
  const { shoulder, elbow, wrist, ready } = arm;
  ctx.strokeStyle = ctx.fillStyle = ready ? '#57d28b' : '#ffb454';
  ctx.lineWidth = 4;
  for (const [a, b] of [[shoulder, elbow], [elbow, wrist]]) {
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x * W, a.y * H);
    ctx.lineTo(b.x * W, b.y * H);
    ctx.stroke();
  }
  for (const joint of [shoulder, elbow, wrist]) {
    if (!joint) continue;
    ctx.beginPath();
    ctx.arc(joint.x * W, joint.y * H, 7, 0, Math.PI * 2);
    ctx.fill();
  }
  if (shoulder) {
    ctx.font = 'bold 22px Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), shoulder.x * W + 12, shoulder.y * H);
  }
}

function drawDebug(gesture, snap) {
  const ctx = debugCtx;
  ctx.clearRect(0, 0, W, H);
  const frame = gesture.frame;
  if (frame && settings.gesture === 'foreheadTouch') {
    // The frame uses units of image height on both axes.
    ctx.strokeStyle = gesture.id === 'foreheadTouch' ? '#57d28b' : '#7fd4ff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(
      frame.center.x * H,
      frame.center.y * H,
      DEFAULTS.zoneAcross * settings.tolerance * frame.span * H,
      DEFAULTS.zoneAlong * settings.tolerance * frame.span * H,
      Math.atan2(frame.across.y, frame.across.x),
      0,
      Math.PI * 2,
    );
    ctx.stroke();
  }
  for (const hand of gesture.hands || []) {
    for (const [finger, color] of [
      [HAND.INDEX, '#ffd166'],
      [HAND.MIDDLE, '#ffd166'],
      [HAND.RING, '#9fb0ba'],
      [HAND.PINKY, '#9fb0ba'],
    ]) {
      const tip = hand[finger[3]];
      if (!tip) continue;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(tip.x * W, tip.y * H, 7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const lines = [`${snap.state}  ${Math.round(snap.progress * 100)}%`];
  if (gesture.arms) {
    for (const [i, arm] of gesture.arms.entries()) {
      drawArm(ctx, arm, i + 1);
      lines.push(`${arm.ready ? 'OK' : 'NO'} ${i + 1}: ${arm.hint || 'Ready'}`);
    }
  } else if (gesture.hasFace === false) {
    lines.push('NO face in view');
  } else if (gesture.best) {
    for (const [name, ok] of Object.entries(gesture.best.checks)) lines.push(`${ok ? 'yes' : 'NO '}  ${name}`);
  } else if (gesture !== NO_GESTURE) {
    lines.push('no hand');
  }
  ctx.font = '600 20px ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => {
    const y = H - 30 * (lines.length - i) - 12;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    const width = ctx.measureText(line).width + 16;
    ctx.fillRect(W - width - 12, y - 4, width, 28);
    ctx.fillStyle = line.startsWith('NO') ? '#ff8a8f' : '#e8eef2';
    ctx.fillText(line, W - width - 4, y);
  });
}

// ---------- sound ----------

let audio = null;

function ensureAudio() {
  try {
    audio = audio || new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

function playEffectSound(reverse) {
  if (!settings.sound || !audio || audio.state !== 'running') return;
  machine.effect.playSound(audio, reverse, machine.duration(reverse ? 'APPEARING' : 'VANISHING'));
}

// ---------- server calls ----------

async function send(path, method) {
  const response = await fetch(path, {
    method,
    headers: { 'X-Vanish-Token': token, 'Content-Type': 'application/json' },
    body: method === 'POST' ? '{}' : undefined,
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

/** The server makes a new token each time it starts. Reads the current one from the page it serves. */
async function refreshToken() {
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const meta = new DOMParser().parseFromString(html, 'text/html').querySelector('meta[name="vanish-token"]');
    if (!meta || !meta.content || meta.content === token) return false;
    token = meta.content;
    return true;
  } catch {
    return false;
  }
}

async function api(path, method = 'GET') {
  let { response, body } = await send(path, method);
  // After a server restart the token in this page is old. Fetch the new one and try once more.
  if (response.status === 403 && body.message === 'bad token' && (await refreshToken())) {
    ({ response, body } = await send(path, method));
  }
  if (!response.ok) throw new Error(body.message || `HTTP ${response.status}`);
  return body;
}

async function hangUp() {
  try {
    const result = await api('/api/hangup', 'POST');
    toast(result.message || (result.ok ? 'Call ended' : 'No call was ended'));
  } catch (error) {
    toast(`Hang-up failed: ${error.message}`);
  }
  refreshCall();
}

let callBusy = false;
async function refreshCall() {
  if (callBusy) return;
  callBusy = true;
  try {
    const result = await api('/api/detect');
    const found = result.target ? `Will end: ${result.label}` : 'No active call found';
    $('callText').textContent = result.note ? `${found}. ${result.note}` : found;
  } catch (error) {
    $('callText').textContent = `Call check failed: ${error.message}`;
  } finally {
    callBusy = false;
  }
}

// ---------- main loop ----------

function handleEvents(events) {
  for (const event of events) {
    if (event === 'vanish') {
      reachTracker.reset();
      buildRoom();
      playEffectSound(false);
    } else if (event === 'appear') {
      if (!roomReady) buildRoom();
      playEffectSound(true);
    } else if (event === 'hangup') {
      if (skipHangup) {
        toast('Test run: the call was not ended');
      } else if (settings.practice) {
        toast('Practice mode: the call was not ended');
      } else {
        hangUp();
      }
      skipHangup = false;
    }
  }
}

function trackArms(timestamp, now) {
  if (!tasks.pose) return NO_GESTURE;
  const result = tasks.pose.detectForVideo(video, timestamp);
  return reachTracker.update(result.landmarks[0], W / H, now);
}

function trackForehead(timestamp, now) {
  let face = null;
  let hands = [];
  const faceResult = tasks.face.detectForVideo(video, timestamp);
  if (faceResult.faceLandmarks && faceResult.faceLandmarks.length) {
    face = faceResult.faceLandmarks[0];
    lastFace = face;
    lastFaceAt = now;
  } else if (now - lastFaceAt < (machine.state === 'HOLDING' ? FACE_MEMORY_MS : FACE_MEMORY_IDLE_MS)) {
    face = lastFace;
  }
  const handResult = tasks.hands.detectForVideo(video, timestamp);
  if (handResult.landmarks) hands = handResult.landmarks;

  const gesture = evaluateGesture(face, hands, W / H, {
    strict: settings.strict,
    tolerance: settings.tolerance,
  });
  gesture.hands = hands;
  if (gesture.frame) lastSpanPx = gesture.frame.span * H;
  if (gesture.id === 'foreheadTouch') lastContact = gesture.best.contact;
  return gesture;
}

const NO_GESTURE = { match: false, id: null, hasFace: true, frame: null, best: null, hands: [] };

// While idle the models run on a fraction of the frames. This halves the load during a long call.
const IDLE_TRACK_EVERY = 2;
const IDLE_MASK_EVERY = 4;
let frameCount = 0;
let lastGesture = NO_GESTURE;
let lastSnap = { state: 'IDLE', progress: 0 };

function processFrame() {
  if (!running || video.readyState < 2) return;
  // A stopped camera shows one black frame. It must not be learned as background.
  const liveTrack = stream && stream.getVideoTracks()[0];
  if (!liveTrack || liveTrack.readyState !== 'live') return;
  if (video.videoWidth && (video.videoWidth !== W || video.videoHeight !== H)) {
    allocate(video.videoWidth, video.videoHeight);
  }
  if (!W) return;
  const now = performance.now();
  const timestamp = Math.max(lastTimestamp + 1, now);
  lastTimestamp = timestamp;

  frameCount++;
  const before = machine.state;
  const idle = before === 'IDLE';
  const scanning = scanDeadline !== 0;
  if (scanning && now >= scanDeadline && !liveTrack.muted) {
    // Capture a live frame, not the rendered output or tracking overlays.
    plate.ctx.drawImage(video, 0, 0, W, H);
    plateLocked = true;
    plateCoverage = 1;
    scanDeadline = 0;
    lastFace = null;
    lastFaceAt = -Infinity;
    showHud();
    refreshPanel();
  }
  const watching = !scanning && (idle || before === 'HOLDING');
  let gesture = NO_GESTURE;
  if (watching) {
    // The placeholder from an effect state must not be reused: it would tell the machine the gesture was released.
    const skip = idle && lastGesture !== NO_GESTURE && frameCount % IDLE_TRACK_EVERY !== 0;
    gesture = skip ? lastGesture : bindings[settings.gesture].track(timestamp, now);
  }

  // Follow the silhouette on every effect frame, even while the person is hidden.
  const hidden = before === 'GONE' || before === 'DONE';
  const maskDue = idle ? !plateLocked && frameCount % IDLE_MASK_EVERY === 0 : !hidden || settings.liveBackground;
  if (maskDue) {
    if (mask) mask.ready = false;
    tasks.segmenter.segmentForVideo(video, timestamp, (result) => {
      const masks = result.confidenceMasks;
      if (masks && masks.length) {
        updateMask(masks[0].getAsFloat32Array(), masks[0].width, masks[0].height,
          now, settings.liveBackground && !idle);
      }
    });
    if (watching && !plateLocked && mask?.ready) learnPlate();
  }

  const snap = machine.step(now, gesture.id);
  handleEvents(snap.events);
  render(snap);
  if (settings.debug) drawDebug(gesture, snap);

  if (lastFrameAt) {
    const fps = 1000 / Math.max(1, now - lastFrameAt);
    fpsSmooth = fpsSmooth ? fpsSmooth * 0.9 + fps * 0.1 : fps;
  }
  lastFrameAt = now;
  lastGesture = gesture;
  lastSnap = snap;
}

function schedule() {
  if (!running) return;
  if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(loop);
  else requestAnimationFrame(loop);
}

function loop() {
  try {
    processFrame();
  } catch (error) {
    console.error(error);
    toast(`Frame error: ${error.message}`);
  }
  schedule();
}

// When the browser stops delivering frames (hidden window), the sequence must still finish and hang up.
setInterval(() => {
  if (!running) return;
  const now = performance.now();
  if (now - lastFrameAt < 400) return;
  // Nothing can be pending while idle, and a blind step would clear the release guard.
  if (machine.state === 'IDLE') return;
  const snap = machine.step(now, null);
  handleEvents(snap.events);
  lastSnap = snap;
}, 200);

// ---------- camera and models ----------

const isVirtualCamera = (label) => /obs|virtual|snap camera|mmhmm|camo/i.test(label || '');

async function openCamera(deviceId) {
  const constraints = {
    audio: false,
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
  };
  // The old camera keeps running until the new one has opened, so a failed switch changes nothing.
  const next = await navigator.mediaDevices.getUserMedia(constraints);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = next;
  video.srcObject = stream;
  await video.play();
  return stream.getVideoTracks()[0];
}

async function startCamera() {
  let track;
  try {
    track = await openCamera(settings.deviceId);
  } catch (error) {
    if (!settings.deviceId) throw error;
    // The saved camera is gone. Fall back to the default one.
    settings.deviceId = '';
    track = await openCamera('');
  }
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  // Reading our own virtual camera would feed the output back into the input.
  if (!settings.deviceId && isVirtualCamera(track.label)) {
    const real = devices.find((d) => !isVirtualCamera(d.label));
    if (real) track = await openCamera(real.deviceId);
  }
  const select = $('camera');
  select.replaceChildren(
    ...devices.map((device, i) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent = device.label || `Camera ${i + 1}`;
      return option;
    }),
  );
  const active = track.getSettings().deviceId;
  if (active) select.value = active;
  allocate(video.videoWidth || 1280, video.videoHeight || 720);
}

async function createTask(Task, fileset, options) {
  const model = options.baseOptions.modelAssetPath;
  try {
    return await Task.createFromOptions(fileset, {
      ...options,
      baseOptions: { modelAssetPath: model, delegate: 'GPU' },
    });
  } catch (error) {
    console.warn(`GPU start failed for ${model}, using CPU`, error);
    return Task.createFromOptions(fileset, {
      ...options,
      baseOptions: { modelAssetPath: model, delegate: 'CPU' },
    });
  }
}

async function loadTasks() {
  const fileset = await FilesetResolver.forVisionTasks('./vendor/tasks-vision/wasm');
  const face = await createTask(FaceLandmarker, fileset, {
    baseOptions: { modelAssetPath: './vendor/models/face_landmarker.task' },
    runningMode: 'VIDEO',
    numFaces: 1,
  });
  const hands = await createTask(HandLandmarker, fileset, {
    baseOptions: { modelAssetPath: './vendor/models/hand_landmarker.task' },
    runningMode: 'VIDEO',
    numHands: 2,
  });
  const segmenter = await createTask(ImageSegmenter, fileset, {
    baseOptions: { modelAssetPath: './vendor/models/selfie_multiclass_256x256.tflite' },
    runningMode: 'VIDEO',
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  });
  return { fileset, face, hands, segmenter };
}

// Load Pose once on first selection. Never fall back to a different gesture
// while the model is loading or unavailable.
async function loadPoseIfSelected() {
  if (settings.gesture !== 'handsRaised' || !tasks || tasks.pose || tasks.loadingPose) return;
  tasks.loadingPose = true;
  try {
    tasks.pose = await createTask(PoseLandmarker, tasks.fileset, {
      baseOptions: { modelAssetPath: './vendor/models/pose_landmarker_lite.task' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
  } catch (error) {
    console.error('Arm tracking unavailable', error);
    if (settings.gesture === 'handsRaised') toast('Run ./setup.sh and reload to enable arm tracking.');
  } finally {
    tasks.loadingPose = false;
    refreshPanel();
  }
}

async function start() {
  const button = $('startBtn');
  const message = $('startMsg');
  button.disabled = true;
  ensureAudio();
  try {
    message.textContent = 'Opening the camera';
    await startCamera();
    message.textContent = 'Loading the tracking models (about 5 seconds the first time)';
    tasks = tasks || (await loadTasks());
    loadPoseIfSelected();
    running = true;
    $('start').hidden = true;
    $('hud').hidden = false;
    showHud();
    schedule();
    refreshCall();
  } catch (error) {
    console.error(error);
    button.disabled = false;
    message.textContent =
      error.name === 'NotAllowedError'
        ? 'Camera access was blocked. Allow the camera for this page, then press Start again.'
        : `Could not start: ${error.message}`;
  }
}

// ---------- panel ----------

let hudTimer = 0;
let hudPinned = false;

let toastTimer = 0;

function startToastTimer() {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').textContent = '';
    toastTimer = 0;
  }, 8000);
}

function showHud() {
  document.body.classList.add('hud-on');
  clearTimeout(hudTimer);
  if (!hudPinned) hudTimer = setTimeout(hideHud, 3000);
  // A message that arrived while the panel was hidden starts its 8 seconds now.
  if ($('toast').textContent && !toastTimer) startToastTimer();
}

function hideHud() {
  if (!running || hudPinned || scanDeadline) return;
  if ($('hud').matches(':hover')) {
    // Check again later. Without this the panel stays up when the pointer leaves the window.
    clearTimeout(hudTimer);
    hudTimer = setTimeout(hideHud, 1000);
    return;
  }
  document.body.classList.remove('hud-on');
}

/**
 * Stores a message for the panel. It does not show the panel: the call sees this window,
 * and a message often arrives while the call is still live.
 */
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = 0;
  if (document.body.classList.contains('hud-on')) startToastTimer();
}

function statusFor(snap, gesture) {
  if (!machine.armed && snap.state === 'IDLE') return ['off', 'Disarmed'];
  switch (snap.state) {
    case 'HOLDING':
      return ['hold', machine.effect === abduction ? 'Keep both arms up' : 'Hold it'];
    case 'VANISHING':
      return ['gone', machine.effect === abduction ? 'Beaming up' : 'Vanishing'];
    case 'GONE':
      return ['gone', 'Gone'];
    case 'DONE':
      return ['gone', 'Gone. Returning soon'];
    case 'APPEARING':
      return ['hold', 'Returning'];
    default:
      if (settings.gesture === 'handsRaised' && !tasks.pose) {
        return ['', tasks.loadingPose ? 'Loading arm tracking' : 'Arm tracking unavailable'];
      }
      if (gesture.hasFace === false) return ['', 'No face in view'];
      return ['ready', bindings[settings.gesture].prompt];
  }
}

function refreshPanel() {
  if (!running) return;
  const [dot, text] = statusFor(lastSnap, lastGesture);
  $('dot').className = `dot ${dot}`;
  $('statusText').textContent = text;
  const stalled = performance.now() - lastFrameAt > 1000;
  $('fps').textContent = stalled ? 'paused' : `${Math.round(fpsSmooth)} fps`;
  $('armBtn').firstChild.textContent = machine.armed ? 'Disarm ' : 'Arm ';
  $('scanBtn').disabled = machine.state !== 'IDLE';
  $('scanBtn').firstChild.textContent = scanDeadline ? 'Cancel ' : 'Scan Room ';
  $('testBtn').disabled = $('beamBtn').disabled = !!scanDeadline;
  if (scanDeadline) {
    const seconds = Math.ceil((scanDeadline - performance.now()) / 1000);
    $('statusText').textContent = 'Scanning room';
    $('plateText').textContent = seconds > 0 ? `Step out of view: ${seconds}s` : 'Waiting for camera';
    return;
  }
  if (plateLocked) {
    $('plateText').textContent = 'Room locked · S to rescan';
    return;
  }
  if (machine.state === 'IDLE' || machine.state === 'HOLDING') measureCoverage();
  const percent = Math.round(plateCoverage * 100);
  $('plateText').textContent =
    percent >= 97
      ? 'Background learned: 100%'
      : `Background learned: ${percent}%. Lean out of the frame for 2 seconds to finish.`;
}

setInterval(refreshPanel, 500);
setInterval(() => {
  if (running && document.body.classList.contains('hud-on')) refreshCall();
}, 5000);

function preview(id) {
  if (!running || scanDeadline) return;
  ensureAudio();
  if (machine.trigger(performance.now(), id)) skipHangup = true;
}

function comeBack() {
  if (!running) return;
  machine.reset(performance.now());
  skipHangup = false;
}

function toggleArmed() {
  settings.armed = !machine.armed;
  reachTracker.reset();
  lastGesture = NO_GESTURE;
  machine.setArmed(settings.armed);
  // Disarming before the hang-up cancels it and brings the person back.
  if (!settings.armed && (machine.state === 'VANISHING' || machine.state === 'GONE')) comeBack();
  saveSettings();
  refreshPanel();
}

function setDebug(on) {
  settings.debug = on;
  $('debugToggle').checked = on;
  debugCanvas.hidden = !on;
  if (!on) debugCtx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);
  saveSettings();
}

function bindPanel() {
  const selector = $('exit');
  for (const [id, binding] of Object.entries(bindings)) {
    selector.add(new Option(binding.name, id));
  }
  selector.value = settings.gesture;
  const showGestureSettings = () => {
    $('foreheadSettings').hidden = settings.gesture !== 'foreheadTouch';
  };
  showGestureSettings();
  selector.addEventListener('change', () => {
    settings.gesture = selector.value;
    loadPoseIfSelected();
    selector.blur();
    machine.cancelHold();
    reachTracker.reset();
    // Don't reuse a sample from the previous detector on a skipped tracking frame.
    lastGesture = NO_GESTURE;
    lastFace = null;
    lastContact = null;
    showGestureSettings();
    saveSettings();
    refreshPanel();
  });

  const bindCheck = (id, key, apply) => {
    const input = $(id);
    input.checked = apply ? apply.read() : settings[key];
    input.addEventListener('change', () => {
      if (apply) apply.write(input.checked);
      else settings[key] = input.checked;
      saveSettings();
    });
  };
  bindCheck('practice', 'practice');
  bindCheck('liveBackground', 'liveBackground');
  bindCheck('sound', 'sound');
  bindCheck('loose', 'strict', {
    read: () => !settings.strict,
    write: (checked) => (settings.strict = !checked),
  });
  $('debugToggle').addEventListener('change', (event) => setDebug(event.target.checked));
  setDebug(settings.debug);

  const hold = $('hold');
  hold.value = settings.holdMs;
  const showHold = () => ($('holdOut').textContent = `${(settings.holdMs / 1000).toFixed(2)} s`);
  hold.addEventListener('input', () => {
    settings.holdMs = Number(hold.value);
    machine.options.holdMs = settings.holdMs;
    showHold();
    saveSettings();
  });
  showHold();

  const tolerance = $('tol');
  tolerance.value = settings.tolerance;
  const showTolerance = () => ($('tolOut').textContent = `${Math.round(settings.tolerance * 100)}%`);
  tolerance.addEventListener('input', () => {
    settings.tolerance = Number(tolerance.value);
    showTolerance();
    saveSettings();
  });
  showTolerance();

  $('camera').addEventListener('change', async (event) => {
    const select = event.target;
    const previous = settings.deviceId;
    // Focus on the list would block the keyboard shortcuts.
    select.blur();
    try {
      await openCamera(select.value);
      settings.deviceId = select.value;
      saveSettings();
      // The new camera sees a different background.
      resetPlate();
    } catch (error) {
      const active = stream && stream.getVideoTracks()[0].getSettings().deviceId;
      select.value = active || previous;
      toast(`Camera switch failed: ${error.message || error.name}. The earlier camera is still on.`);
    }
  });

  $('scanBtn').addEventListener('click', toggleScan);
  $('testBtn').addEventListener('click', () => preview('foreheadTouch'));
  $('beamBtn').addEventListener('click', () => preview('handsRaised'));
  $('backBtn').addEventListener('click', comeBack);
  $('armBtn').addEventListener('click', toggleArmed);
  $('startBtn').addEventListener('click', start);

  window.addEventListener('mousemove', showHud);
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLSelectElement) return;
    let key = event.key.toLowerCase();
    // On a Hebrew, Russian or Greek layout the letter is not Latin. Use the key position there.
    if (!/^[a-z]$/.test(key) && event.code.startsWith('Key')) key = event.code.slice(3).toLowerCase();
    if (key === 's' && !event.repeat) toggleScan();
    else if (key === 'v') preview('foreheadTouch');
    else if (key === 'b') preview('handsRaised');
    else if (key === 'r') comeBack();
    else if (key === 'a') toggleArmed();
    else if (key === 'd') setDebug(!settings.debug);
    else if (key === 'h') {
      hudPinned = !hudPinned;
      if (hudPinned) showHud();
      else hideHud();
      return;
    } else return;
    showHud();
  });
}

bindPanel();

// A minimized or hidden window stops drawing, so the call would see a frozen picture.
document.addEventListener('visibilitychange', () => {
  if (running && document.visibilityState === 'hidden') {
    api('/api/notify', 'POST').catch(() => {});
  }
});

// In the app window this makes the page area exactly 1280x720, so the capture needs no scaling.
try {
  window.resizeTo(1280 + (window.outerWidth - window.innerWidth), 720 + (window.outerHeight - window.innerHeight));
} catch {
  // Normal browser tabs do not allow this.
}

// Starts without a click when the camera is already allowed, so the launcher gives a live output at once.
(async () => {
  if (params.has('manual')) return;
  try {
    const status = await navigator.permissions.query({ name: 'camera' });
    if (status.state === 'granted') start();
  } catch {
    // The permission query is not supported here. The Start button still works.
  }
})();

// Used by the automated check.
window.vanishCam = {
  machine,
  get running() {
    return running;
  },
  get snapshot() {
    return {
      state: lastSnap.state,
      fps: fpsSmooth,
      coverage: plateCoverage,
      plateLocked,
      scanning: !!scanDeadline,
      hasFace: lastGesture.hasFace,
      hands: (lastGesture.hands || []).length,
      trackingArms: !!lastGesture.arms,
      maskReady: !!(mask && mask.ready),
      maskBox: mask ? mask.box : null,
      size: [W, H],
    };
  },
  testVanish: () => preview('foreheadTouch'),
  comeBack,
};
