// The pictures behind the CFD check: OpenFOAM's channel and the in-browser solver on the same evenly heated sink
// (server/cfd/compare.js), reduced to the same lines and sections so the page can draw them over each other.
//
//   along: the coolant mixed across the channel (flow-weighted), the middle fin's tip, and the base's underside mean,
//     at every cell along the flow
//   up: the fin from root to tip at mid-length, and the coolant beside it (CFD: mixed across the gap at each height;
//     the solver: its one bulk temperature)
//   sections: the unit cell (half a fin, half the gap, the base under them) across the flow at 0, 5, … 100% of the
//     length: the CFD's every cell (temperature, and the streamwise velocity in the coolant, null in the solid), the
//     solver's base cells, fin nodes (finY: where the fin is across the cell) and coolant stream there (the solver's
//     velocity is the channel's mean). Offset strips: the fin is the strip of that row, in the cell's first band in
//     the even rows and its last in the odd (server/cfd/channel.js)
//
// The CFD side reads the run's last time: T and U in each region, and the cell centres (Allrun writes them with
// postProcess -func writeCellCentres). blockMesh's cells are axis-aligned boxes, so the centres fall on one grid in x,
// y and z, and each cell's faces sit halfway between its centre and its neighbours' (built outward from the walls).
// Lengths in mm, temperatures in °C.
import fs from 'node:fs';
import path from 'node:path';
import { readField } from './foamField.js';
import { alongFlow, upFin } from '../../src/lib/thermal/series.js';
import { baseAt, cellOf, dims, mid } from '../../src/lib/thermal/mesh.js';
import { finPitch } from '../../src/lib/thermal/design.js';

const K = 273.15;
export const SECTION_AT = Array.from({ length: 21 }, (_, n) => n / 20);
const r3 = (v) => Math.round(v * 1000) / 1000;
const r4 = (v) => Math.round(v * 10000) / 10000;

const latestTime = (dir) => fs.readdirSync(dir).filter((n) => /^\d+(\.\d+)?$/.test(n) && +n > 0).sort((a, b) => a - b).pop();

// the sorted distinct centres along one axis (mm) and a lookup from a coordinate (m) to its index
function axis(lists) {
  const keys = new Map();
  for (const [v, c] of lists) for (let n = c; n < v.length; n += 3) keys.set(Math.round(v[n] * 1e9), v[n] * 1e3);
  const sorted = [...keys.entries()].sort((a, b) => a[0] - b[0]), at = new Map(sorted.map(([k], i) => [k, i]));
  return { c: sorted.map(([, v]) => v), of: (m) => at.get(Math.round(m * 1e9)) };
}

// cell faces from the centres, outward from the first wall: each face is as far past a centre as the one before it
function edges(c, start, end) {
  const e = [start];
  for (const v of c) e.push(2 * v - e[e.length - 1]);
  if (Math.abs(e[e.length - 1] - end) > 1e-3) throw new Error(`cell faces don't close (${e[e.length - 1]} mm, expected ${end})`);
  e[e.length - 1] = end;
  return e;
}

