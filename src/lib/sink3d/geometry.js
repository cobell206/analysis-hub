// The heat sink's surfaces as buffers for the 3D view: the solid, the coolant's streams and a slice's cut faces. Every
// vertex sits at a cell's centre or on the edge beside it and takes that one cell's temperature, so the field reads
// smooth between centres and exact at them, and a frame of the playback only refills the temperatures (fillTemps).
//
// A part: { position, normal, shade (how open the place is to the light, 0..1), cell (into the field's arrays laid end
// to end: base, fin, fluid), index }.
import { dims } from '../thermal/mesh.js';

const range = (n) => Array.from({ length: n }, (_, i) => i);
// The nodes along one axis: the two ends and every cell's centre, each with the cell it reads.
function nodes(edges) {
  const n = edges.length - 1;
  return [[edges[0], 0], ...range(n).map((i) => [(edges[i] + edges[i + 1]) / 2, i]), [edges[n], n - 1]];
}

class Part {
  position = []; normal = []; shade = []; cell = []; index = [];
  get count() { return this.shade.length; }
  vertex(p, n, shade, cell) { this.position.push(p[0], p[1], p[2]); this.normal.push(n[0], n[1], n[2]); this.shade.push(shade); this.cell.push(cell); }
  // A flat face over the cells of us × vs: at(u, v) its points, n outward, cell(i, j), shade(u, v)
  face(us, vs, at, n, cell, shade = () => 1) {
    const U = nodes(us), V = nodes(vs), first = this.count, nv = V.length;
    for (const [u, i] of U) for (const [v, j] of V) this.vertex(at(u, v), n, shade(u, v), cell(i, j));
    const o = at(U[0][0], V[0][0]), a = at(U.at(-1)[0], V[0][0]).map((c, k) => c - o[k]), b = at(U[0][0], V.at(-1)[0]).map((c, k) => c - o[k]);
    const front = (a[1] * b[2] - a[2] * b[1]) * n[0] + (a[2] * b[0] - a[0] * b[2]) * n[1] + (a[0] * b[1] - a[1] * b[0]) * n[2] > 0;
    for (let i = 0; i < U.length - 1; i++) for (let j = 0; j < nv - 1; j++) {
      const p = first + i * nv + j, q = p + nv;
      if (front) this.index.push(p, q, q + 1, p, q + 1, p + 1); else this.index.push(p, q + 1, q, p, p + 1, q + 1);
    }
  }
  disc(x, y, z, r, sides, up, cell) {
    const first = this.count, n = [0, 0, up];
    this.vertex([x, y, z], n, 1, cell);
    for (let s = 0; s <= sides; s++) { const t = (s / sides) * 2 * Math.PI; this.vertex([x + r * Math.cos(t), y + r * Math.sin(t), z], n, 1, cell); }
    for (let s = 1; s <= sides; s++) if (up > 0) this.index.push(first, first + s, first + s + 1); else this.index.push(first, first + s + 1, first + s);
  }
  done() {
    return { position: new Float32Array(this.position), normal: new Float32Array(this.normal), shade: new Float32Array(this.shade), cell: new Uint32Array(this.cell), index: new Uint32Array(this.index) };
  }
}

// How much of the sky a wall sees at a depth below the fin tips, across a gap: 1 at the tips, falling into the channel
const open = (depth, gap) => (gap > 0 ? 1 - depth / Math.hypot(depth, gap) : 1);
const sidesOf = (m) => (m.fins.length > 400 ? 12 : 24);
// The coolant's streams joined where they touch: a plate sink's channels apart, the other types' as one slab.
function slabs(m) {
  const out = [];
  for (const ln of m.lanes) { const s = out.at(-1); if (s && Math.abs(s.at(-1).y1 - ln.y0) < 1e-6) s.push(ln); else out.push([ln]); }
  return out.map((lanes) => ({ lanes, ys: [lanes[0].y0, ...lanes.map((l) => l.y1)] }));
}

