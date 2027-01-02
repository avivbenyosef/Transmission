import { clamp01, makeCanvas, mix, smooth } from '../drawing.js';
import { playAbductionSound } from './abduction-sound.js';

const VANISH_MS = 1750;
const LIFT_START = 0.22;
const LAUNCH = 0.68;
const EXIT = 0.89;
const TAU = 2 * Math.PI;

const tracks = new WeakMap();
let light;

function trackFor(ctx) {
  if (!tracks.has(ctx)) {
    tracks.set(ctx, { center: 0.5, half: 0.19, seenAt: -Infinity, cutAt: -Infinity });
  }
  return tracks.get(ctx);
}

// Use the middle of the silhouette's alpha mass, not its outer bounds: a hand
// or a stray patch should not swing the beam. Reuse the mask's CPU pixels.
function follow(track, mask, now) {
  if (!mask?.ready || !mask.box) return false;
  const { w, h, softImage } = mask;
  if (!softImage) return false;
  if (track.columns?.length !== w) track.columns = new Float32Array(w);
  const columns = track.columns;
  columns.fill(0);
  const data = softImage.data;
  let total = 0;
  for (let y = 0; y < h; y += 3) {
    for (let x = 0, i = y * w * 4 + 3; x < w; x++, i += 4) {
      total += data[i];
      columns[x] += data[i];
    }
  }
  if (!total) return false;

  let sum = 0;
  let left = -1;
  let right = w - 1;
  for (let x = 0; x < w; x++) {
    sum += columns[x];
    if (left < 0 && sum >= total * 0.12) left = x;
    if (sum >= total * 0.88) {
      right = x;
      break;
    }
  }
  const elapsed = now - track.seenAt;
  const followAmount = elapsed > 350 ? 1 : 1 - Math.exp(-elapsed / 110);
  track.center = mix(track.center, (left + right + 1) / (2 * w), followAmount);
  track.half = mix(track.half, Math.max(0.07, (right - left + 1) / (2 * w)), followAmount);
  track.seenAt = now;
  return true;
}

// Bake the feathered cone and bloom once; the frame loop only scales and
// blends these small textures. The tiny variation across the cone suggests
// shafts of light without needing a moving noise field.
function lightTextures() {
  if (light) return light;
  const size = 128;
  const cone = makeCanvas(size, size);
  const image = cone.ctx.createImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) {
    const down = y / (size - 1);
    const spread = mix(0.16, 1, down);
    const falloff = (1 - 0.38 * down) * (1 - smooth(0.83, 1, down));
    for (let x = 0; x < size; x++, i += 4) {
      const across = (2 * x / (size - 1) - 1) / spread;
      const edge = 1 - smooth(0.43, 1, Math.abs(across));
      const shaft = 0.94 + 0.04 * Math.cos(across * 19) + 0.02 * Math.sin(across * 41 + down * 5);
      image.data[i] = 136;
      image.data[i + 1] = 255;
      image.data[i + 2] = 197;
      image.data[i + 3] = 255 * edge * shaft * falloff;
    }
  }
  cone.ctx.putImageData(image, 0, 0);

  const bloom = makeCanvas(size, size);
  const r = size / 2;
  const gradient = bloom.ctx.createRadialGradient(r, r, 0, r, r, r);
  gradient.addColorStop(0, 'rgba(249, 255, 240, 1)');
  gradient.addColorStop(0.19, 'rgba(227, 255, 224, 0.66)');
  gradient.addColorStop(0.55, 'rgba(177, 244, 199, 0.22)');
  gradient.addColorStop(1, 'rgba(177, 244, 199, 0)');
  bloom.ctx.fillStyle = gradient;
  bloom.ctx.fillRect(0, 0, size, size);
  light = { cone: cone.canvas, bloom: bloom.canvas };
  return light;
}