// The CFD's fields on the unit cell's grid: T and the streamwise velocity at (i, k, j) = (i·nz + k)·ny + j.
export function readChannelGrid(dir, geo) {
  const t = latestTime(dir);
  if (!t) throw new Error('the run wrote no fields');
  const f = (region, name) => readField(path.join(dir, t, region, name));
  const fc = f('fluid', 'C'), sc = f('solid', 'C'), fT = f('fluid', 'T'), sT = f('solid', 'T'), fU = f('fluid', 'U');
  const lists = (c) => [[fc.internal, c], [sc.internal, c]];
  const X = axis(lists(0)), Y = axis(lists(1)), Z = axis(lists(2));
  const nx = X.c.length, ny = Y.c.length, nz = Z.c.length, total = fT.internal.length + sT.internal.length;
  // (a mesh not on one grid, a pin cell's O-grids, has far more distinct centres than its cells fill: refused before
  // the arrays are made)
  if (nx * ny * nz !== total) throw new Error('the cells don\'t fill a structured grid');
  const T = new Float64Array(nx * ny * nz).fill(NaN), U = new Float64Array(nx * ny * nz);
  const solid = new Uint8Array(nx * ny * nz);
  const put = (C, Tf, Uf) => {
    for (let n = 0; n < Tf.length; n++) {
      const i = X.of(C[3 * n]), j = Y.of(C[3 * n + 1]), k = Z.of(C[3 * n + 2]), q = (i * nz + k) * ny + j;
      T[q] = Tf[n] - K; if (Uf) U[q] = Uf[3 * n]; else solid[q] = 1;
    }
  };
  put(fc.internal, fT.internal, fU.internal); put(sc.internal, sT.internal, null);
  if (T.some(Number.isNaN)) throw new Error('the cells don\'t fill a structured grid');
  // the heater's face: the base's underside temperature at each (i, j)
  const bC = sc.patches.bottom?.value, bT = sT.patches.bottom?.value, under = new Float64Array(nx * ny).fill(NaN);
  if (bC && bT?.length) for (let n = 0; n < bT.length; n++) under[X.of(bC[3 * n]) * ny + Y.of(bC[3 * n + 1])] = bT[n] - K;
  return {
    nx, ny, nz, T, U, solid, under, xc: X.c, yc: Y.c, zc: Z.c,
    xe: edges(X.c, 0, geo.L), ye: edges(Y.c, 0, geo.y2), ze: edges(Z.c, 0, geo.tb + geo.H),
    jFin: geo.strip ? 0 : Y.c.filter((y) => y < geo.half).length, kBase: Z.c.filter((z) => z < geo.tb).length,
  };
}

function cfdLines(g, geo) {
  const { nx, ny, nz, T, U, solid, under, xc, ye, ze, kBase } = g, at = (i, k, j) => (i * nz + k) * ny + j;
  const dy = (j) => ye[j + 1] - ye[j], dz = (k) => ze[k + 1] - ze[k];
  // the fin across the cell at (i, k): its solid cells (a strip's where the rows change); the coolant: the rest
  const finMean = (i, k) => { let s = 0, w = 0; for (let j = 0; j < ny; j++) if (solid[at(i, k, j)]) { s += T[at(i, k, j)] * dy(j); w += dy(j); } return s / w; };
  const mixedAt = (i, k) => { let s = 0, w = 0; for (let j = 0; j < ny; j++) { const q = at(i, k, j); if (solid[q]) continue; const m = Math.max(U[q], 0) * dy(j); s += T[q] * m; w += m; } return [s, w]; };
  const cool = [], tip = [], mean = [];
  for (let i = 0; i < nx; i++) {
    let s = 0, w = 0;
    for (let k = kBase; k < nz; k++) { const [a, b] = mixedAt(i, k); s += a * dz(k); w += b * dz(k); }
    cool.push([r4(xc[i]), r3(s / w)]);
    tip.push([r4(xc[i]), r3(finMean(i, nz - 1))]);
    let us = 0, uw = 0; for (let j = 0; j < ny; j++) { const v = under[i * ny + j]; if (Number.isFinite(v)) { us += v * dy(j); uw += dy(j); } }
    if (uw > 0) mean.push([r4(xc[i]), r3(us / uw)]);
  }
  const im = nearest(xc, geo.L / 2), fin = [], coolUp = [];
  for (let k = kBase; k < nz; k++) {
    const z = r4(g.zc[k] - geo.tb), [a, b] = mixedAt(im, k);
    fin.push([z, r3(finMean(im, k))]); coolUp.push([z, r3(a / b)]);
  }
  return { along: { cool, tip, mean }, up: { x: r4(xc[im]), fin, cool: coolUp } };
}

const nearest = (c, v) => c.reduce((b, x, i) => (Math.abs(x - v) < Math.abs(c[b] - v) ? i : b), 0);

