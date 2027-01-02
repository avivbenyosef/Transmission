import { mix, clamp01 } from '../drawing.js';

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

export const teleport = { drawCharge, playSound };
