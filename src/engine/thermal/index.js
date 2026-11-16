// The heat sink solver: a design in (lib/thermal/design), its steady field, transient run and summary out.
//
// Steady: the flow's operating point (the sink's pressure drop against the fan, pump or set flow, with the bypass of
// an open duct), then h along the flow from the fin type's correlation on the coolant's local properties, then the
// conjugate network solved in one sparse system. Properties and h follow the coolant's temperature: a few Picard
// passes until no node moves by more than 0.005 °C.
// Transient: BDF2 (second order) from the whole sink at the inlet temperature, the flow and h frozen at their steady
// values (they barely move with temperature), so the matrix is factored once and each step is a few iterations.
import { MATERIALS, FIN_TYPES, finOfType, loadFraction, runLength, totalPower, designErrors } from '../../lib/thermal/design.js';
import { sinkMass, wettedArea } from '../../lib/thermal/geometry.js';
import { buildMesh } from './mesh.js';
import { assemble, network } from './assemble.js';
import { prepare } from './sparse.js';
import { props } from './properties.js';
import { bypassH, channelGeometry, expected, faceH, flags, flowSolve, pinNuDefault, tipLeak } from './correlations.js';
import { closedForm } from './tier0.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Where the air can leak over the fin tips along the sink: plate fins under a tip clearance (tipLeak).
const leaks = (d, geo) => geo.open && geo.type === 'plate' && d.coolant.tip > 0.5;

// The coolant's capacity rate per cell (W/K) at its current temperatures; leaking over the tips (opts.leak), the
// channels' flow at each cell (flow.along), what leaves between cells going over the tips with its heat.
function capacityRates(mesh, flow, fluid, Tf) {
  const { nx } = mesh, fl = mesh.lanes, a = flow.along;
  return fl.map((ln, l) => Array.from({ length: nx }, (_, i) => flow.laneM[l] * (a ? a[i] : 1) * props(fluid, Tf[ln.off + i]).cp));
}

// The exchange between neighboring coolant streams of a pin or strip bank (docs/thermal-solver.md §4.2.2): an extra
// flow χ·ṁ swapped per row between half-pitch columns, χ = 0.5 where each stream splits around the next post
// (staggered pins, offset strips) and 0.1 in line; carried by the mesh's finer streams as a chain, so each link
// carries χ times the streams per half pitch. [[lane, lane, ix, W/K]].
function mixing(mesh, geo, flow, fluid, Tf) {
  if (geo.type === 'plate') return [];
  const pin = geo.type.startsWith('pin'), chi = geo.type === 'pin-inline' ? 0.1 : 0.5;
  const halfPitch = pin ? geo.ST / 2 : (geo.s + geo.t) / 2, row = pin ? geo.SL : geo.ls;
  const per = Math.max(1, Math.round(halfPitch / ((mesh.W * 1e-3) / mesh.lanes.length)));
  const out = [];
  for (let l = 0; l + 1 < mesh.lanes.length; l++) for (let i = 0; i < mesh.nx; i++) {
    const m = Math.min(flow.laneM[l], flow.laneM[l + 1]), cp = props(fluid, Tf[mesh.lanes[l].off + i]).cp;
    out.push([l, l + 1, i, chi * per * m * cp * (((mesh.xb[i + 1] - mesh.xb[i]) * 1e-3) / row)]);
  }
  return out;
}