// The solver's unit cell at x (mm): the fin there (fin: its index in the mesh), the base under it and half the gap
// beside it, the coolant stream there. y measured from yc, the cell's edge (the even rows' fin's middle plane), as the
// CFD's; finY: the fin's span across the cell.
function solverSection(m, f, fin, xmm, geo, yc) {
  const { nzb, nzf } = dims(m), F = m.fins[fin], ix = Math.min(F.ix1 - 1, Math.max(F.ix0, cellOf(m.xb, xmm)));
  const base = [], finCells = [], fa = Math.max(0, F.y0 - yc), fb = Math.min(geo.y2, F.y1 - yc);
  for (let j = 0; j < m.yb.length - 1; j++) {
    const a = Math.max(m.yb[j], yc) - yc, b = Math.min(m.yb[j + 1], yc + geo.y2) - yc;
    if (b - a < 1e-9) continue;
    for (let k = 0; k < nzb; k++) base.push([r4(a), r4(b), r4(m.zb[k]), r4(m.zb[k + 1]), r3(baseAt(m, f, ix, j, k))]);
  }
  for (let k = 0; k < nzf; k++) finCells.push([r4(m.tb + m.zf[k]), r4(m.tb + m.zf[k + 1]), r3(f.fin[F.off + (ix - F.ix0) * nzf + k])]);
  // the coolant: plates, the channel beside the fin; strips (a stream per y cell), the one in the middle of the gap
  const gapMid = yc + (fa < 1e-6 ? (fb + geo.y2) / 2 : fa / 2);
  const lane = (m.type === 'strip' ? m.lanes.find((l) => gapMid >= l.y0 && gapMid <= l.y1) : m.lanes.find((l) => l.y0 >= F.y1 - 1e-6)) || m.lanes[m.lanes.length - 1];
  return { x: r4(mid(m.xb, ix)), base, fin: finCells, finY: [r4(fa), r4(fb)], cool: r3(f.fluid[lane.off + ix]) };
}

// design: the evenly heated design both solved; res: the solver's result for it; dir: the CFD run.
export function channelVisual(design, res, dir) {
  const strip = design.fin.type === 'strip';
  const geo = { L: design.base.L, tb: design.base.t, H: design.fin.H, half: design.fin.t / 2, y2: finPitch(design).pitch / 2, strip };
  const g = readChannelGrid(dir, geo), cfd = cfdLines(g, geo);
  const m = res.mesh, f = res.steady;
  // the cell's fin: plates, the middle one; strips, the middle fin's strip in the row at x (its first row's middle
  // plane the cell's edge)
  const mi = Math.floor(design.fin.N / 2), strips = strip ? m.fins.map((F, k) => [F, k]).filter(([F]) => F.fin === mi) : null;
  const finAt = (x) => (strip ? (strips.find(([F]) => x >= F.x0 - 1e-9 && x <= F.x1 + 1e-9) || strips[strips.length - 1])[1] : Math.floor(m.fins.length / 2));
  const first = strip ? strips.find(([F]) => F.row === 0)[0] : m.fins[finAt(0)], yc = (first.y0 + first.y1) / 2;
  const along = alongFlow(m, f, finAt(geo.L / 2)), up = upFin(m, f, finAt(cfd.up.x), cfd.up.x);
  const pts = (a) => a.map(([x, v]) => [r4(x), r3(v)]);
  let uMax = 0;
  const sections = SECTION_AT.map((u) => {
    const i = nearest(g.xc, u * geo.L), T = [], U = [];
    for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) {
      const q = (i * g.nz + k) * g.ny + j, fluid = !g.solid[q];
      T.push(r3(g.T[q])); U.push(fluid ? r3(g.U[q]) : null);
      if (fluid) uMax = Math.max(uMax, g.U[q]);
    }
    return { at: u, x: r4(g.xc[i]), cfd: T, u: U, solver: solverSection(m, f, finAt(g.xc[i]), g.xc[i], geo, yc) };
  });
  let lo = Infinity, hi = -Infinity;
  const see = (v) => { if (v < lo) lo = v; if (v > hi) hi = v; };
  for (const s of sections) { s.cfd.forEach(see); s.solver.base.forEach((b) => see(b[4])); s.solver.fin.forEach((b) => see(b[2])); see(s.solver.cool); }
  return {
    geo: { ...geo, ye: g.ye.map(r4), ze: g.ze.map(r4), jFin: g.jFin, kBase: g.kBase },
    along: { cfd: cfd.along, solver: { cool: pts(along.cool), tip: pts(along.tip), mean: pts(along.mean) } },
    up: { x: cfd.up.x, cfd: { fin: cfd.up.fin, cool: cfd.up.cool }, solver: { fin: pts(up.pts), cool: r3(up.cool), x: r4(up.x) } },
    sections, scale: [r3(lo), r3(hi)],
    // the streamwise velocity (m/s): the CFD's at every coolant cell of each section; the solver has only the mean
    flow: { max: r3(uMax), solver: r3(res.summary.Uch) },
  };
}
