export const makeCanvas = (w, h, opts) => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', opts) };
};

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (from, to, x) => {
  const k = clamp01((x - from) / (to - from));
  return k * k * (3 - 2 * k);
};
export const mix = (a, b, k) => a + (b - a) * k;
