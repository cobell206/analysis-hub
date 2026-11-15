// A field of cell values painted smooth: the values sit at the centres of a grid of cells (edges xs and ys, mm),
// are interpolated bilinearly between centres and colored pixel by pixel at a fraction of the drawing's resolution,
// then drawn scaled up with smoothing, so the cells don't show as blocks and a graded mesh keeps its true positions.
// A cell whose value is null is solid: it takes the solid color and is never blended with its neighbours.
//
//   paintField(ctx, rect, xs, ys, value, rgb, opts)
//     rect { x, y, w, h }: the canvas box of xs[0]..xs[n] across and ys[0]..ys[m] up (ys[0] at the bottom; down:
//       true puts ys[0] at the top, a mirror image); value(i, j) → number | null; rgb(v) → [r, g, b];
//     opts: { solid: [r, g, b], res (pixels per canvas px, default 0.5), alpha (0..1, default 1), mirror: true puts
//       xs[n] at the left (a mirror image across) }
// Also hexRgb: a #rrggbb color as [r, g, b].
import { cellOf } from '../thermal/mesh.js';

export const hexRgb = (hex, fallback = [128, 128, 128]) => {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex.trim())) return fallback;
  const n = parseInt(hex.trim().slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// For each pixel along one axis: the cell it is in, and the two centres either side with the weight of the second.
function axis(edges, px, from, to) {
  const n = edges.length - 1, c = Array.from({ length: n }, (_, i) => (edges[i] + edges[i + 1]) / 2);
  const cell = new Int32Array(px), a = new Int32Array(px), b = new Int32Array(px), f = new Float32Array(px);
  for (let p = 0; p < px; p++) {
    const v = from + ((p + 0.5) / px) * (to - from);
    cell[p] = Math.min(n - 1, Math.max(0, cellOf(edges, v)));
    let k = cell[p];
    if (v < c[k] && k > 0) k--;
    const k1 = Math.min(n - 1, k + 1);
    a[p] = k; b[p] = k1; f[p] = k1 === k ? 0 : Math.min(1, Math.max(0, (v - c[k]) / (c[k1] - c[k])));
  }
  return { cell, a, b, f };
}

let scratch = null;
export function paintField(ctx, rect, xs, ys, value, rgb, { solid = [128, 128, 128], res = 0.5, alpha = 1, down = false, mirror = false } = {}) {
  const pw = Math.max(1, Math.round(rect.w * res)), ph = Math.max(1, Math.round(rect.h * res));
  const X = axis(xs, pw, mirror ? xs[xs.length - 1] : xs[0], mirror ? xs[0] : xs[xs.length - 1]);
  const top = ys[ys.length - 1], bottom = ys[0];
  const Y = axis(ys, ph, down ? bottom : top, down ? top : bottom);
  const img = new ImageData(pw, ph), d = img.data;
  for (let py = 0; py < ph; py++) {
    const j0 = Y.a[py], j1 = Y.b[py], fy = Y.f[py], cj = Y.cell[py];
    for (let px = 0; px < pw; px++) {
      const o = (py * pw + px) * 4;
      let c;
      if (value(X.cell[px], cj) === null) c = solid;
      else {
        const i0 = X.a[px], i1 = X.b[px], fx = X.f[px];
        let sum = 0, wsum = 0;
        const add = (i, j, wt) => { const v = value(i, j); if (v !== null && wt > 0) { sum += v * wt; wsum += wt; } };
        add(i0, j0, (1 - fx) * (1 - fy)); add(i1, j0, fx * (1 - fy)); add(i0, j1, (1 - fx) * fy); add(i1, j1, fx * fy);
        c = rgb(wsum > 0 ? sum / wsum : value(X.cell[px], cj));
      }
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
    }
  }
  if (!scratch) scratch = document.createElement('canvas');
  scratch.width = pw; scratch.height = ph;
  scratch.getContext('2d').putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.globalAlpha = alpha;
  ctx.drawImage(scratch, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}
