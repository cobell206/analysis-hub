// Points in the solver's mesh, for the probes and the hottest and coolest marks on the temperature views.
//
// A cell is { src, i }: src 'b' (the base), 'f' (a fin or pin), 'u' (the coolant's streams) or 'p' (a source's
// surface), i its index in that field array (mesh.js). A probe keeps a point (mm, z up from the base's underside) and
// the part it is in, not a cell, so it stays put when the design changes: it reads the cell of that part nearest the
// point on whatever mesh is current.
import { cellOf, dims, finName, mid } from './mesh.js';

const ARRAY = { b: 'base', f: 'fin', u: 'fluid', p: 'peak' };
export const valueOf = (field, c) => field[ARRAY[c.src]][c.i];

const finCells = (m, f) => (m.type.startsWith('pin') ? 1 : f.ix1 - f.ix0) * dims(m).nzf;

// Where cell c is: its centre p [x, y, z], what part it is in, and (a fin's cell) which fin.
export function cellWhere(m, c) {
  const { nx, ny, nzb, nzf } = dims(m), i = c.i;
  if (c.src === 'b') {
    const ix = i % nx, j = Math.floor(i / nx) % ny, k = Math.floor(i / (nx * ny));
    return { p: [mid(m.xb, ix), mid(m.yb, j), mid(m.zb, k)], part: k === 0 ? 'Base, underside' : k === nzb - 1 ? 'Base, top' : 'Base' };
  }
  if (c.src === 'f') {
    const n = m.fins.findIndex((f) => i >= f.off && i < f.off + finCells(m, f)), f = m.fins[n], r = i - f.off;
    const z = m.tb + mid(m.zf, r % nzf);
    if (m.type.startsWith('pin')) return { p: [f.x, f.y, z], part: finName(m, n), fin: n };
    return { p: [mid(m.xb, f.ix0 + Math.floor(r / nzf)), (f.y0 + f.y1) / 2, z], part: finName(m, n), fin: n };
  }
  if (c.src === 'u') {
    const ln = m.lanes[Math.floor(i / nx)];
    return { p: [mid(m.xb, i % nx), (ln.y0 + ln.y1) / 2, m.tb + m.H / 2], part: 'Coolant' };
  }
  const s = m.sources[i];
  return { p: [(s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, 0], part: `${s.name}, its surface` };
}

// How far point (x, y) is outside the rectangle x0..x1 × y0..y1 (0 inside it).
const outside = (x, y, x0, x1, y0, y1) => Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1));
// The index of the item nearest (x, y) by dist, or -1 when there are none.
function nearest(items, dist) {
  let best = -1, bd = Infinity;
  items.forEach((it, n) => { const d = dist(it); if (d < bd) { bd = d; best = n; } });
  return best;
}

// The cell of part src nearest point [x, y, z], or null when the mesh has none of that part.
export function cellNear(m, src, [x, y, z]) {
  const { nx, ny, nzf } = dims(m), ix = cellOf(m.xb, x);
  if (src === 'b') return { src, i: (cellOf(m.zb, z) * ny + cellOf(m.yb, y)) * nx + ix };
  if (src === 'u') {
    const n = nearest(m.lanes, (ln) => outside(0, y, 0, 0, ln.y0, ln.y1));
    return n < 0 ? null : { src, i: n * nx + ix };
  }
  if (src === 'p') {
    const n = nearest(m.sources, (s) => outside(x, y, s.x0, s.x1, s.y0, s.y1));
    return n < 0 ? null : { src, i: n };
  }
  const pins = m.type.startsWith('pin');
  const n = nearest(m.fins, (f) => (pins ? Math.max(0, Math.hypot(f.x - x, f.y - y) - f.D / 2) : outside(x, y, f.x0, f.x1, f.y0, f.y1)));
  if (n < 0) return null;
  const f = m.fins[n], k = cellOf(m.zf, z - m.tb);
  return { src, i: f.off + (pins ? 0 : (Math.min(f.ix1 - 1, Math.max(f.ix0, ix)) - f.ix0) * nzf) + k };
}

// The part point [x, y, z] is in: 'b' in the base, 'f' in a fin or pin, 'u' in the coolant between them (up to the
// tips), or null outside the sink's box.
export function partAt(m, [x, y, z]) {
  const e = 1e-9;
  if (!(x >= -e && x <= m.L + e && y >= -e && y <= m.W + e && z >= -e && z <= m.tb + m.H + e)) return null;
  if (z <= m.tb) return 'b';
  const pins = m.type.startsWith('pin');
  const inFin = m.fins.some((f) => (pins ? Math.hypot(f.x - x, f.y - y) <= f.D / 2 + e : x >= f.x0 - e && x <= f.x1 + e && y >= f.y0 - e && y <= f.y1 + e));
  return inFin ? 'f' : 'u';
}

// The coolest and hottest cells of the parts listed (src letters), { lo, hi } each { src, i, T }; the base's first
// nBase cells only when given (its underside: the first nx·ny).
export function extremes(field, parts, nBase = Infinity) {
  let lo = null, hi = null;
  for (const src of parts) {
    const a = field[ARRAY[src]], n = src === 'b' ? Math.min(a.length, nBase) : a.length;
    for (let i = 0; i < n; i++) {
      const T = a[i];
      if (!(T >= lo?.T)) lo = { src, i, T };
      if (!(T <= hi?.T)) hi = { src, i, T };
    }
  }
  return { lo, hi };
}
