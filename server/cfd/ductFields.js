// Reading the open-sink duct case (server/cfd/duct.js): the numbers it is run for, and the pictures of the flow.
//
//   ductResult(dir, meta) → { dp, dpMixed, share, tipShare, sideShare, Ufin, along, … }: the floor taps' static pressure difference
//     (Pa), the sink's drag over the duct's area (the static drop once the streams have mixed, Pa), the share of the
//     duct's flow passing between the fins (through the footprint W × H) at mid-length and along the sink, the mean
//     velocity there
//   ductVisual(dir, meta, g?) → the pictures: the speed on a plane along the centre channel (side view) and across
//     the fins at mid-height (top view), with streamlines through both; and streamlines in 3D for the sink's 3D view
//     (lines3d: the half duct's, y from the centreline, the client mirrors them)
//
// The cells lie on one structured grid (blockMesh's box, the fins cut out), so they are put on it by their centres
// (written by postProcess -func writeCellCentres) and the faces rebuilt from the walls inward, as in channelFields.js.
// Lengths in mm, velocities in m/s.
import fs from 'node:fs';
import path from 'node:path';
import { readField } from './foamField.js';
import { readMonitors } from './run.js';

// The duct case's settle test (server/cfd/run.js runCase settle): the floor taps' difference and the middle channel's
// streamwise velocity, their means over successive 100-iteration windows within 0.05%.
export const ductSettle = {
  window: 100, tol: 5e-4,
  read(dir) {
    const m = readMonitors(dir), p = Object.entries(m).find(([k]) => /taps.*\/p$/.test(k))?.[1] || [], U = Object.entries(m).find(([k]) => /taps.*\/U$/.test(k))?.[1] || [];
    const u = new Map(U.filter((r) => r.length >= 10).map((r) => [r[0], r[7]]));
    return p.filter((r) => r.length >= 4 && u.has(r[0])).map((r) => [r[0], r[1] - r[2], u.get(r[0])]).filter((r) => r.every(Number.isFinite));
  },
};

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const latestTime = (dir) => fs.readdirSync(dir).filter((n) => /^\d+(\.\d+)?$/.test(n) && +n > 0).sort((a, b) => a - b).pop();

function axisOf(C, comp) {
  const keys = new Map();
  for (let n = comp; n < C.length; n += 3) keys.set(Math.round(C[n] * 1e9), C[n] * 1e3);
  const sorted = [...keys.entries()].sort((a, b) => a[0] - b[0]), at = new Map(sorted.map(([k], i) => [k, i]));
  return { c: sorted.map(([, v]) => v), of: (m) => at.get(Math.round(m * 1e9)) };
}
function faces(c, start, end) {
  const e = [start];
  for (const v of c) e.push(2 * v - e[e.length - 1]);
  if (Math.abs(e[e.length - 1] - end) > 1e-3) throw new Error(`cell faces don't close (${e[e.length - 1]} mm, expected ${end})`);
  e[e.length - 1] = end;
  return e;
}

// The run's fields on the box's grid: U (3 per cell) and p (Pa), NaN where a fin is; index (k·ny + j)·nx + i.
export function readDuctGrid(dir, meta) {
  const t = latestTime(dir);
  if (!t) throw new Error('the run wrote no fields');
  const C = readField(path.join(dir, t, 'C')).internal, U = readField(path.join(dir, t, 'U')).internal, p = readField(path.join(dir, t, 'p')).internal;
  const X = axisOf(C, 0), Y = axisOf(C, 1), Z = axisOf(C, 2), nx = X.c.length, ny = Y.c.length, nz = Z.c.length;
  const u = new Float64Array(3 * nx * ny * nz).fill(NaN), P = new Float64Array(nx * ny * nz).fill(NaN);
  for (let n = 0; n < p.length; n++) {
    const q = (Z.of(C[3 * n + 2]) * ny + Y.of(C[3 * n + 1])) * nx + X.of(C[3 * n]);
    u[3 * q] = U[3 * n]; u[3 * q + 1] = U[3 * n + 1]; u[3 * q + 2] = U[3 * n + 2]; P[q] = p[n] * meta.rho;
  }
  return {
    nx, ny, nz, u, p: P, xc: X.c, yc: Y.c, zc: Z.c,
    xe: faces(X.c, meta.start[0], meta.end[0]), ye: faces(Y.c, meta.start[1], meta.end[1]), ze: faces(Z.c, meta.start[2], meta.end[2]),
  };
}