// One steady solve. opts.wall ('auto' | 'T' | 'H') and opts.pin ('zukauskas' | 'leveque' | 'khan') pick the correlation for the
// uncertainty bands; opts.from: a solution to start from (its flow kept, one pass); opts.noOutside: an open sink's
// outside sheds nothing to the bypass (as before it was counted; comparison only); opts.leak: under a tip clearance,
// the channels' flow falling along the sink as the air leaks over the tips (tipLeak: what duct CFD has, but the
// measured open sinks want it left out, docs/bypass.md; the optimistic end of the spread); opts.share: an open sink's
// fins' share of the flow, given (the CFD check's) rather than balanced. Returns { mesh, net, geo,
// flow (with along, the channels' flow at each cell over the split's, where leaking), h, C, out (the outside's
// [node, W/K]), T (all nodes), P, power, stats }.
export function solveSteady(d, opts = {}) {
  const t0 = now(), mesh = opts.from?.mesh || buildMesh(d), mat = MATERIALS[d.material], fluid = d.coolant.fluid, Tin = d.coolant.Tin;
  const liquid = fluid !== 'air', geo = opts.from?.geo || channelGeometry(d, mesh);
  const outside = geo.open && !opts.noOutside, pin = d.fin.type.startsWith('pin');
  const leaky = !!opts.leak && leaks(d, geo);
  const net = opts.from?.net || network(mesh, mat, { tips: geo.open, side: outside && !pin && d.coolant.side > 0.5, tipOut: outside && d.coolant.tip > 0.5, pitch: [d.base.L / (d.fin.nx || 1), d.base.W / (d.fin.ny || 1)] });
  const fl = net.nB + net.nF, power = mesh.sources.map((s) => s.P), P = totalPower(d);
  // T: the last linear solve's answer (what is reported, so energy closes exactly); Tp: the temperatures the
  // properties and h follow, under-relaxed for liquids (§4.7)
  let T = Float64Array.from(opts.from?.T || new Float64Array(net.n).fill(Tin)), Tp = Float64Array.from(T);
  let flow = opts.from?.flow || null, h = null, beta = null, phi = 1, mxL = 0, mH = 0, C = null, out = [], iters = 0, passes;
  const along = (f, mr) => (leaky ? { ...f, along: tipLeak(geo, f.pr, f.Qtotal, Array.from({ length: mesh.nx }, (_, i) => (mesh.xb[i] + mesh.xb[i + 1]) / 2), mr) } : { ...f, along: null });
  if (flow && !!flow.along !== leaky) flow = along(flow, 1);
  let Tmean = Tin, muRatio = 1;
  for (passes = 0; passes < (opts.maxPasses || 8); passes++) {
    const Tf = Tp.subarray(fl);
    // opts.constProps (°C): every coolant property at that one temperature and no wall-property corrections, as a
    // constant-property CFD run has them (validation only: real coolants' properties do vary)
    const cp0 = opts.constProps, pAt = cp0 != null ? () => props(fluid, cp0) : (x) => props(fluid, x);
    if (!opts.from) flow = along(flowSolve(d, geo, pAt(Tmean), cp0 != null ? 1 : muRatio, opts.share), cp0 != null ? 1 : muRatio);
    ({ h, beta, phi, mxL, mH } = faceH(d, mesh, geo, net, flow, pAt, Tf, Tp, opts));
    C = capacityRates(mesh, flow, fluid, Tf);
    // the outside in the bypass: its air at the inlet temperature (the bypass carries most of the flow)
    if (net.out.length) { const hb = bypassH(net, flow, pAt(Tin)); out = net.out.map((o, q) => [o.node, o.A / (1 / hb[q] + o.rw)]); }
    const A = assemble(net, mesh, { C, h, power, Tin, out, mix: mixing(mesh, geo, flow, fluid, Tf) }), M = A.compile();
    const x = Float64Array.from(T), r = prepare(M).solve(A.rhs, x, 1e-11, 3000);
    iters += r.iters;
    let change = 0; for (let i = 0; i < net.n; i++) change = Math.max(change, Math.abs(x[i] - Tp[i]));
    T = x;
    const w = liquid && passes > 0 ? 0.7 : 1;
    for (let i = 0; i < net.n; i++) Tp[i] += w * (x[i] - Tp[i]);
    Tmean = (Tin + mixedOutlet(mesh, flow, T.subarray(fl))) / 2;
    if (liquid) { let wa = 0, ws = 0; net.conv.forEach((c) => { wa += c.A * T[c.node]; ws += c.A; }); muRatio = props(fluid, wa / ws).mu / props(fluid, Tmean).mu; }
    if (opts.from || (change < 0.005 && passes > 0)) { passes++; break; }
  }
  return { mesh, net, geo, flow, h, beta, phi, mxL, mH, C, out, T, P, power, stats: { ms: now() - t0, iters, passes, unknowns: net.n } };
}

// The coolant leaving, mixed across the width (W/K-weighted).
export function mixedOutlet(mesh, flow, Tf) {
  let s = 0, m = 0;
  mesh.lanes.forEach((ln, l) => { s += flow.laneM[l] * Tf[ln.off + mesh.nx - 1]; m += flow.laneM[l]; });
  return s / (m || 1);
}

