// What a ray meets first in the heat sink view, worked out from the mesh's boxes and cylinders rather than the drawn
// triangles, so it is exact and costs the same at any resolution. Returns { src: 'b' | 'f' | 'u', i (the cell in that
// field array), tag: { part, x, y, z, fin, lane } } as lib/draw/sink3d's patches carry them, or null.
import { cellOf, dims, finName, mid } from '../thermal/mesh.js';

const EPS = 1e-9;
// Narrow the span { t0, t1, n } (n: the outward normal where the ray goes in) to the half space n · p <= c.
function half(s, { o, d }, n, c) {
  const at = n[0] * o[0] + n[1] * o[1] + n[2] * o[2] - c, along = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
  if (Math.abs(along) < 1e-12) { if (at > EPS) s.t1 = -Infinity; return; }
  const t = -at / along;
  if (along < 0) { if (t > s.t0) { s.t0 = t; s.n = n; } } else if (t < s.t1) s.t1 = t;
}
const axes = [0, 1, 2].map((a) => [-1, 1].map((g) => { const n = [0, 0, 0]; n[a] = g; return n; }));
function box(ray, lo, hi, cutN, cut) {
  const s = { t0: 0, t1: Infinity, n: null };
  for (let a = 0; a < 3; a++) { half(s, ray, axes[a][0], -lo[a]); half(s, ray, axes[a][1], hi[a]); }
  if (cutN) half(s, ray, cutN, cut.near * cut.at);
  return s.n && s.t0 < s.t1 - EPS ? s : null;
}
function cylinder(ray, f, z0, z1, cutN, cut) {
  const { o, d } = ray, x = o[0] - f.x, y = o[1] - f.y, a = d[0] ** 2 + d[1] ** 2, b = x * d[0] + y * d[1], c = x * x + y * y - (f.D / 2) ** 2;
  const s = { t0: 0, t1: Infinity, n: null };
  if (a < 1e-14) { if (c > 0) return null; } else {
    const q = b * b - a * c;
    if (q <= 0) return null;
    const r = Math.sqrt(q), t = (-b - r) / a;
    if (t > 0) { s.t0 = t; s.n = [(x + t * d[0]) / (f.D / 2), (y + t * d[1]) / (f.D / 2), 0]; }
    s.t1 = (-b + r) / a;
  }
  half(s, ray, axes[2][0], -z0); half(s, ray, axes[2][1], z1);
  if (cutN) half(s, ray, cutN, cut.near * cut.at);
  return s.n && s.t0 < s.t1 - EPS ? s : null;
}

// cut: the slice (camera.js sliceCut) or null; show 'solid' | 'fluid': with the solid, the coolant is only on the cut.
export function pickSink(m, ray, { show = 'solid', cut = null } = {}) {
  const { nx, ny, nzf } = dims(m), { L, W, tb } = m, zt = tb + m.H, pins = m.type.startsWith('pin');
  const cutN = cut && [...axes[cut.a][cut.near > 0 ? 1 : 0]];
  // a face on the cut: facing the viewer and in the plane (not just any face that points that way, and not by the array
  // the face carries: where a box's own face lies in the plane, that face is the one kept)
  const onCutFace = (s, ray) => !!cut && s.n[cut.a] === cut.near && Math.abs(ray.o[cut.a] + s.t0 * ray.d[cut.a] - cut.at) < 1e-6;
  let best = null;
  const take = (s, kind, k) => { if (s && (!best || s.t0 < best.s.t0 - 1e-6)) best = { s, kind, k }; };
  // the coolant first or last: where it lies flush with the metal, the coolant's own view reads the coolant
  const coolant = () => m.lanes.forEach((ln, l) => {
    const s = box(ray, [0, ln.y0, tb], [L, ln.y1, zt], cutN, cut);
    if (s && (show === 'fluid' || onCutFace(s, ray))) take(s, 'u', l);
  });
  if (show === 'fluid') coolant();
  take(box(ray, [0, 0, 0], [L, W, tb], cutN, cut), 'b');
  m.fins.forEach((f, n) => take(pins ? cylinder(ray, f, tb, zt, cutN, cut) : box(ray, [f.x0, f.y0, tb], [f.x1, f.y1, zt], cutN, cut), 'f', n));
  if (show !== 'fluid' && cut) coolant();
  if (!best) return null;
  const { s, kind, k } = best, n = s.n, onCut = onCutFace(s, ray);
  // just inside the face, so a point on a cell's edge reads the cell behind it
  const p = [0, 1, 2].map((a) => ray.o[a] + s.t0 * ray.d[a] - 1e-5 * n[a]);
  const cell = (edges, v) => Math.min(edges.length - 2, Math.max(0, cellOf(edges, v)));
  const i = cell(m.xb, p[0]), x = onCut && cut.a === 0 ? cut.at : mid(m.xb, i);
  if (kind === 'b') {
    const j = cell(m.yb, p[1]), q = cell(m.zb, p[2]), hit = { src: 'b', i: (q * ny + j) * nx + i };
    if (onCut) return { ...hit, tag: { part: 'Base, cut', x, z: cut.a === 2 ? cut.at : mid(m.zb, q) } };
    if (n[2]) return { ...hit, tag: { part: n[2] > 0 ? 'Base, top' : 'Base, underside', x, y: mid(m.yb, j) } };
    return { ...hit, tag: n[1] ? { part: 'Base, side', x } : n[0] < 0 ? { part: 'Base, inlet end', x: 0 } : { part: 'Base, outlet end', x: L } };
  }
  if (kind === 'f') {
    const f = m.fins[k], q = cell(m.zf, p[2] - tb), ix = pins ? 0 : Math.min(f.ix1 - 1, Math.max(f.ix0, i)) - f.ix0;
    const along = pins ? f.x : onCut || !n[0] ? x : n[0] < 0 ? f.x0 : f.x1, z = !n[2] ? mid(m.zf, q) : onCut ? cut.at - tb : m.H;
    return { src: 'f', i: f.off + ix * nzf + q, tag: { part: finName(m, k), fin: k, x: along, z } };
  }
  const end = !onCut && n[0];
  return { src: 'u', i: m.lanes[k].off + i, tag: { part: end ? (n[0] < 0 ? 'Coolant, inlet' : 'Coolant, outlet') : 'Coolant', lane: k, x: end ? (n[0] < 0 ? 0 : L) : x } };
}