const nearest = (c, v) => c.reduce((b, x, i) => (Math.abs(x - v) < Math.abs(c[b] - v) ? i : b), 0);

// The flow at x cell i (m³/s): through the footprint (y < W/2, z < H), over the tips (y < W/2, z ≥ H), past the side
// (y ≥ W/2), and through the whole half duct.
function flowAt(g, meta, i) {
  let fin = 0, all = 0, tip = 0, side = 0;
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) {
    const ux = g.u[3 * ((k * g.ny + j) * g.nx + i)];
    if (!Number.isFinite(ux)) continue;
    const a = (g.ye[j + 1] - g.ye[j]) * (g.ze[k + 1] - g.ze[k]) * 1e-6;
    all += ux * a;
    if (g.yc[j] >= meta.W / 2) side += ux * a;
    else if (g.zc[k] < meta.H) fin += ux * a;
    else tip += ux * a;
  }
  return { fin, all, tip, side };
}

export function ductResult(dir, meta, g = readDuctGrid(dir, meta)) {
  const mon = readMonitors(dir), taps = Object.entries(mon).find(([k]) => /taps.*\/p$/.test(k))?.[1] || [];
  // the taps' difference: its mean over the last 200 iterations (20 samples), and how far it ranged there, relative
  const tail = taps.slice(-20).map((r) => (r[1] - r[2]) * meta.rho), dp = tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : NaN;
  const drift = tail.length ? (Math.max(...tail) - Math.min(...tail)) / Math.abs(dp) : NaN;
  const Q = meta.V * meta.Wd * meta.Hd * 1e-6, Afin = (meta.W / 2) * meta.H * 1e-6 - meta.fins.reduce((a, [y0, y1]) => a + (y1 - y0), 0) * meta.H * 1e-6;
  const along = [];
  for (let i = 0; i < g.nx; i++) if (g.xc[i] > 0 && g.xc[i] < meta.L) along.push([r2(g.xc[i]), r3(flowAt(g, meta, i).fin / Q)]);
  const mid = flowAt(g, meta, nearest(g.xc, meta.L / 2));
  // the sink's drag over the (half) duct's area: the mixed-out drop (no sinkForce in runs from before it was added)
  const F = Object.entries(mon).find(([k]) => /sinkForce.*force\.dat$/.test(k))?.[1]?.slice(-20) || [];
  const dpMixed = F.length ? F.reduce((a, r) => a + r[1], 0) / F.length / (meta.Wd * meta.Hd * 1e-6) : null;
  // heated (tune.heat): the conductance of ideal fins at 1 K above the inlet, W/K, the whole sink: ρc_p·2∫φT, outlet
  const Hq = Object.entries(mon).find(([k]) => /heatOut.*\.dat$/.test(k))?.[1]?.slice(-20) || [];
  const G = Hq.length ? (2 * meta.rho * meta.cp * Hq.reduce((a, r) => a + r[1], 0)) / Hq.length : null;
  return { dp, dpMixed, G, drift, share: mid.fin / Q, tipShare: mid.tip / Q, sideShare: mid.side / Q, Ufin: mid.fin / Afin, continuity: mid.all / Q - 1, along, Q: 2 * Q };
}

// ---- the pictures ----