export function solidPart(m) {
  const P = new Part(), { nx, ny, nzb, nzf } = dims(m), { xb, yb, zb, zf, L, W, tb, H } = m, zt = tb + H, pins = m.type.startsWith('pin');
  const base = (i, j, k) => (k * ny + j) * nx + i, nBase = nx * ny * nzb;
  // the base's top between the outer fins lies at the bottom of the channels
  const y0 = Math.min(...m.fins.map((f) => (pins ? f.y - f.D / 2 : f.y0))), y1 = Math.max(...m.fins.map((f) => (pins ? f.y + f.D / 2 : f.y1)));
  const gapOf = (f) => Math.min(...m.fins.filter((g) => g.row === f.row && g !== f).map((g) => (pins ? Math.abs(g.y - f.y) - f.D : Math.max(g.y0 - f.y1, f.y0 - g.y1))));
  const gap = m.fins.length > 1 ? gapOf(m.fins[0]) : Infinity, floor = Number.isFinite(gap) ? open(H, pins ? 3 * gap : gap) : 1;
  P.face(xb, yb, (x, y) => [x, y, tb], [0, 0, 1], (i, j) => base(i, j, nzb - 1), (_, y) => (y > y0 && y < y1 ? floor : 1));
  P.face(xb, yb, (x, y) => [x, y, 0], [0, 0, -1], (i, j) => base(i, j, 0));
  P.face(xb, zb, (x, z) => [x, 0, z], [0, -1, 0], (i, k) => base(i, 0, k));
  P.face(xb, zb, (x, z) => [x, W, z], [0, 1, 0], (i, k) => base(i, ny - 1, k));
  P.face(yb, zb, (y, z) => [0, y, z], [-1, 0, 0], (j, k) => base(0, j, k));
  P.face(yb, zb, (y, z) => [L, y, z], [1, 0, 0], (j, k) => base(nx - 1, j, k));
  if (pins) {
    const sides = sidesOf(m), Z = nodes(zf);
    for (const f of m.fins) {
      const r = f.D / 2, off = nBase + f.off, first = P.count;
      for (let s = 0; s <= sides; s++) {
        const t = (s / sides) * 2 * Math.PI, c = Math.cos(t), q = Math.sin(t);
        for (const [z, k] of Z) P.vertex([f.x + r * c, f.y + r * q, tb + z], [c, q, 0], Number.isFinite(gap) ? open(H - z, 3 * gap) : 1, off + k);
      }
      for (let s = 0; s < sides; s++) for (let k = 0; k < Z.length - 1; k++) {
        const a = first + s * Z.length + k, b = a + Z.length;
        P.index.push(a, b, b + 1, a, b + 1, a + 1);
      }
      P.disc(f.x, f.y, zt, r, sides, 1, off + nzf - 1);
    }
    return P.done();
  }
  for (const f of m.fins) {
    const xs = xb.slice(f.ix0, f.ix1 + 1), last = f.ix1 - f.ix0 - 1, off = nBase + f.off, cell = (i, k) => off + i * nzf + k;
    const row = m.fins.filter((g) => g.row === f.row && g !== f), below = row.filter((g) => g.y1 <= f.y0), above = row.filter((g) => g.y0 >= f.y1);
    const g0 = below.length ? f.y0 - Math.max(...below.map((g) => g.y1)) : Infinity, g1 = above.length ? Math.min(...above.map((g) => g.y0)) - f.y1 : Infinity;
    const wall = (g) => (_, z) => (Number.isFinite(g) ? open(H - z, g) : 1);
    P.face(xs, zf, (x, z) => [x, f.y0, tb + z], [0, -1, 0], cell, wall(g0));
    P.face(xs, zf, (x, z) => [x, f.y1, tb + z], [0, 1, 0], cell, wall(g1));
    P.face(xs, [f.y0, f.y1], (x, y) => [x, y, zt], [0, 0, 1], (i) => cell(i, nzf - 1));
    P.face([f.y0, f.y1], zf, (y, z) => [f.x0, y, tb + z], [-1, 0, 0], (_, k) => cell(0, k));
    P.face([f.y0, f.y1], zf, (y, z) => [f.x1, y, tb + z], [1, 0, 0], (_, k) => cell(last, k));
  }
  return P.done();
}

// Where the coolant's cells start in the joined field
export const fluidStart = (m) => { const { nx, ny, nzb, nzf } = dims(m); return nx * ny * nzb + m.fins.reduce((s, f) => s + (m.type.startsWith('pin') ? 1 : f.ix1 - f.ix0) * nzf, 0); };

