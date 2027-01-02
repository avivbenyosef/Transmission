import { makeCanvas, mix, smooth, clamp01 } from '../drawing.js';

// The person is drawn out upward into thin vertical lines of light, from the outer edge of the body
// to its center. Everything is a smooth function of t, so it also plays in reverse for the return.
const LINES = 60; // lines across the full frame width
// Copy distances of the upward blur, as parts of its length. Two even blurs of slightly different length are
// applied one after the other. This gives a soft falloff, without double images of the face.
const SMEAR_STEPS = [0.27, 0.135, 0.0675, 0.034, 0.23, 0.115, 0.0575, 0.029, 0.0145];
const LINE_LAG = 0.3; // how much later the center of the body leaves than its edges
const LINE_MIN = 0.16; // thinnest half-width of a line, as a part of half the distance between lines
const LINE_LIGHT = 0.65;
const LINE_TINT = [190, 232, 255];

let fx = null; // canvases of the effect, made on first use and again when the frame size changes

function effectCanvases(W, H) {
  if (!fx || fx.w !== W || fx.h !== H) {
    const comb = makeCanvas(W, 1);
    const light = makeCanvas(W, 1);
    fx = {
      w: W,
      h: H,
      smear: [makeCanvas(W, H), makeCanvas(W, H)],
      comb,
      combImage: comb.ctx.createImageData(W, 1),
      light,
      lightImage: light.ctx.createImageData(W, 1),
      center: 0.5,
      half: 0.25,
      usedAt: -Infinity,
    };
    for (let i = 0; i < W * 4; i += 4) fx.lightImage.data.set(LINE_TINT, i);
  }
  return fx;
}

/**
 * Finds the middle column of the body and its half-width from the mask. The width is measured outward from
 * the middle to the first empty column, so false patches elsewhere in the frame do not count. Later frames follow slowly, so a jump in the mask does not move the lines.
 */
function followBody(f, mask) {
  let center = 0.5;
  let half = 0.25;
  if (mask && mask.ready && mask.box) {
    const { w, h } = mask;
    const data = mask.softImage.data;
    const columns = new Float32Array(w);
    let total = 0;
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x++) columns[x] += data[(y * w + x) * 4 + 3];
    }
    for (const sum of columns) total += sum;
    if (total > 0) {
      let seen = 0;
      let middle = 0;
      while (middle < w - 1 && (seen += columns[middle]) < total / 2) middle++;
      const empty = columns[middle] * 0.04;
      let left = middle;
      let right = middle;
      while (left > 0 && columns[left - 1] > empty) left--;
      while (right < w - 1 && columns[right + 1] > empty) right++;
      center = (left + right + 1) / 2 / w;
      half = Math.max(0.06, (right - left + 1) / 2 / w);
    }
  }
  const now = performance.now();
  const k = now - f.usedAt > 300 ? 1 : 0.2;
  f.center = mix(f.center, center, k);
  f.half = mix(f.half, half, k);
  f.usedAt = now;
}

/** Averages copies of the source along a vertical path of about `length` pixels that points up. */
function smearUp(f, source, length) {
  let from = source;
  let to = null;
  SMEAR_STEPS.forEach((step, pass) => {
    to = f.smear[pass % 2];
    to.ctx.globalCompositeOperation = 'copy';
    to.ctx.globalAlpha = 0.5;
    to.ctx.drawImage(from, 0, 0);
    to.ctx.globalCompositeOperation = 'lighter';
    to.ctx.drawImage(from, 0, -step * length);
    to.ctx.globalAlpha = 1;
    to.ctx.globalCompositeOperation = 'source-over';
    from = to.canvas;
  });
  return to;
}

/**
 * Fills two one-row images. `comb` is the opacity of each column: solid at t = 0, then soft lines that get
 * thinner and fade. `light` is how much each column glows, which is most when its line is thin.
 */
function drawComb(f, t) {
  const W = f.w;
  const comb = f.combImage.data;
  const light = f.lightImage.data;
  const pitch = W / LINES;
  for (let x = 0; x < W; x++) {
    const distance = Math.abs(x / W - f.center) / f.half; // 1 at the edge of the body
    const toEdge = Math.min(1, distance);
    const local = clamp01((t - LINE_LAG * (1 - toEdge)) / (1 - LINE_LAG));
    const position = x / pitch;
    const offLine = Math.abs(position - Math.round(position)) * 2; // 0 on a line, 1 between two lines
    const width = mix(1.5, LINE_MIN, smooth(0, 0.5, local));
    const line = 1 - smooth(width - 0.4, width + 0.4, offLine);
    comb[x * 4 + 3] = 255 * line * (1 - smooth(0.45, 1, local)) * (1 - smooth(1.15, 1.5, distance));
    light[x * 4 + 3] = 255 * LINE_LIGHT * smooth(0.1, 0.55, local);
  }
  f.comb.ctx.putImageData(f.combImage, 0, 0);
  f.light.ctx.putImageData(f.lightImage, 0, 0);
}

