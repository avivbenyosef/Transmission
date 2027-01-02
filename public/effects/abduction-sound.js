// Two nearly matched motors beat against each other. The higher whine
// accelerates with the lift, then cuts out as the beam closes.
let activeGain;

export function playAbductionSound(audio, reverse, effectMs) {
  const now = audio.currentTime;
  if (activeGain) {
    // Come back can interrupt the lift before the motors have stopped.
    activeGain.cancelAndHoldAtTime(now);
    activeGain.linearRampToValueAtTime(0, now + 0.03);
  }
  if (effectMs <= 0) return;
  const seconds = effectMs / 1000;
  const bus = audio.createGain();
  bus.connect(audio.destination);
  activeGain = bus.gain;

  // Reverse both the pitch sweep and the volume envelope for the return.
  function sweep(param, points) {
    if (reverse) points.reverse();
    param.setValueAtTime(points[0][1], now);
    for (const [fraction, value] of points.slice(1)) {
      const time = now + seconds * (reverse ? 1 - fraction : fraction);
      param.linearRampToValueAtTime(value, time);
    }
  }
  sweep(bus.gain, [[0, 0], [0.16, 0.55], [0.58, 0.72], [0.8, 1], [0.91, 0], [1, 0]]);
  function motor(level, pitches) {
    const source = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = level;
    sweep(source.frequency, pitches);
    source.connect(gain).connect(bus);
    source.start(now);
    source.stop(now + seconds);
  }
  motor(0.085, [[0, 83], [0.55, 97], [0.82, 159], [1, 72]]);
  motor(0.065, [[0, 86], [0.55, 103], [0.82, 173], [1, 76]]);
  motor(0.028, [[0, 234], [0.55, 320], [0.72, 480], [0.86, 1350], [1, 1800]]);
}