// The velocity at a point (mm), trilinear between the cell centres around it; a fin's cell counts as still (a wall).
function sampler(g) {
  const find = (c, v) => { let lo = 0, hi = c.length - 1; if (v <= c[0]) return [0, 0, 0]; if (v >= c[hi]) return [hi, hi, 0]; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= v) lo = m; else hi = m; } return [lo, hi, (v - c[lo]) / (c[hi] - c[lo])]; };
  return (x, y, z) => {
    const [i0, i1, fx] = find(g.xc, x), [j0, j1, fy] = find(g.yc, y), [k0, k1, fz] = find(g.zc, z), out = [0, 0, 0];
    for (const [k, wz] of [[k0, 1 - fz], [k1, fz]]) for (const [j, wy] of [[j0, 1 - fy], [j1, fy]]) for (const [i, wx] of [[i0, 1 - fx], [i1, fx]]) {
      const w = wx * wy * wz, q = 3 * ((k * g.ny + j) * g.nx + i);
      if (w === 0 || !Number.isFinite(g.u[q])) continue;
      out[0] += w * g.u[q]; out[1] += w * g.u[q + 1]; out[2] += w * g.u[q + 2];
    }
    return out;
  };
}

// A streamline from a seed (mm), forward, midpoint steps of a fraction of the local cell; stops where the air stills,
// leaves the box, or after a few lengths of it. Points [x, y, z, speed] every `every` mm (default 1/160 of the box).
function streamline(g, at, seed, box, V, every = (box.x1 - box.x0) / 160) {
  const step = (x, y, z) => {
    const cell = (c, e, v) => { let lo = 0, hi = c.length; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (e[m] <= v) lo = m; else hi = m; } return e[Math.min(lo + 1, e.length - 1)] - e[lo]; };
    return Math.max(0.05, Math.min(3, 0.4 * Math.min(cell(g.xc, g.xe, x), cell(g.yc, g.ye, y), cell(g.zc, g.ze, z))));
  };
  let [x, y, z] = seed, len = 0, last = -Infinity;
  const pts = [], maxLen = 3 * (box.x1 - box.x0);
  for (let n = 0; n < 20000 && len < maxLen; n++) {
    const u = at(x, y, z), s = Math.hypot(u[0], u[1], u[2]);
    if (s < 0.01 * V) break;
    if (len - last >= every) { pts.push([r2(x), r2(y), r2(z), r3(s)]); last = len; }
    const h = step(x, y, z), xm = x + 0.5 * h * u[0] / s, ym = y + 0.5 * h * u[1] / s, zm = z + 0.5 * h * u[2] / s;
    const um = at(xm, ym, zm), sm = Math.hypot(um[0], um[1], um[2]);
    if (sm < 1e-9) break;
    x += h * um[0] / sm; y += h * um[1] / sm; z += h * um[2] / sm; len += h;
    y = Math.max(0, y); // the symmetry plane: a line on it stays on it
    if (x < box.x0 || x > box.x1 || y > box.y1 || z < 0 || z > box.z1) break;
  }
  return pts;
}