// Splits all-node temperatures into the views' field: base, fin, fluid (Float32) and each source's surface peak.
function toField(st, T) {
  const { mesh, net } = st, k = MATERIALS[st.design.material].k, fl = net.nB + net.nF;
  const peak = mesh.sources.map((s, n) => {
    const area = (s.x1 - s.x0) * (s.y1 - s.y0) * 1e-6, q = s.P * st.frac / area;
    // the underside's surface: the node plus half the bottom cell's conduction, plus the interface's rise
    const rise = q * (net.dzb0 / 2) / k + q * st.design.tim * 1e-4;
    let hi = -Infinity; for (const [node] of net.srcCells[n]) hi = Math.max(hi, T[node]);
    return hi + rise;
  });
  return { base: Float32Array.from(T.subarray(0, net.nB)), fin: Float32Array.from(T.subarray(net.nB, fl)), fluid: Float32Array.from(T.subarray(fl)), peak };
}

// Scalars for the time series: the hottest source, the base's underside mean, the hottest fin tip, the coolant out.
function probe(st, T, field) {
  const { mesh, net } = st, nxy = mesh.nx * mesh.ny;
  let s = 0, a = 0;
  for (let j = 0; j < mesh.ny; j++) for (let i = 0; i < mesh.nx; i++) { const w = (mesh.xb[i + 1] - mesh.xb[i]) * (mesh.yb[j + 1] - mesh.yb[j]); s += T[j * mesh.nx + i] * w; a += w; }
  let tip = -Infinity;
  const pins = mesh.type.startsWith('pin');
  for (const f of mesh.fins) {
    const cols = pins ? 1 : f.ix1 - f.ix0;
    for (let c = 0; c < cols; c++) tip = Math.max(tip, T[net.nB + f.off + c * mesh.nzf + mesh.nzf - 1]);
  }
  void nxy;
  return { peak: Math.max(...field.peak), baseMean: s / a, finTip: tip, fluidOut: mixedOutlet(mesh, st.flow, T.subarray(net.nB + net.nF)) };
}

