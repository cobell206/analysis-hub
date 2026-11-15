// Lines through a temperature field for the charts: along the flow, and up one fin or pin.
import { baseAt, cellOf, dims, finLine, mid } from './mesh.js';

// The fin or pin the charts follow: the one picked, else the hottest at its tip.
export function followed(mesh, field, pick) {
  if (Number.isInteger(pick) && pick < mesh.fins.length) return pick;
  const { nzf } = dims(mesh);
  let best = 0, bt = -Infinity;
  mesh.fins.forEach((f, n) => {
    const cells = f.ix1 !== undefined ? f.ix1 - f.ix0 : 1;
    for (let c = 0; c < cells; c++) { const T = field.fin[f.off + c * nzf + nzf - 1]; if (T > bt) { bt = T; best = n; } }
  });
  return best;
}

// Along the flow, at each x cell's center (mm): the coolant mixed across the width (weighted by each stream's flow),
// the base's underside mean and hottest across the width, and the tips of the followed fin and those in line with it
// (a strip fin's every strip, a pin's column).
export function alongFlow(mesh, field, fin) {
  const { nx, ny, nzf } = dims(mesh), cool = [], mean = [], max = [], tip = [];
  const share = mesh.lanes.map((l) => l.share), tot = share.reduce((a, b) => a + b, 0) || 1;
  const pins = mesh.type.startsWith('pin');
  for (let i = 0; i < nx; i++) {
    const x = mid(mesh.xb, i);
    let c = 0; mesh.lanes.forEach((l, n) => { c += field.fluid[l.off + i] * share[n]; }); cool.push([x, c / tot]);
    let s = 0, hi = -Infinity, wsum = 0;
    for (let j = 0; j < ny; j++) { const T = baseAt(mesh, field, i, j, 0), wj = mesh.yb[j + 1] - mesh.yb[j]; s += T * wj; wsum += wj; hi = Math.max(hi, T); }
    mean.push([x, s / wsum]); max.push([x, hi]);
  }
  for (const k of finLine(mesh, fin)) {
    const f = mesh.fins[k];
    if (pins) { tip.push([f.x, field.fin[f.off + nzf - 1]]); continue; }
    for (let i = f.ix0; i < f.ix1; i++) tip.push([mid(mesh.xb, i), field.fin[f.off + (i - f.ix0) * nzf + nzf - 1]]);
  }
  return { cool, mean, max, tip };
}

// Up the followed fin, from root to tip (mm above the base): plate fins at x (mm), pins at their own place; and the
// coolant's bulk temperature beside it there.
export function upFin(mesh, field, fin, xmm) {
  const { nzf } = dims(mesh), f = mesh.fins[fin];
  if (!f) return { pts: [], cool: NaN, x: NaN };
  const pins = mesh.type.startsWith('pin');
  const ix = pins ? f.ix : Math.min(f.ix1 - 1, Math.max(f.ix0, cellOf(mesh.xb, xmm)));
  const off = pins ? f.off : f.off + (ix - f.ix0) * nzf;
  const pts = [];
  for (let k = 0; k < nzf; k++) pts.push([mid(mesh.zf, k), field.fin[off + k]]);
  // the coolant stream beside it: the lane holding the fin's edge (plate) or center (pin)
  const yy = pins ? f.y : f.y1 + 1e-6;
  const lane = mesh.lanes.find((l) => yy >= l.y0 && yy <= l.y1) || mesh.lanes[0];
  return { pts, cool: field.fluid[lane.off + ix], x: mid(mesh.xb, ix) };
}
