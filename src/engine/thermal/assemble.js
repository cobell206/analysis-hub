// Builds the conjugate heat network on a mesh (engine/thermal/mesh) as one sparse system: conduction in the base and
// fins (finite volumes, one material), each fin's root into the base, heat sources into the base's underside, the
// fins' and base's convection to the coolant stream beside them, and the coolant's advection along the flow.
//
// The wall–coolant coupling in each coolant cell is exact for walls at one temperature: a cell enters at T_up and
// leaves at T (its node), its walls conductances G_k = h·A_k. With NTU = ΣG/C (C = ṁ·cp), the cell's mean coolant
// temperature is a·T_up + (1 − a)·T with a = ((1 − e^−N)/N − e^−N)/(1 − e^−N), so each wall gives G_k(T_k − mean) and
// the coolant gains exactly what the walls lose (C·(T − T_up) = Σ G_k (T_k − mean)). a → 1/2 at small NTU, → 1/NTU
// at large, so a coarse cell does not overshoot the wall temperature as plain upwinding with the outlet value does.
import { System } from './sparse.js';

const MM = 1e-3;

export function wallMix(N) {
  if (N < 1e-6) return 0.5;
  const e = Math.exp(-N);
  return ((1 - e) / N - e) / (1 - e);
}

// The fixed parts of the network for a mesh and material: node volumes, conductances, convection areas.
// Returns { n, links: [[i, j, G]], cap (J/K per node), conv: [{ node, lane, ix, A, rw, kind }], srcCells }. A face's
// rw (m²·K/W) is the conduction from its node to its surface in series with 1/h (docs/thermal-solver.md §4.3): a
// fin's mean-to-surface t/6k, a pin's D/8k, the base floor's half cell. opts.tips: the fin tips convect (an open
// sink; under a shroud they are adiabatic). opts.pitch: [S_L, S_T] (pins, mm), for the root's constriction.
// An open sink's outside, in the bypass rather than a channel (out: [{ node, A, rw, x0, x1 (mm along the flow), kind }],
// to the bypass air at the inlet temperature): opts.side, the outer plate or strip fins' outside faces where they have
// no channel beside them (a side clearance, the outer fins flush with the base's edges); opts.tipOut, the tips (a tip
// clearance), instead of into the channels below them.
export function network(mesh, mat, opts = {}) {
  const { xb, yb, zb, zf, nx, ny, nzb, nzf, fins, lanes } = mesh, k = mat.k, rc = mat.rho * mat.cp;
  const pins = mesh.type.startsWith('pin');
  const nB = mesh.nBase, nF = mesh.nFin, n = nB + nF + mesh.nFluid;
  const dx = (i) => (xb[i + 1] - xb[i]) * MM, dy = (j) => (yb[j + 1] - yb[j]) * MM, dzb = (q) => (zb[q + 1] - zb[q]) * MM, dzf = (q) => (zf[q + 1] - zf[q]) * MM;
  const B = (i, j, q) => (q * ny + j) * nx + i;
  const links = [], cap = new Float64Array(n), conv = [], out = [];
  // the base
  for (let q = 0; q < nzb; q++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const id = B(i, j, q);
    cap[id] = rc * dx(i) * dy(j) * dzb(q);
    if (i + 1 < nx) links.push([id, B(i + 1, j, q), (k * dy(j) * dzb(q)) / ((dx(i) + dx(i + 1)) / 2)]);
    if (j + 1 < ny) links.push([id, B(i, j + 1, q), (k * dx(i) * dzb(q)) / ((dy(j) + dy(j + 1)) / 2)]);
    if (q + 1 < nzb) links.push([id, B(i, j, q + 1), (k * dx(i) * dy(j)) / ((dzb(q) + dzb(q + 1)) / 2)]);
  }
  const top = nzb - 1, laneOfCell = new Int32Array(ny).fill(-1);
  lanes.forEach((ln, l) => { for (let j = ln.j0; j < ln.j1; j++) laneOfCell[j] = l; });
  // the base's top: open area per cell (less fin and pin footprints), each convecting to its lane
  const open = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) open[j * nx + i] = dx(i) * dy(j);

  fins.forEach((f) => {
    if (pins) {
      const r = (f.D / 2) * MM, A = Math.PI * r * r, per = Math.PI * 2 * r;
      // the root over the cells the pin stands on, by the overlap of a square of the pin's area
      const half = (f.D * Math.sqrt(Math.PI)) / 4, share = [];
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const ox = Math.max(0, Math.min(xb[i + 1], f.x + half) - Math.max(xb[i], f.x - half)), oy = Math.max(0, Math.min(yb[j + 1], f.y + half) - Math.max(yb[j], f.y - half));
        if (ox * oy > 0) share.push([i, j, (ox * oy) / (4 * half * half)]);
      }
      // the root: the pin's half cell and the flux-tube constriction into the base (Yovanovich, §4.3.3)
      const [SL, ST] = opts.pitch || [f.D * 2, f.D * 2], ec = (f.D / 2) / Math.sqrt((SL * ST) / Math.PI);
      const Groot = 1 / (dzf(0) / 2 / (k * A) + (1 - Math.min(0.99, ec)) ** 1.5 / (2 * k * f.D * MM));
      for (const [i, j, w] of share) {
        links.push([B(i, j, top), nB + f.off, Groot * w]);
        open[j * nx + i] = Math.max(0, open[j * nx + i] - A * w);
      }
      // the lanes the pin's sides face, by the overlap of its diameter
      const faces = [];
      lanes.forEach((ln, l) => { const o = Math.max(0, Math.min(ln.y1, f.y + f.D / 2) - Math.max(ln.y0, f.y - f.D / 2)); if (o > 0) faces.push([l, o / f.D]); });
      f.ixs = share.map((s) => s[0]); // the x cells it covers (its coolant cells)
      for (let q = 0; q < nzf; q++) {
        const id = nB + f.off + q;
        cap[id] = rc * A * dzf(q);
        if (q + 1 < nzf) links.push([id, id + 1, (k * A) / ((dzf(q) + dzf(q + 1)) / 2)]);
        for (const [l, w] of faces) conv.push({ node: id, lane: l, ix: f.ix, A: per * dzf(q) * w, rw: (f.D * MM) / (8 * k), kind: 'pin', row: f.row });
      }
      if (opts.tipOut) out.push({ node: nB + f.off + nzf - 1, A, rw: 0, x0: f.x - f.D / 2, x1: f.x + f.D / 2, kind: 'tip' });
      else if (opts.tips) for (const [l, w] of faces) conv.push({ node: nB + f.off + nzf - 1, lane: l, ix: f.ix, A: A * w, rw: 0, kind: 'pin', row: f.row });
      return;
    }
    const t = (f.y1 - f.y0) * MM, cols = f.ix1 - f.ix0;
    // the base cells under the fin, and the lanes either side (plate: the channels; strip: the y cells beside it)
    const under = [];
    for (let j = 0; j < ny; j++) { const m = (yb[j] + yb[j + 1]) / 2; if (m > f.y0 && m < f.y1) under.push(j); }
    const left = laneAt(lanes, f.y0 - 1e-6), right = laneAt(lanes, f.y1 + 1e-6), rw = t / (6 * k);
    for (let c = 0; c < cols; c++) {
      const i = f.ix0 + c;
      for (const j of under) {
        const w = dy(j) / t;
        links.push([B(i, j, top), nB + f.off + c * nzf, (k * dx(i) * t * w) / (dzf(0) / 2 + dzb(top) / 2)]);
        open[j * nx + i] = 0;
      }
      for (let q = 0; q < nzf; q++) {
        const id = nB + f.off + c * nzf + q;
        cap[id] = rc * dx(i) * t * dzf(q);
        if (q + 1 < nzf) links.push([id, id + 1, (k * dx(i) * t) / ((dzf(q) + dzf(q + 1)) / 2)]);
        if (c + 1 < cols) links.push([id, id + nzf, (k * t * dzf(q)) / ((dx(i) + dx(i + 1)) / 2)]);
        const A = dx(i) * dzf(q);
        if (left >= 0) conv.push({ node: id, lane: left, ix: i, A, rw, kind: 'fin' });
        else if (opts.side) out.push({ node: id, A, rw, x0: xb[i], x1: xb[i + 1], kind: 'side' });
        if (right >= 0) conv.push({ node: id, lane: right, ix: i, A, rw, kind: 'fin' });
        else if (opts.side) out.push({ node: id, A, rw, x0: xb[i], x1: xb[i + 1], kind: 'side' });
        // a strip's leading and trailing edges, shared by the lanes either side
        if (mesh.type === 'strip' && (c === 0 || c === cols - 1)) {
          const Ae = t * dzf(q) * (cols === 1 ? 2 : 1);
          for (const l of [left, right]) if (l >= 0) conv.push({ node: id, lane: l, ix: i, A: Ae / 2, rw: 0, kind: 'fin' });
        }
      }
      // the tip, shared by the streams either side (open sinks only), or in the bypass over a tip clearance
      if (opts.tipOut) out.push({ node: nB + f.off + c * nzf + nzf - 1, A: dx(i) * t, rw: 0, x0: xb[i], x1: xb[i + 1], kind: 'tip' });
      else if (opts.tips) for (const l of [left, right]) if (l >= 0) conv.push({ node: nB + f.off + c * nzf + nzf - 1, lane: l, ix: i, A: (dx(i) * t) / 2, rw: 0, kind: 'fin' });
    }
  });
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const A = open[j * nx + i], l = laneOfCell[j];
    if (A > 1e-12 && l >= 0) conv.push({ node: B(i, j, top), lane: l, ix: i, A, rw: dzb(top) / (2 * k), kind: 'base' });
  }
  // the coolant's own volume per cell (for its heat capacity): its lane's width × the fin height × dx, less pins
  const fluidVol = new Float64Array(mesh.nFluid);
  lanes.forEach((ln) => { for (let i = 0; i < nx; i++) fluidVol[ln.off + i] = (ln.y1 - ln.y0) * MM * mesh.H * MM * dx(i); });
  if (pins) fins.forEach((f) => { const l = laneAt(lanes, f.y); if (l >= 0) fluidVol[lanes[l].off + f.ix] = Math.max(fluidVol[lanes[l].off + f.ix] * 0.2, fluidVol[lanes[l].off + f.ix] - Math.PI * (f.D * MM / 2) ** 2 * mesh.H * MM); });
  // the sources: the share of each one's power in each underside cell
  const srcCells = mesh.sources.map((s) => {
    const cells = [], area = (s.x1 - s.x0) * (s.y1 - s.y0);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const ox = Math.max(0, Math.min(xb[i + 1], s.x1) - Math.max(xb[i], s.x0)), oy = Math.max(0, Math.min(yb[j + 1], s.y1) - Math.max(yb[j], s.y0));
      if (ox * oy > 1e-12) cells.push([B(i, j, 0), (ox * oy) / area]);
    }
    return cells;
  });
  return { n, nB, nF, links, cap, conv, out, fluidVol, srcCells, dzb0: dzb(0) };
}