// The transient run: BDF2 on a fixed step, its matrix factored once. Records every step's probes and about 120 frames for playback.
function transient(st, d) {
  const L = d.load;
  if (L.kind === 'steady') return { series: { t: [], peak: [], baseMean: [], finTip: [], fluidOut: [], power: [] }, frames: [], steps: 0, ms: 0 };
  const t0 = now(), { mesh, net } = st, fl = net.nB + net.nF, Tin = d.coolant.Tin, fluid = d.coolant.fluid;
  const tEnd = L.auto ? runLength(L, st.tauE) : L.tEnd;
  // the step: ~400 over the run, and at least 10 per on or off phase
  let dt = tEnd / 400;
  if (L.kind === 'pulse') dt = Math.min(dt, L.tOn / 10);
  if (L.kind === 'cycle') dt = Math.min(dt, (L.period * Math.min(L.duty, 1 - L.duty)) / 10);
  const steps = Math.min(4000, Math.ceil(tEnd / dt)); dt = tEnd / steps;
  const fluidCap = new Float64Array(mesh.nFluid);
  mesh.lanes.forEach((ln) => { for (let i = 0; i < mesh.nx; i++) { const q = ln.off + i, p = props(fluid, st.T[fl + q]); fluidCap[q] = p.rho * p.cp * net.fluidVol[q]; } });
  // BDF2 (second order, L-stable): (3T¹ − 4T⁰ + T⁻¹)/(2dt) = f(T¹), started by one backward Euler step. Its matrix is
  // the steady one plus 1.5·C/dt on the diagonal, the same as backward Euler's with a step of 2dt/3. Both are built
  // with no sources and a zero history, so their rhs is the inlet's part; sources and history are added per step.
  const zero = new Float64Array(net.n), none = mesh.sources.map(() => 0);
  const mix = mixing(mesh, st.geo, st.flow, fluid, st.T.subarray(fl));
  const A1 = assemble(net, mesh, { C: st.C, h: st.h, out: st.out, power: none, Tin, dt, Told: zero, fluidCap, mix });
  const A2 = assemble(net, mesh, { C: st.C, h: st.h, out: st.out, power: none, Tin, dt: (2 * dt) / 3, Told: zero, fluidCap, mix });
  const M1 = prepare(A1.compile()), M2 = prepare(A2.compile()), rhs0 = A1.rhs;
  const capdt = new Float64Array(net.n);
  for (let i = 0; i < fl; i++) capdt[i] = net.cap[i] / dt;
  for (let i = 0; i < mesh.nFluid; i++) capdt[fl + i] = fluidCap[i] / dt;
  const srcVec = new Float64Array(net.n);
  net.srcCells.forEach((cells, s) => { for (const [node, w] of cells) srcVec[node] += st.power[s] * w; });
  let T = new Float64Array(net.n).fill(Tin);
  const series = { t: [], peak: [], baseMean: [], finTip: [], fluidOut: [], power: [] }, frames = [];
  const record = (t, frac) => {
    const field = toField({ ...st, frac, design: d }, T), p = probe(st, T, field);
    series.t.push(t); series.peak.push(p.peak); series.baseMean.push(p.baseMean); series.finTip.push(p.finTip); series.fluidOut.push(p.fluidOut); series.power.push(st.P * frac);
    return field;
  };
  // the power over a step: its mean, so a switch inside a step puts in the right energy
  const meanFrac = (a, b) => { let q = 0; for (let k = 0; k < 8; k++) q += loadFraction(L, a + ((k + 0.5) / 8) * (b - a)); return q / 8; };
  const every = Math.max(1, Math.round(steps / 120));
  frames.push({ t: 0, field: record(0, loadFraction(L, 0)) });
  const b = new Float64Array(net.n);
  let iters = 0, prev = T;
  // the tolerance: 1e-7 of the right-hand side keeps the run within 0.001 °C of a tight solve, at half the work
  const tol = 1e-7;
  for (let s = 1; s <= steps; s++) {
    const t = s * dt, frac = meanFrac(t - dt, t), bdf = s > 1;
    for (let i = 0; i < net.n; i++) b[i] = rhs0[i] + capdt[i] * (bdf ? 2 * T[i] - 0.5 * prev[i] : T[i]) + frac * srcVec[i];
    // start from the trend of the last two steps
    const x = new Float64Array(net.n);
    if (bdf) for (let i = 0; i < net.n; i++) x[i] = 2 * T[i] - prev[i]; else x.set(T);
    iters += (bdf ? M2 : M1).solve(b, x, tol, 500).iters;
    prev = T; T = x;
    const field = record(t, loadFraction(L, t - 1e-9));
    if (s % every === 0 || s === steps) frames.push({ t, field });
  }
  return { series, frames, steps, ms: now() - t0, iters };
}

// The energy time constant: the heat the sink and its coolant hold at steady state over the power in, τ = E / P. For
// a lumped body it is exactly RC; for any linear sink it is the area between its normalized step response and 1, so
// six of them cover a step's warm-up to well under 1%.
function energyTau(st, d) {
  const { mesh, net, T, P } = st, fl = net.nB + net.nF, Tin = d.coolant.Tin;
  let E = 0;
  for (let i = 0; i < fl; i++) E += net.cap[i] * (T[i] - Tin);
  mesh.lanes.forEach((ln) => { for (let i = 0; i < mesh.nx; i++) { const q = ln.off + i, p = props(d.coolant.fluid, T[fl + q]); E += p.rho * p.cp * net.fluidVol[q] * (T[fl + q] - Tin); } });
  return E / P;
}

