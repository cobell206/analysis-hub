// Verification of the heat sink solver (engine/thermal) against cases with known answers: the linear solver, energy
// conservation, grid convergence, a fin against the analytic fin, a near-isothermal sink against lumped capacitance,
// and the channel friction against fully developed laminar flow. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { System, prepare, matvec } from '../src/engine/thermal/sparse.js';
import { wallMix } from '../src/engine/thermal/assemble.js';
import { solveHeatSink, solveSteady } from '../src/engine/thermal/index.js';
import { channelGeometry, sinkLoss, nuMeanLaminar, fAppRe, fReFd, pinF, stripJF, nuZukauskas, rowFactor } from '../src/engine/thermal/correlations.js';
import { buildMesh } from '../src/engine/thermal/mesh.js';
import { props } from '../src/engine/thermal/properties.js';
import { DEFAULT_DESIGN, FIN_DEFAULTS, MATERIALS } from '../src/lib/thermal/design.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const design = (patch = {}) => { const d = clone(DEFAULT_DESIGN); d.load.kind = 'steady'; return Object.assign(d, patch); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

test('BiCGSTAB with ILU(0) solves a non-symmetric network to its tolerance', () => {
  // an upwind advection–diffusion chain: conductances between nodes, a stream through them from an inlet at 20,
  // a heat input near the start and a ground at the end
  const n = 400, S = new System(n);
  for (let i = 0; i < n; i++) { if (i + 1 < n) S.link(i, i + 1, 1 + (i % 7)); if (i > 0) S.pull(i, i - 1, 0.5); else S.ground(0, 0.5, 20); }
  S.ground(n - 1, 3, 20); S.source(3, 10);
  const A = S.compile(), x = new Float64Array(n), r = prepare(A).solve(S.rhs, x, 1e-12, 2000);
  const Ax = new Float64Array(n); matvec(A, x, Ax);
  let err = 0; for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(Ax[i] - S.rhs[i]));
  assert.ok(r.res < 1e-11 && err < 1e-8, `residual ${r.res}, max error ${err}`);
});

test('the coolant cell is exact for walls at one temperature', () => {
  // T_out = T_w + (T_in − T_w)·e^−NTU; the scheme's mean a·T_in + (1 − a)·T_out must make C·ΔT = G·(T_w − mean)
  for (const N of [0.01, 0.3, 1, 3, 10]) {
    const Tin = 20, Tw = 80, C = 1, G = N * C, Tout = Tw + (Tin - Tw) * Math.exp(-N), a = wallMix(N);
    near(C * (Tout - Tin), G * (Tw - (a * Tin + (1 - a) * Tout)), 1e-9, `NTU ${N}`);
  }
});

test('energy is conserved for every fin type, air and water', () => {
  for (const type of Object.keys(FIN_DEFAULTS)) for (const fluid of ['air', 'water']) {
    const d = design({ fin: { type, ...FIN_DEFAULTS[type] }, solver: { res: 'coarse' } });
    d.coolant.fluid = fluid; if (fluid === 'water') Object.assign(d.coolant, { spec: 'flow', Q: 2 });
    const s = solveHeatSink(d).summary;
    assert.ok(Math.abs(s.balance) < 1e-6, `${type} in ${fluid}: balance ${s.balance}`);
    assert.ok(s.Tpeak > d.coolant.Tin && s.Tout > d.coolant.Tin, `${type} in ${fluid}: heats up`);
  }
});

test('the plate sink converges with the grid: normal within 1% of fine', () => {
  const rise = (res) => { const s = solveHeatSink(design({ solver: { res } })).summary; return s.Tpeak - s.Tin; };
  const n = rise('normal'), f = rise('fine');
  near(n, f, 0.01 * f, 'source rise, normal vs fine');
});

test('a plate fin matches the analytic fin efficiency tanh(mLc)/(mLc)', () => {
  // a thick copper base (nearly isothermal roots), plate fins in a fast ducted air flow
  const d = design({ material: 'cu110', base: { L: 100, W: 100, t: 15 }, fin: { type: 'plate', H: 40, t: 1, N: 12 }, solver: { res: 'fine' } });
  d.coolant.U = 6;
  const s = solveHeatSink(d).summary, k = MATERIALS.cu110.k, t = 1e-3, Lc = 40e-3 + t / 2;
  const m = Math.sqrt((2 * s.h) / (k * t)), eta = Math.tanh(m * Lc) / (m * Lc);
  near(s.etaFin, eta, 0.02, 'fin efficiency');
});