export function coolantPart(m) {
  const P = new Part(), { nx } = dims(m), { xb, L, tb } = m, zt = tb + m.H, z = [tb, zt], start = fluidStart(m);
  for (const { lanes, ys } of slabs(m)) {
    const cell = (i, j) => start + lanes[j].off + i, n = lanes.length;
    P.face(xb, ys, (x, y) => [x, y, zt], [0, 0, 1], cell);
    P.face(xb, ys, (x, y) => [x, y, tb], [0, 0, -1], cell);
    P.face(xb, z, (x, v) => [x, ys[0], v], [0, -1, 0], (i) => cell(i, 0));
    P.face(xb, z, (x, v) => [x, ys[n], v], [0, 1, 0], (i) => cell(i, n - 1));
    P.face(ys, z, (y, v) => [0, y, v], [-1, 0, 0], (j) => cell(0, j));
    P.face(ys, z, (y, v) => [L, y, v], [1, 0, 0], (j) => cell(nx - 1, j));
  }
  return P.done();
}

// The faces of a cut (camera.js sliceCut): { solid, coolant }, each with the cells just behind the plane.
export function cutParts(m, { a, at, near }) {
  const S = new Part(), C = new Part(), { nx, ny, nzb, nzf } = dims(m), { xb, yb, zb, zf, tb } = m, zt = tb + m.H, pins = m.type.startsWith('pin');
  const n = [0, 0, 0]; n[a] = near;
  const behind = (edges) => { const k = edges.findIndex((e) => Math.abs(e - at) < 1e-6); return near > 0 ? k - 1 : k; };
  const base = (i, j, k) => (k * ny + j) * nx + i, nBase = nx * ny * nzb, start = fluidStart(m), z = [tb, zt];
  // a pin's half width on a plane d from its axis
  const chord = (f, d) => (Math.abs(d) < f.D / 2 ? Math.sqrt((f.D / 2) ** 2 - d * d) : 0);
  if (a === 0) {
    const ic = behind(xb), put = (y, v) => [at, y, v];
    S.face(yb, zb, put, n, (j, k) => base(ic, j, k));
    for (const f of m.fins) {
      const half = pins ? chord(f, at - f.x) : 0;
      if (pins ? !half : ic < f.ix0 || ic >= f.ix1) continue;
      S.face(pins ? [f.y - half, f.y + half] : [f.y0, f.y1], zf, (y, v) => put(y, tb + v), n, (_, k) => nBase + f.off + (pins ? 0 : (ic - f.ix0) * nzf) + k);
    }
    for (const { lanes, ys } of slabs(m)) C.face(ys, z, put, n, (j) => start + lanes[j].off + ic);
  } else if (a === 1) {
    const jc = behind(yb), yc = (yb[jc] + yb[jc + 1]) / 2, put = (x, v) => [x, at, v];
    S.face(xb, zb, put, n, (i, k) => base(i, jc, k));
    for (const f of m.fins) {
      const half = pins ? chord(f, at - f.y) : 0;
      if (pins ? !half : !(yc > f.y0 && yc < f.y1)) continue;
      S.face(pins ? [f.x - half, f.x + half] : xb.slice(f.ix0, f.ix1 + 1), zf, (x, v) => put(x, tb + v), n, (i, k) => nBase + f.off + (pins ? 0 : i * nzf) + k);
    }
    for (const ln of m.lanes) if (yc > ln.y0 && yc < ln.y1) C.face(xb, z, put, n, (i) => start + ln.off + i);
  } else if (at < tb - 1e-6 || (at <= tb + 1e-6 && near > 0)) {
    // the base (a cut at its top seen from above shows it; seen from below the base is gone and the fins' feet are cut)
    const kc = behind(zb);
    S.face(xb, yb, (x, y) => [x, y, at], n, (i, j) => base(i, j, kc));
  } else {
    const kf = behind([...zf].map((v) => tb + v));
    for (const f of m.fins) {
      if (pins) S.disc(f.x, f.y, at, f.D / 2, sidesOf(m), near, nBase + f.off + kf);
      else S.face(xb.slice(f.ix0, f.ix1 + 1), [f.y0, f.y1], (x, y) => [x, y, at], n, (i) => nBase + f.off + i * nzf + kf);
    }
    for (const { lanes, ys } of slabs(m)) C.face(xb, ys, (x, y) => [x, y, at], n, (i, j) => start + lanes[j].off + i);
  }
  return { solid: S.done(), coolant: C.done() };
}

// The field's arrays end to end, as the parts' cells count them.
export function joinField({ base, fin, fluid }) {
  const all = new Float32Array(base.length + fin.length + fluid.length);
  all.set(base); all.set(fin, base.length); all.set(fluid, base.length + fin.length);
  return all;
}
export function fillTemps(out, cell, all) { for (let v = 0; v < cell.length; v++) out[v] = all[cell[v]]; }