// the lane holding y, or −1 outside every lane
function laneAt(lanes, y) {
  for (let l = 0; l < lanes.length; l++) if (y >= lanes[l].y0 && y <= lanes[l].y1) return l;
  return -1;
}

// The system for one solve: the fixed network, the coolant's capacity rates C[lane][ix] (W/K, ṁ·cp of each cell),
// h for each convection face (W/m²·K), the source powers (W), the exchange between neighboring streams of a pin or
// strip bank (mix: [[lane, lane, ix, W/K]]), an open sink's outside to the bypass air at the inlet temperature
// (out: [[node, W/K]]), and for a time step the capacities over dt and the previous temperatures. The coolant's own
// heat capacity is on its node.
export function assemble(net, mesh, { C, h, power, Tin, dt, Told, fluidCap, mix = [], out = [] }) {
  const S = new System(net.n), { nx } = mesh, fl = net.nB + net.nF;
  for (const [i, j, G] of net.links) S.link(i, j, G);
  for (const [i, G] of out) S.ground(i, G, Tin);
  for (const [a, b, ix, G] of mix) S.link(fl + mesh.lanes[a].off + ix, fl + mesh.lanes[b].off + ix, G);
  // per coolant cell: its walls
  const cells = new Map();
  net.conv.forEach((c, q) => {
    const key = c.lane * nx + c.ix, G = c.A / (1 / h[q] + (c.rw || 0));
    if (!(G > 0)) return;
    let e = cells.get(key); if (!e) { e = { G: 0, walls: [] }; cells.set(key, e); }
    e.G += G; e.walls.push([c.node, G]);
  });
  mesh.lanes.forEach((ln, l) => {
    for (let i = 0; i < nx; i++) {
      const me = fl + ln.off + i, up = i > 0 ? me - 1 : -1, Cc = C[l][i], e = cells.get(l * nx + i);
      const SG = e ? e.G : 0, a = wallMix(SG / Cc);
      // the coolant: C(T − T_up) − Σ G_k (T_k − a T_up − (1 − a) T) = 0
      S.add(me, me, Cc + (1 - a) * SG);
      if (up >= 0) S.add(me, up, -(Cc - a * SG)); else S.rhs[me] += (Cc - a * SG) * Tin;
      if (e) for (const [w, G] of e.walls) {
        S.add(me, w, -G);
        // the wall: loses G (T_k − a T_up − (1 − a) T)
        S.add(w, w, G); S.add(w, me, -(1 - a) * G);
        if (up >= 0) S.add(w, up, -a * G); else S.rhs[w] += a * G * Tin;
      }
    }
  });
  net.srcCells.forEach((cells, s) => { for (const [node, w] of cells) S.source(node, power[s] * w); });
  if (dt) {
    for (let i = 0; i < fl; i++) S.ground(i, net.cap[i] / dt, Told[i]);
    for (let i = 0; i < mesh.nFluid; i++) S.ground(fl + i, fluidCap[i] / dt, Told[fl + i]);
  }
  return S;
}
