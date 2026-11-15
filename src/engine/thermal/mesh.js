// The solver's mesh: grids for the base, the fins (plates and strips as 2D sheets, pins as 1D rods) and the
// coolant's streams, aligned so every fin footprint, strip end and pin row falls on cell faces. Lengths in mm (the
// views read this mesh too: lib/thermal/mesh); the solver converts to m.
import { isPin } from '../../lib/thermal/design.js';
import { finCenters, pinCenters, stripSegments } from '../../lib/thermal/geometry.js';

export const RES = {
  coarse: { nx: 14, nzf: 6, nzb: 2, gap: 1, perPitch: 2, laneMax: 24 },
  normal: { nx: 26, nzf: 10, nzb: 3, gap: 2, perPitch: 4, laneMax: 40 },
  fine: { nx: 44, nzf: 16, nzb: 4, gap: 3, perPitch: 6, laneMax: 64 },
};

// sorted, near-duplicates (within tol) dropped, the ends kept exactly
function edges(list, lo, hi, tol) {
  const s = list.filter((v) => v > lo + tol && v < hi - tol).sort((a, b) => a - b), out = [lo];
  for (const v of s) if (v - out[out.length - 1] > tol) out.push(v);
  if (hi - out[out.length - 1] < tol) out.pop();
  out.push(hi);
  return out;
}
// each interval of a split into n equal parts
const subdivide = (e, n) => e.flatMap((v, i) => (i === e.length - 1 ? [v] : Array.from({ length: n }, (_, q) => v + ((e[i + 1] - v) * q) / n)));
// the cell whose span holds v (edges ascending)
function cellOf(e, v) { let lo = 0, hi = e.length - 1; while (hi - lo > 1) { const c = (lo + hi) >> 1; if (e[c] <= v) lo = c; else hi = c; } return lo; }
const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);

export function buildMesh(d) {
  const R = RES[d.solver.res] || RES.normal, { L, W, t: tb } = d.base, f = d.fin, H = f.H, type = f.type;
  const pins = isPin(type), srcX = d.sources.flatMap((s) => [s.x - s.l / 2, s.x + s.l / 2]), srcY = d.sources.flatMap((s) => [s.y - s.w / 2, s.y + s.w / 2]);
  let xb, yb, fins, lanes = [];

  if (pins) {
    const P = pinCenters(d), SL = L / f.nx, ST = W / f.ny, per = R.perPitch;
    // a cell edge at every row boundary and pin center, the source edges, then each piece split
    xb = edges([...range(1, f.nx).map((i) => i * SL), ...srcX], 0, L, 0.3);
    xb = subdivide(xb, Math.max(1, Math.round((per * f.nx) / (xb.length - 1))));
    // across: half-pitch lines (staggered pins sit on them), the pins' edges, and the source edges
    const ys = []; for (let j = 1; j < 2 * f.ny; j++) ys.push((j * ST) / 2);
    yb = edges([...ys, ...srcY], 0, W, 0.3);
    yb = subdivide(yb, Math.max(1, Math.round(Math.min(R.laneMax, (per / 2) * 2 * f.ny) / (yb.length - 1))));
    fins = P.map((p) => ({ x: p.x, y: p.y, D: f.D, ix: cellOf(xb, p.x), iy: cellOf(yb, p.y), row: p.row, col: p.col }));
    // the coolant: one stream per y cell, its own lane
    lanes = range(0, yb.length - 1).map((j) => ({ y0: yb[j], y1: yb[j + 1], j0: j, j1: j + 1 }));
  } else {
    const segs = type === 'strip' ? stripSegments(d) : finCenters(d).map((y, i) => ({ x0: 0, x1: L, y, fin: i, row: 0 }));
    const t = f.t, ends = [...new Set(segs.flatMap((s) => [s.x0, s.x1]))];
    // along: the strip ends, source edges, then enough cells per strip
    xb = edges([...ends, ...srcX], 0, L, 0.3);
    xb = subdivide(xb, Math.max(1, Math.round(R.nx / (xb.length - 1))));
    // across: every fin's two faces exactly; each gap split; source edges only where they fall in a gap
    const faces = segs.flatMap((s) => [s.y - t / 2, s.y + t / 2]);
    const fy = edges(faces, 0, W, 1e-6), inFin = (v) => segs.some((s) => v > s.y - t / 2 - 0.15 && v < s.y + t / 2 + 0.15);
    let y = [];
    for (let i = 0; i < fy.length - 1; i++) {
      const a = fy[i], b = fy[i + 1], m = (a + b) / 2, solid = segs.some((s) => m > s.y - t / 2 && m < s.y + t / 2);
      const n = solid ? 1 : Math.max(1, Math.min(R.gap, Math.round((b - a) / 0.6)));
      for (let q = 0; q < n; q++) y.push(a + ((b - a) * q) / n);
    }
    y.push(W);
    yb = edges([...y, ...srcY.filter((v) => !inFin(v))], 0, W, 0.12);
    fins = segs.map((s) => ({ y0: s.y - t / 2, y1: s.y + t / 2, x0: s.x0, x1: s.x1, ix0: cellOf(xb, s.x0 + 1e-9), ix1: cellOf(xb, s.x1 - 1e-9) + 1, row: s.row, fin: s.fin }));
    if (type === 'plate') {
      // the channels between fins (and the half channels at the edges)
      const bounds = [0, ...fins.flatMap((fn) => [fn.y0, fn.y1]), W];
      for (let i = 0; i < bounds.length; i += 2) if (bounds[i + 1] - bounds[i] > 1e-6) lanes.push({ y0: bounds[i], y1: bounds[i + 1], j0: cellOf(yb, bounds[i] + 1e-9), j1: cellOf(yb, bounds[i + 1] - 1e-9) + 1 });
    } else {
      // strips: the fins move every row, so each y cell is a stream of its own, mixed with its neighbors
      lanes = range(0, yb.length - 1).map((j) => ({ y0: yb[j], y1: yb[j + 1], j0: j, j1: j + 1 }));
    }
  }

  const zb = range(0, R.nzb + 1).map((k) => (tb * k) / R.nzb), zf = range(0, R.nzf + 1).map((k) => (H * k) / R.nzf);
  const nx = xb.length - 1, ny = yb.length - 1, nzb = R.nzb, nzf = R.nzf;
  // node numbering: base, then fins, then coolant
  let off = 0;
  for (const fn of fins) { fn.off = off; off += pins ? nzf : (fn.ix1 - fn.ix0) * nzf; }
  const nFin = off;
  lanes.forEach((ln, n) => { ln.off = n * nx; });
  const sources = d.sources.map((s) => ({ name: s.name, x0: s.x - s.l / 2, x1: s.x + s.l / 2, y0: s.y - s.w / 2, y1: s.y + s.w / 2, P: s.P }));
  return {
    type, L, W, tb, H, xb, yb, zb, zf, fins, lanes, sources,
    nx, ny, nzb, nzf, nBase: nx * ny * nzb, nFin, nFluid: lanes.length * nx,
  };
}