function drawLight(ctx, frame, track, power, opening, seconds) {
  if (power <= 0) return;
  const { width: W, height: H } = frame;
  const { cone, bloom } = lightTextures();
  const x = W * track.center;
  const half = W * Math.min(0.47, track.half * 1.55 + 0.09) * opening;
  const pulse = 0.96 + 0.04 * Math.cos(seconds * 8);
  const top = -H * 0.07;
  const reach = H * 1.27;

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = power * pulse * 0.48;
  ctx.drawImage(cone, x - half, top, half * 2, reach);
  // Diffuse light at the source, and a much dimmer bounce low in the room.
  ctx.globalAlpha = power * 0.53;
  ctx.drawImage(bloom, x - half * 0.89, -H * 0.25, half * 1.78, H * 0.54);
  ctx.globalAlpha = power * pulse * 0.62;
  ctx.drawImage(bloom, x - half * 0.27, -H * 0.10, half * 0.54, H * 0.17);
  ctx.globalAlpha = power * 0.20;
  ctx.drawImage(bloom, x - half * 1.12, H * 0.68, half * 2.24, H * 0.59);

  ctx.fillStyle = '#e9ffed';
  for (let i = 0; i < 32; i++) {
    const phase = i * 0.61803398875 - seconds * (0.20 + (i % 7) * 0.035);
    const down = phase - Math.floor(phase);
    const spread = half * mix(0.16, 1, down);
    const across = (i * 0.754877666 % 1 - 0.5) * 1.54;
    const px = x + spread * (across + 0.07 * Math.sin(seconds * 1.6 + i));
    const py = top + down * reach;
    const radius = H * (0.0008 + (i % 5) * 0.00033);
    ctx.globalAlpha = power * (0.18 + (i % 4) * 0.1) *
      smooth(0.05, 0.18, down) * (1 - smooth(0.78, 0.96, down));
    ctx.beginPath();
    ctx.ellipse(px, py, radius, radius * (1.4 + (i % 3) * 0.55), 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawCharge(ctx, frame, progress) {
  const track = trackFor(ctx);
  follow(track, frame.mask, performance.now());
  const charge = smooth(0, 1, progress);
  drawLight(ctx, frame, track, charge * 0.63, mix(0.42, 0.72, charge), (clamp01(progress) - 1) * 0.9);
}

// A webcam usually crops the torso. Fade the bottom of the cutout into
// the beam before lifting it, so the frame edge doesn't float up too.
function softenCrop(canvas, rise) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  // Follow the actual lift through launch, not just the initial float. Move
  // both ends of the fade upwards so the last strip dissolves into the beam.
  const start = 0.92 - 0.96 * Math.sqrt(rise);
  const end = 1 - 0.46 * rise;
  const fade = ctx.createLinearGradient(0, height * start, 0, height * end);
  fade.addColorStop(0, '#fff');
  fade.addColorStop(0.25, 'rgba(255,255,255,0.84)');
  fade.addColorStop(0.75, 'rgba(255,255,255,0.16)');
  fade.addColorStop(1, 'transparent');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

// The same path runs backwards on return. Only the handoff to the live feed
// differs: return has no charging phase to carry over its light.
function drawTravel(ctx, frame, t, returning) {
  const { width: W, height: H, video, mask, drawRoom, cutPerson } = frame;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';

  const track = trackFor(ctx);
  if (track.returning !== returning) {
    track.returning = returning;
    track.cut = null;
    track.cutAt = -Infinity;
  }

  if (t >= 1) {
    drawRoom(ctx);
  } else {
    const now = performance.now();
    const masked = follow(track, mask, now);
    const live = 1 - smooth(0.02, LIFT_START, t);
    const float = Math.max(0, (t - LIFT_START) / (LAUNCH - LIFT_START));
    const yank = clamp01((t - LAUNCH) / (EXIT - LAUNCH));
    const lift = t < EXIT ? H * (0.12 * float ** 2 + 0.90 * yank ** 3) : H;
    if (live < 1) {
      drawRoom(ctx);
      if (lift < H) {
        if (masked) {
          track.cut = cutPerson();
          if (mask.box.y + mask.box.h >= 0.99) {
            softenCrop(track.cut, lift / H);
          }
          track.cutAt = now;
        }
        // cutPerson() reuses its canvas. On a short mask dropout, keep the
        // last silhouette; never translate an unmasked camera frame.
        if (track.cut && now - track.cutAt < 140) {
          ctx.globalAlpha = 1 - smooth(65, 140, now - track.cutAt);
          ctx.drawImage(track.cut, 0, -lift, W, H);
        }
      }
    }
    if (live > 0) {
      ctx.globalAlpha = live;
      ctx.drawImage(video, 0, 0, W, H);
    }
    ctx.globalAlpha = 1;

    const open = smooth(0, 0.30, t);
    const close = smooth(EXIT, 0.95, t);
    const tail = 1 - smooth(EXIT, 1, t);
    const settle = returning ? smooth(0, 0.27, t) : 1;
    const power = mix(0.63, 1, open) * tail * settle;
    drawLight(ctx, frame, track, power, mix(0.72, 1, open) * mix(1, 0.08, close), t * VANISH_MS / 1000);
  }
  ctx.restore();
}

export const abduction = {
  vanishMs: VANISH_MS,
  appearMs: 950,
  drawCharge,
  drawVanish(ctx, frame, progress) {
    drawTravel(ctx, frame, clamp01(progress), false);
  },
  drawAppear(ctx, frame, progress) {
    drawTravel(ctx, frame, 1 - clamp01(progress), true);
  },
  playSound: playAbductionSound,
};