test('a near-isothermal sink warms like a lumped capacitance', () => {
  // conductivity raised 1000×, so the solid is one temperature and the step response is 1 − e^(−t/τ), τ = ρcV·R
  MATERIALS.test = { label: 'test', k: 2e5, rho: 2700, cp: 900 };
  try {
    const d = design({ material: 'test', tim: 0, solver: { res: 'coarse' } });
    d.coolant.U = 8; // a fast flow: the coolant's own rise and capacity stay small
    Object.assign(d.load, { kind: 'step', auto: false, tEnd: 2000 });
    const r = solveHeatSink(d), s = r.summary;
    const st = solveSteady({ ...d, load: { kind: 'steady' } });
    let cap = 0; for (let i = 0; i < st.net.nB + st.net.nF; i++) cap += st.net.cap[i];
    const tau = cap * (s.Tpeak - s.Tin) / s.P;
    near(s.tau, tau, 0.03 * tau, 'time to 63%');
    near(s.tauE, tau, 0.03 * tau, 'energy time constant E / P');
    near(r.series.peak.at(-1), s.Tpeak, 0.002 * (s.Tpeak - s.Tin), 'the run ends at the steady temperature');
  } finally { delete MATERIALS.test; }
});

test('a long plate channel has the fully developed laminar friction, f·Re = 24·(1 − 1.355ε + …)', () => {
  // a 1 m long channel at low speed: the entry is a small share of the length
  const d = design({ base: { L: 1000, W: 100, t: 5 }, fin: { type: 'plate', H: 40, t: 1, N: 25 } });
  const g = channelGeometry(d, buildMesh({ ...d, solver: { res: 'coarse' } })), pr = props('air', 25);
  const U = 0.5, r = sinkLoss(g, pr, U), Re = (pr.rho * U * g.Dh) / pr.mu;
  near(r.core, 4 * (fReFd(g.eps) / Re) * (g.L / g.Dh), 0.06 * r.core, 'core loss coefficient');
});

// docs/thermal-solver.md §5.1 A5: the boundary-layer marching benchmark for parallel plates (ε = 0), mean Nu against
// x* for an isothermal (T) and a uniform-flux (H) wall at Pr 0.7 and 7
const A5 = [
  [0.0005, 34.72, 27.31, 46.46, 35.44], [0.001, 25.49, 20.65, 33.94, 26.57], [0.002, 19.0, 15.96, 25.07, 20.27],
  [0.005, 13.35, 11.89, 17.24, 14.72], [0.01, 10.7, 9.94, 13.43, 12.0], [0.02, 9.14, 8.77, 10.99, 10.24],
  [0.05, 8.17, 8.02, 9.35, 9.04], [0.1, 7.83, 7.75, 8.79, 8.64], [0.2, 7.63, 7.6, 8.51, 8.44],
];
test('A5: the laminar channel composite is within 2% of the boundary-layer benchmark', () => {
  for (const [xs, t07, t7, h07, h7] of A5) {
    near(nuMeanLaminar(xs, 0.7, 0, 'T'), t07, 0.02 * t07, `T, Pr 0.7, x* ${xs}`);
    near(nuMeanLaminar(xs, 7, 0, 'T'), t7, 0.02 * t7, `T, Pr 7, x* ${xs}`);
    near(nuMeanLaminar(xs, 0.7, 0, 'H'), h07, 0.02 * h07, `H, Pr 0.7, x* ${xs}`);
    near(nuMeanLaminar(xs, 7, 0, 'H'), h7, 0.02 * h7, `H, Pr 7, x* ${xs}`);
  }
  // the apparent friction against the same benchmark: within 6% (the formula runs 0 to +5.5% high)
  for (const [xp, ref] of [[0.001, 110.5], [0.005, 53.0], [0.01, 40.2], [0.02, 32.4], [0.05, 27.3], [0.2, 24.84]]) {
    const v = fAppRe(xp, 0);
    assert.ok(v >= ref * 0.995 && v <= ref * 1.06, `f_app·Re at x+ ${xp}: ${v} vs ${ref}`);
  }
});

test('A6: the fully developed limits', () => {
  near(nuMeanLaminar(1e3, 0.7, 0, 'T'), 7.541, 0.005 * 7.541, 'Nu, T, ε = 0');
  near(nuMeanLaminar(1e3, 0.7, 0, 'H'), 8.235, 0.005 * 8.235, 'Nu, H, ε = 0');
  near(nuMeanLaminar(1e3, 0.7, 1, 'T'), 2.98, 0.005 * 2.98, 'Nu, T, ε = 1');
  near(nuMeanLaminar(1e3, 0.7, 1, 'H'), 3.61, 0.005 * 3.61, 'Nu, H, ε = 1');
  near(fReFd(0), 24, 1e-9, 'f·Re, ε = 0'); near(fReFd(1), 14.23, 0.005 * 14.23, 'f·Re, ε = 1');
});

test('A9: coolant properties match the CoolProp spot values to 4 significant figures', () => {
  const spots = [
    ['air', 25, 1.1843, 1006.3, 0.02625, 1.8448e-5], ['water', 25, 997.05, 4181.3, 0.60652, 8.9e-4], ['water', 60, 983.2, 4185.0, 0.651, 4.66e-4],
    ['eg50', 20, 1073.35, 3280.6, 0.38032, 3.884e-3], ['eg50', 60, 1052.04, 3435.1, 0.40417, 1.435e-3], ['pg50', 20, 1042.87, 3531.9, 0.36209, 6.6e-3],
    ['silicone', 20, 855.24, 1771.5, 0.11039, 1.367e-3],
  ];
  for (const [f, T, rho, cp, k, mu] of spots) {
    const p = props(f, T);
    near(p.rho, rho, 5e-4 * rho, `${f} ρ at ${T}`); near(p.cp, cp, 5e-4 * cp, `${f} cp at ${T}`);
    // water's viscosity fit is good to 0.8% (§4.5.1); the rest to 4 figures
    near(p.k, k, 1e-3 * k, `${f} k at ${T}`); near(p.mu, mu, (f === 'water' ? 1e-2 : 1e-3) * mu, `${f} μ at ${T}`);
  }
});