export function ductVisual(dir, meta, g = readDuctGrid(dir, meta)) {
  const { L, H, W, Wd, Hd, V } = meta, at = sampler(g);
  const x0 = -Math.min(meta.Lu, 0.6 * Math.max(L, H)), x1 = L + Math.min(meta.Ld, 2 * Math.max(L, Hd));
  const box = { x0, x1, y1: Wd, z1: Hd };
  const is = []; for (let i = 0; i < g.nx; i++) if (g.xc[i] >= x0 && g.xc[i] <= x1) is.push(i);
  const xe = [g.xe[is[0]], ...is.map((i) => g.xe[i + 1])].map(r2);
  const speed = (q) => (Number.isFinite(g.u[3 * q]) ? r3(Math.hypot(g.u[3 * q], g.u[3 * q + 1], g.u[3 * q + 2])) : null);
  let uMax = 0;
  // the side view: the plane through the middle of the channel next to the centreline
  const f = meta.fins, midY = meta.sideY ?? (f.length > 1 ? (f[0][1] + f[1][0]) / 2 : f.length ? (f[0][1] + W / 2) / 2 : W / 4);
  const j0 = nearest(g.yc, midY), side = [];
  for (let k = 0; k < g.nz; k++) for (const i of is) { const v = speed((k * g.ny + j0) * g.nx + i); side.push(v); if (v > uMax) uMax = v; }
  // the top view: the plane at the fins' mid-height
  const k0 = nearest(g.zc, H / 2), top = [];
  for (let j = 0; j < g.ny; j++) for (const i of is) { const v = speed((k0 * g.ny + j) * g.nx + i); top.push(v); if (v > uMax) uMax = v; }
  // streamlines from upstream across the height (side) and across the width (top), and a few from inside the wake
  const n = 9, sx = x0 + 0.5;
  const sideLines = [];
  for (let s = 0; s < n; s++) sideLines.push(streamline(g, at, [sx, g.yc[j0], ((s + 0.5) / n) * Hd], box, V));
  for (const fz of [0.3, 0.7]) sideLines.push(streamline(g, at, [L + 0.15 * Math.max(H, L), g.yc[j0], fz * H], box, V));
  const topLines = [];
  for (let s = 0; s < 7; s++) topLines.push(streamline(g, at, [sx, ((s + 0.5) / 7) * Wd, g.zc[k0]], box, V));
  for (const fy of [0.3, 0.75]) topLines.push(streamline(g, at, [L + 0.15 * Math.max(H, L), fy * (W / 2), g.zc[k0]], box, V));
  const keep = (ls) => ls.filter((l) => l.length > 3);
  return {
    geo: { L, W, H, Wd, Hd, fins: f, x0: r2(x0), x1: r2(x1), yPlane: r2(g.yc[j0]), zPlane: r2(g.zc[k0]) },
    lines3d: keep(lines3d(g, at, meta, x0)),
    V, uMax: r3(uMax), xe,
    side: { ze: g.ze.map(r2), speed: side, lines: keep(sideLines).map((l) => l.map(([x, , z, s]) => [x, z, s])) },
    top: { ye: g.ye.map(r2), speed: top, lines: keep(topLines).map((l) => l.map(([x, y, , s]) => [x, y, s])) },
  };
}

// Streamlines in 3D, for the sink's 3D view: from upstream through three of the gaps at two heights (the upper ones
// show the air leaving over the tips), over the tips and beside the sink in its clearances, and two from inside the
// wake. The half duct's (y ≥ 0 from the centreline). Shorter downstream than the flat views, so the sink stays large.
function lines3d(g, at, meta, x0) {
  const { L, H, W, Wd, Hd, V, fins } = meta, tip = Hd - H, side = Wd - W / 2, sx = x0 + 0.5;
  const box = { x0, x1: L + Math.min(meta.Ld, 1.2 * Math.max(L, Hd)), y1: Wd, z1: Hd }, every = (box.x1 - box.x0) / 110;
  const gaps = [];
  if (fins.length && fins[0][0] > 0.2) gaps.push(fins[0][0] / 2);
  for (let n = 0; n + 1 < fins.length; n++) gaps.push((fins[n][1] + fins[n + 1][0]) / 2);
  if (fins.length && W / 2 - fins[fins.length - 1][1] > 0.2) gaps.push((fins[fins.length - 1][1] + W / 2) / 2);
  const pickN = Math.min(3, gaps.length), ys = Array.from({ length: pickN }, (_, n) => gaps[Math.round((n * (gaps.length - 1)) / Math.max(1, pickN - 1))]);
  const seeds = [];
  for (const y of new Set(ys)) for (const fz of [0.35, 0.85]) seeds.push([sx, y, fz * H]);
  if (tip > 0.5) for (const fy of [0.25, 0.75]) seeds.push([sx, fy * (W / 2), H + 0.45 * tip]);
  if (side > 0.5) {
    seeds.push([sx, W / 2 + 0.5 * side, 0.5 * H]);
    if (tip > 0.5) seeds.push([sx, W / 2 + 0.5 * side, H + 0.45 * tip]);
  }
  for (const fz of [0.3, 0.7]) seeds.push([L + 0.15 * Math.max(H, L), 0.5 * (W / 2), fz * H]);
  return seeds.map((sd) => streamline(g, at, sd, box, V, every));
}
