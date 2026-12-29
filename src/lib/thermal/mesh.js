// The solver's mesh and fields, as the views read them (engine/thermal builds them). Lengths in mm.
//
// mesh = {
//   type, L, W, tb (base thickness), H (fin height),
//   xb: [nx+1] cell faces along the flow, yb: [ny+1] across it, zb: [nzb+1] up through the base (0..tb),
//   zf: [nzf+1] up a fin from the base's top (0..H),
//   fins: plate or strip: [{ y0, y1, x0, x1, ix0, ix1, off }], a fin's temperature at x cell ix and height cell k is
//           fin[off + (ix - ix0) * nzf + k];
//         pins: [{ x, y, D, ix, iy, off }], at height cell k fin[off + k],
//   lanes: [{ y0, y1, off }] the coolant's streams across the width (plate fins: the channels between fins), its bulk
//          temperature at x cell ix fluid[off + ix],
//   sources: [{ name, x0, x1, y0, y1 }],
// }
// field = { base: Float32Array(nx·ny·nzb) at ((k·ny + j)·nx + i), fin, fluid, peak: [source temperatures] }

export const dims = (m) => ({ nx: m.xb.length - 1, ny: m.yb.length - 1, nzb: m.zb.length - 1, nzf: m.zf.length - 1 });
export const mid = (a, i) => (a[i] + a[i + 1]) / 2;
export const baseAt = (m, f, i, j, k) => f.base[(k * (m.yb.length - 1) + j) * (m.xb.length - 1) + i];

// The x cell holding x (mm).
export function cellOf(edges, v) {
  let lo = 0, hi = edges.length - 1;
  while (hi - lo > 1) { const c = (lo + hi) >> 1; if (edges[c] <= v) lo = c; else hi = c; }
  return lo;
}

// The lowest and highest temperature in a field's parts: 'all' (solid and coolant), 'solid', 'fluid', or 'under' (the
// base's underside and the sources' surfaces).
export function fieldRange(f, part = 'all', nUnder = 0) {
  let lo = Infinity, hi = -Infinity;
  const scan = (a, n = a.length) => { for (let i = 0; i < n; i++) { const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; } };
  if (part === 'all' || part === 'solid') { scan(f.base); scan(f.fin); }
  if (part === 'all' || part === 'fluid') scan(f.fluid);
  if (part === 'under') { scan(f.base, nUnder); scan(f.peak); }
  return [lo, hi];
}

// A part's range (fieldRange) over a whole run: from its lowest once settled to its highest at any moment.
export function runRange(result, part) {
  const [lo, hi] = fieldRange(result.steady, part);
  return [lo, result.frames.reduce((h, fr) => Math.max(h, fieldRange(fr.field, part)[1]), hi)];
}

// A field between two saved frames, by linear interpolation (the playback between the solver's snapshots).
export function lerpField(a, b, u) {
  if (!b || u <= 0) return a;
  if (u >= 1) return b;
  const mix = (x, y) => { const o = new Float32Array(x.length); for (let i = 0; i < x.length; i++) o[i] = x[i] + u * (y[i] - x[i]); return o; };
  return { base: mix(a.base, b.base), fin: mix(a.fin, b.fin), fluid: mix(a.fluid, b.fluid), peak: a.peak.map((v, i) => v + u * (b.peak[i] - v)) };
}

// The field on screen at time t (s) of a run: the steady field when there is no run.
export function fieldAt(result, t) {
  const fr = result.frames;
  if (!fr.length || t === null || t === undefined) return result.steady;
  if (t <= fr[0].t) return fr[0].field;
  for (let i = 1; i < fr.length; i++) if (fr[i].t >= t) return lerpField(fr[i - 1].field, fr[i].field, (t - fr[i - 1].t) / ((fr[i].t - fr[i - 1].t) || 1));
  return fr[fr.length - 1].field;
}

// What to call fin n: a plate fin by its number across the flow, a strip by its fin and its row along the flow, a pin by
// its row (from the inlet) and column.
export function finName(m, n) {
  const f = m.fins[n];
  if (!f) return '';
  if (m.type === 'strip') return `Fin ${f.fin + 1}, strip ${f.row + 1}`;
  if (m.type.startsWith('pin')) return `Pin ${f.row + 1}·${f.col + 1}`;
  return `Fin ${n + 1}`;
}
// The fins in line with fin n along the flow, by x: a plate fin alone, a strip's fin (every strip of it), a pin's
// column.
export function finLine(m, n) {
  const f = m.fins[n];
  if (!f) return [];
  if (m.type === 'strip') return m.fins.map((g, k) => [g, k]).filter(([g]) => g.fin === f.fin).sort((a, b) => a[0].x0 - b[0].x0).map(([, k]) => k);
  if (m.type.startsWith('pin')) return m.fins.map((g, k) => [g, k]).filter(([g]) => Math.abs(g.y - f.y) < 1e-6).sort((a, b) => a[0].x - b[0].x).map(([, k]) => k);
  return [n];
}