// Summary numbers of a steady solution.
function summarize(st, d, field) {
  const { mesh, net, flow, h, T, P } = st, Tin = d.coolant.Tin, fl = net.nB + net.nF, nzf = mesh.nzf, pins = mesh.type.startsWith('pin');
  const Tf = T.subarray(fl), Tout = mixedOutlet(mesh, flow, Tf), Tpeak = Math.max(...field.peak);
  let baseMax = -Infinity; for (let i = 0; i < mesh.nx * mesh.ny; i++) baseMax = Math.max(baseMax, T[i]);
  // energy: what the coolant carries out (Σ C·ΔT over its cells) against the power in
  let carried = 0;
  mesh.lanes.forEach((ln, l) => { for (let i = 0; i < mesh.nx; i++) carried += st.C[l][i] * (Tf[ln.off + i] - (i ? Tf[ln.off + i - 1] : Tin)); });
  // and what an open sink's outside gives the bypass
  let toBypass = 0; for (const [node, G] of st.out || []) toBypass += G * (T[node] - Tin);
  carried += toBypass;
  // fin efficiency: the heat the fins give against what they would at their root's temperature everywhere
  let qFin = 0, qIdeal = 0, hA = 0, A = 0;
  net.conv.forEach((c, q) => {
    const Tl = Tf[mesh.lanes[c.lane].off + c.ix], G = c.A / (1 / h[q] + (c.rw || 0));
    hA += G; A += c.A;
    if (c.kind === 'base') return;
    const node = c.node - net.nB, fin = mesh.fins.find((f) => node >= f.off && node < f.off + (pins ? nzf : (f.ix1 - f.ix0) * nzf));
    const rootNode = net.nB + fin.off + (pins ? 0 : Math.floor((node - fin.off) / nzf) * nzf);
    qFin += G * (T[c.node] - Tl); qIdeal += G * (T[rootNode] - Tl);
  });
  const etaFin = qIdeal > 0 ? qFin / qIdeal : 1;
  const finArea = net.conv.filter((c) => c.kind !== 'base').reduce((s, c) => s + c.A, 0);
  const etaO = 1 - (finArea / A) * (1 - etaFin);
  // spreading: the hottest source's surface (less its interface) over the base underside's mean
  let under = 0, area = 0;
  for (let j = 0; j < mesh.ny; j++) for (let i = 0; i < mesh.nx; i++) { const w = (mesh.xb[i + 1] - mesh.xb[i]) * (mesh.yb[j + 1] - mesh.yb[j]); under += T[j * mesh.nx + i] * w; area += w; }
  const hot = field.peak.indexOf(Tpeak), src = mesh.sources[hot], tim = d.tim * 1e-4 * src.P / ((src.x1 - src.x0) * (src.y1 - src.y0) * 1e-6);
  return {
    Tin, Tout, Tpeak, P, dTfluid: Tout - Tin,
    Rth: (Tpeak - Tin) / P, Rsink: (baseMax - Tin) / P,
    dp: flow.dp, dpParts: flow.parts, dpCoreLabel: flow.coreLabel, bypass: flow.bypass,
    Qfins: flow.Qfins, Qtotal: flow.Qtotal, Uch: flow.U, Re: flow.Re, regime: flow.regime, corr: flow.corr,
    mdot: flow.mdot, h: hA / A, area: A, etaFin, etaO, pumping: flow.pumping,
    heatOut: carried, balance: carried / P - 1,
    spread: Tpeak - tim - under / area, tim,
  };
}

