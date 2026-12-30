// Compare the same room pixels, not whole-frame averages: clothing and skin
// are absent from the scan and would bias the result.
export function roomGain(scan, live) {
  const ratios = [];
  for (let i = 0; i < scan.length; i += 4) {
    if (live[i + 3] < 250 || scan[i + 3] < 250) continue;
    const before = scan[i] + 2 * scan[i + 1] + scan[i + 2];
    const after = live[i] + 2 * live[i + 1] + live[i + 2];
    // Skip deep shadows, highlights and objects that changed colour.
    if (Math.min(before, after) < 64 || Math.max(before, after) > 960) continue;
    if (Math.abs(scan[i] / before - live[i] / after) > 0.06 ||
        Math.abs(scan[i + 2] / before - live[i + 2] / after) > 0.06) continue;
    ratios.push(after / before);
  }
  if (ratios.length < scan.length / 4 * 0.05) return 1;
  ratios.sort((a, b) => a - b);
  return Math.max(0.5, Math.min(2, ratios[Math.floor(ratios.length / 2)]));
}