/** t = 0 shows the person untouched, t = 1 shows the empty room. */
function drawVanish(ctx, frame, t) {
  const { width: W, height: H, video, mask, drawRoom, cutPerson } = frame;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  drawRoom(ctx);
  if (t >= 1) return;
  const f = effectCanvases(W, H);
  followBody(f, mask);
  const person = cutPerson();

  const pull = Math.pow(t, 1.7);
  const layer = smearUp(f, person, pull * H * 0.6);
  drawComb(f, t);
  layer.ctx.globalCompositeOperation = 'destination-in';
  layer.ctx.drawImage(f.comb.canvas, 0, 0, W, H);

  // The layer grows from the bottom edge of the frame, so the lines rise and stay rooted.
  const height = H * (1 + pull * 0.35);
  const narrow = 1 - smooth(0, 1, t) * 0.2;
  const place = () => ctx.drawImage(layer.canvas, f.center * W * (1 - narrow), H - height, W * narrow, height);
  place();

  // The same lines again as added light.
  layer.ctx.globalCompositeOperation = 'source-in';
  layer.ctx.drawImage(f.light.canvas, 0, 0, W, H);
  layer.ctx.globalCompositeOperation = 'source-over';
  ctx.globalCompositeOperation = 'lighter';
  place();
  ctx.globalCompositeOperation = 'source-over';

  // The live frame covers the first moments, so the switch to the cut-out cannot be seen.
  const live = 1 - smooth(0, 0.12, t);
  if (live > 0) {
    ctx.globalAlpha = live;
    ctx.drawImage(video, 0, 0, W, H);
    ctx.globalAlpha = 1;
  }
}

/**
 * Glow at the fingertips while the gesture is held. It tells you, and the call, that it is charging.
 * A soft point of light grows into a vertical line, which leads into the lines of the vanish.
 */
function drawCharge(ctx, frame, progress) {
  const { width: W, height: H, contact, spanPx } = frame;
  if (!contact) return;
  const p = clamp01(progress);
  const glow = (dx, rx, ry, alpha) => {
    ctx.save();
    ctx.translate(contact.x * W + dx, contact.y * H);
    ctx.scale(rx, ry);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, `rgba(225, 245, 255, ${alpha})`);
    gradient.addColorStop(0.35, `rgba(150, 218, 255, ${alpha * 0.42})`);
    gradient.addColorStop(1, 'rgba(127, 212, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  const grow = p * p * (3 - 2 * p);
  ctx.globalCompositeOperation = 'lighter';
  glow(0, spanPx * mix(0.3, 0.75, grow), spanPx * mix(0.3, 0.95, grow), mix(0.2, 0.6, grow));
  glow(0, spanPx * 0.07, spanPx * mix(0.2, 2.6, grow), 0.9 * grow);
  for (const side of [-1, 1]) {
    glow(side * spanPx * 0.2, spanPx * 0.045, spanPx * mix(0.1, 1.5, grow), 0.6 * grow);
  }
  ctx.globalCompositeOperation = 'source-over';
}

/** A soft rush of air with a quiet gliding tone, as long as the effect. It rises for the vanish and falls for the return. */
function playSound(audio, reverse, effectMs) {
  const now = audio.currentTime;
  const length = Math.min(0.6, Math.max(0.25, effectMs / 1000));
  const end = now + length;
  // Swells and fades without a hard start. The loudest moment is when the lines are brightest.
  const peak = reverse ? 0.6 : 0.4;
  const swell = (level) =>
    Float32Array.from({ length: 64 }, (_, i) => {
      const x = i / 63;
      const k = x < peak ? x / peak : (1 - x) / (1 - peak);
      return level * k * k * (3 - 2 * k);
    });
  const voice = (source, level, ...chain) => {
    const gain = audio.createGain();
    gain.gain.value = 0;
    gain.gain.setValueCurveAtTime(swell(level), now, length);
    [...chain, gain, audio.destination].reduce((from, to) => from.connect(to), source);
    source.start(now);
    source.stop(end);
  };
  const glide = (param, low, high) => {
    param.setValueAtTime(reverse ? high : low, now);
    param.exponentialRampToValueAtTime(reverse ? low : high, end);
  };

  const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  const air = audio.createBufferSource();
  air.buffer = buffer;
  const band = audio.createBiquadFilter();
  band.type = 'bandpass';
  band.Q.value = 0.9;
  glide(band.frequency, 500, 4200);
  voice(air, 0.3, band);

  // Two sines a fifth apart.
  for (const [ratio, level] of [[1, 0.07], [1.5, 0.035]]) {
    const tone = audio.createOscillator();
    glide(tone.frequency, 330 * ratio, 1320 * ratio);
    voice(tone, level);
  }
}

export const teleport = {
  vanishMs: 420,
  appearMs: 360,
  drawCharge,
  drawVanish,
  drawAppear(ctx, frame, progress) {
    drawVanish(ctx, frame, 1 - progress);
  },
  playSound,
};