// The whole solve. onSteady(result) gets the steady result (no run yet: frames and series empty, pending: true)
// before the transient starts, so the page can show it at once.
export function solveHeatSink(d, onSteady) {
  const errs = designErrors(d);
  if (errs.length) throw new Error(errs.join(' '));
  const st = solveSteady(d);
  st.tauE = energyTau(st, d);
  const steady = toField({ ...st, frac: 1, design: d }, st.T), summary = { ...summarize(st, d, steady), tauE: st.tauE }, { mesh } = st;
  // the honest spread of the answer: the same sink and flow under the other wall condition, or the other pin-bank
  // correlation (§4.4.1, §4.4.3)
  const alt = (o) => { const a = solveSteady(d, { ...o, from: st }); return summarize(a, d, toField({ ...a, frac: 1, design: d }, a.T)).Rth; };
  // plate channels: the wall condition over the range conjugate CFD supported (docs/calibration.md); under a tip
  // clearance, with and without the leakage over the tips (the CFD's flow and heat against the measurements', docs/bypass.md)
  if (st.geo.type === 'plate' && st.flow.gt < 1) {
    const ends = [-0.15, 0.15].flatMap((b) => (leaks(d, st.geo) ? [false, true] : [false]).map((leak) => alt({ betaShift: b, leak })));
    summary.band = { what: leaks(d, st.geo) ? 'wall condition (blend ± 0.15), leakage over the tips' : 'wall condition (blend ± 0.15)', lo: Math.min(...ends), hi: Math.max(...ends) };
  } else if (st.geo.type === 'plate' && leaks(d, st.geo)) summary.band = { what: 'leakage over the tips', lo: alt({ leak: true }), hi: summary.Rth };
  // pins: in-line by Martin & Gnielinski, staggered by Žukauskas (pinNuDefault), the other the spread's other end;
  // Khan et al.'s, above the 2D cell at every settled point, only on request (docs/pins.md)
  if (st.geo.type.startsWith('pin')) summary.band = { what: 'Žukauskas to Martin & Gnielinski', lo: alt({ pin: pinNuDefault(st.geo.type) === 'leveque' ? 'zukauskas' : 'leveque' }), hi: summary.Rth };
  if (summary.band && summary.band.lo > summary.band.hi) [summary.band.lo, summary.band.hi] = [summary.band.hi, summary.band.lo];
  summary.flags = flags(d, st.geo, st.flow, st);
  summary.expected = expected(st.geo, st.flow, st);
  summary.beta = st.beta ? st.beta.reduce((a, b) => a + b, 0) / st.beta.length : null;
  if (st.geo.type === 'plate') Object.assign(summary, { phi: st.phi, mxL: st.mxL, mH: st.mH });
  summary.tier0 = closedForm(d);
  const result = {
    mesh: { type: mesh.type, L: mesh.L, W: mesh.W, tb: mesh.tb, H: mesh.H, xb: mesh.xb, yb: mesh.yb, zb: mesh.zb, zf: mesh.zf, sources: mesh.sources,
      fins: mesh.fins.map((f) => ({ ...f, ixs: undefined })),
      lanes: mesh.lanes.map((l, n) => ({ y0: l.y0, y1: l.y1, off: l.off, share: st.flow.laneM[n] })) },
    steady, frames: [], series: { t: [], peak: [], baseMean: [], finTip: [], fluidOut: [], power: [] }, summary,
    hydraulics: st.flow.curves,
    stats: { unknowns: st.stats.unknowns, msSteady: st.stats.ms, msTransient: 0, steps: 0, iters: st.stats.iters, itersTransient: 0, passes: st.stats.passes },
    mass: sinkMass(d), area: wettedArea(d),
  };
  if (d.load.kind !== 'steady') onSteady?.({ ...result, pending: true });
  const run = transient(st, d);
  if (d.load.kind === 'step' && run.series.t.length) {
    const target = Tin63(d.coolant.Tin, summary.Tpeak), S = run.series;
    const k = S.peak.findIndex((v) => v >= target);
    summary.tau = k > 0 ? S.t[k - 1] + ((target - S.peak[k - 1]) / (S.peak[k] - S.peak[k - 1])) * (S.t[k] - S.t[k - 1]) : null;
  }
  return { ...result, frames: run.frames, series: run.series, stats: { ...result.stats, msTransient: run.ms, steps: run.steps, itersTransient: run.iters || 0 } };
}
const Tin63 = (Tin, Tss) => Tin + 0.632 * (Tss - Tin);

// A design solved steady for a quick look (the fin types side by side, the settings moved either way: lib/thermal/
// sensitivity): its headline numbers, without the spread, the closed form or a run. opts as solveSteady's.
export function quickSolve(d, opts) {
  const st = solveSteady(d, opts), s = summarize(st, d, toField({ ...st, frac: 1, design: d }, st.T));
  return { Tpeak: s.Tpeak, Rth: s.Rth, dp: s.dp, Qfins: s.Qfins, mass: sinkMass(d), regime: s.regime };
}

// This design as it is (current: true), then every fin type at its own default sizes on its base, coolant and load:
// steady, coarse, so the types compare with the design like for like.
export function compareFinTypes(d) {
  const one = (fin, extra) => {
    const dd = { ...d, fin, solver: { res: 'coarse' } }, type = fin.type;
    const e = designErrors(dd);
    if (e.length) return { type, ...extra, ok: false, error: e[0] };
    try {
      const { regime, ...s } = quickSolve(dd, { maxPasses: 4 });
      return { type, ...extra, ok: true, fin, ...s };
    } catch (err) {
      return { type, ...extra, ok: false, error: err.message };
    }
  };
  return [one(d.fin, { current: true }), ...FIN_TYPES.map(({ value: type }) => one(finOfType(type, d.fin)))];
}