test('A10: the correlations\' published check values', () => {
  // Gaddis & Gnielinski's pin-bank ξ, a = b = 2, ten rows or more, worked by hand from Martin & Gnielinski's Appendix
  // 9.1: in line at Re 10⁴, 0.00319 laminar + 0.5559/10⁴^0.1 × (1 − e^−5.5); staggered at Re 10³, 0.0319 +
  // 3.5317/10³^0.25 × (1 − e^−1.2). (Khan et al.'s fit gave 0.24 and 0.598; Žukauskas & Ulinskas 0.542 staggered.)
  near(pinF({ type: 'pin-inline', ST: 2, SL: 2, D: 1, NL: 10 }, 1e4), 0.2236, 0.0005, 'in line, Re 10⁴');
  near(pinF({ type: 'pin-staggered', ST: 2, SL: 2, D: 1, NL: 10 }, 1e3), 0.4708, 0.001, 'staggered, Re 10³');
  // and five rows: the entry and exit's 1/a²·(1/5 − 1/10) = 0.025 more, blended as the turbulent part
  near(pinF({ type: 'pin-staggered', ST: 2, SL: 2, D: 1, NL: 5 }, 1e3), 0.4708 + 0.025 * (1 - Math.exp(-1.2)), 0.001, 'staggered, 5 rows');
  // Manglik & Bergles at Re 1000, α 0.5, δ 0.03, γ 0.08
  const s = 1, g = { s, H: s / 0.5, t: 0.08 * s, ls: (0.08 * s) / 0.03 }, jf = stripJF(g, 1000);
  near(jf.j, 0.0132, 0.0132 * 0.01, 'strip j'); near(jf.f, 0.0462, 0.0462 * 0.01, 'strip f');
  // Žukauskas on Incropera's staggered bank: D 16.4, S_L 34.3, S_T 31.3 mm, 7 rows, Re 13 943, air 15 °C on tubes at 70 °C
  const bank = { type: 'pin-staggered', D: 16.4, SL: 34.3, ST: 31.3 }, rows = [0, 1, 2, 3, 4, 5, 6].reduce((a, r) => a + rowFactor(bank.type, r), 0) / 7;
  near(nuZukauskas(bank, 13943, props('air', 15).Pr, props('air', 70).Pr) * rows, 87.9, 0.879, 'mean Nu over 7 rows');
});

test('the closed-form check (Tier 0) is within 15% of the solver for a centred source on a ducted plate sink', () => {
  for (const U of [1.5, 3, 4]) {
    const d = design(); d.coolant.U = U;
    const s = solveHeatSink(d).summary;
    assert.ok(s.tier0 && s.tier0.valid, 'in the closed form\'s range');
    near(s.Rth, s.tier0.Rth, 0.15 * s.tier0.Rth, `R_th at ${U} m/s`);
  }
});

test('a fan meets the sink where its (quadratic) curve crosses the sink\'s pressure drop', () => {
  const d = design(); Object.assign(d.coolant, { spec: 'fan', fan: { dp: 80, Q: 30 } });
  const r = solveHeatSink(d), op = r.hydraulics.op, fan = 80 * (1 - (op.Q / (30 * 4.719474e-4)) ** 2);
  near(op.dp, fan, 0.01 * fan, 'operating point on the fan curve');
});

test('an open sink lets air bypass, more for denser fins', () => {
  const open = (N) => { const d = design({ fin: { type: 'plate', H: 35, t: 1.2, N } }); Object.assign(d.coolant, { duct: 'open', tip: 10, side: 10 }); return solveHeatSink(d).summary.bypass; };
  const sparse = open(12), dense = open(30);
  assert.ok(sparse > 0 && dense > sparse, `bypass ${sparse} (12 fins) vs ${dense} (30 fins)`);
});

test('an open sink\'s split can be given (the CFD check\'s): its own split gives the same answer, less air through the fins a hotter one', () => {
  const d = design(); Object.assign(d.coolant, { duct: 'open', tip: 5, side: 5 });
  const own = solveSteady(d), share = own.flow.Qfins / own.flow.Qtotal;
  const same = solveSteady(d, { share }), less = solveSteady(d, { share: share * 0.8 });
  near(same.flow.Qfins, own.flow.Qfins, 1e-9 * own.flow.Qfins, 'the balanced share given back');
  near(Math.max(...same.T), Math.max(...own.T), 1e-6, 'the same temperatures');
  near(less.flow.Qfins / less.flow.Qtotal, share * 0.8, 1e-9, 'the share given');
  assert.ok(Math.max(...less.T) > Math.max(...own.T) + 0.1, 'less air through the fins runs hotter');
});
