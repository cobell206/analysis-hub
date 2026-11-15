// Open (bypassed) plate-fin sinks against measurements: the solver's thermal resistance and pressure drop for every
// tabulated point of two wind tunnel studies, as compiled in Hossain's thesis (R. Hossain, "Optimization of Heat Sinks
// with Flow Bypass Using Entropy Generation Minimization", MASc, University of Waterloo, 2006, Appendix C and Tables
// 4.1 and 4.5; uwspace.uwaterloo.ca/items/8e68f5c8-e6e9-4dd4-9ccb-3170f5bda87e):
//
//   Hossain (2006): one aluminium sink, B 102 × L 101 mm, 28 fins 51 mm tall, 1.0 mm thick, 2.75 mm apart, base 8 mm,
//     heated over its whole base; four ducts from nearly shrouded to 1.75× the sink's width and height; duct velocity
//     1–3 m/s. Tb: the mean of six thermocouples on the base's upstream and downstream faces; Ta: the inlet air.
//   Butterbaugh & Kang (1995): one aluminium sink, 46 × 46 mm, 13 fins 53 mm tall, 1.27 mm thick, 2.4 mm apart, base
//     6 mm; eleven ducts varying the tip clearance (0–102 mm), the side clearance (0–152 mm in total) and both;
//     1–4 m/s. Setup and procedure "almost similar" to Hossain's (his words): taken as whole-base heating and the same
//     Tb.
//
// Duct velocity V_d is over the whole duct cross-section (B + side clearance) × (H + tip clearance), the duct's floor
// at the base's top. ΔP_hs: static pressure, floor taps 5 mm before and after the sink. Thermal resistance to 2
// decimals in the source (±0.005 K/W). Two transcription slips in the thesis are corrected: Table C.1 labels all four
// pressure rows with the first duct (108 × 54; the rest follow Table C.2's ducts), and Table 4.1 gives 17.10 Pa where
// Table C.4 gives 7.10 for the same point (7.10 kept: it fits the trend).
//
// `node validation/bypass.js`
import { solveSteady } from '../src/engine/thermal/index.js';
import { sinkLoss } from '../src/engine/thermal/correlations.js';
import { props } from '../src/engine/thermal/properties.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';

// [source, sink, [CB, CH] mm (duct width and height above the base), [[V_d m/s, Rth K/W, ΔP_hs Pa], …]]
// Both sinks have their outer fins flush with the base's edges: 28 × 1.0 + 27 × 2.75 = 102 mm, 13 × 1.27 + 12 × 2.46 =
// 46 mm (the gap quoted as 2.4). With the solver's even-pitch layout (half gaps at the edges) the channels come out 4–8%
// narrower, and the enclosed B&K sink's pressure drop 12–16% too high in CFD.
const H06 = { L: 101, W: 102, H: 51, t: 1.0, N: 28, tb: 8, P: 100, layout: 'edge' };
const BK95 = { L: 46, W: 46, H: 53, t: 1.27, N: 13, tb: 6, P: 50, layout: 'edge' };
export const DATA = [
  ['Hossain', H06, [108, 54], [[1, 0.27, 4.56], [1.5, 0.19, 7.92], [2, 0.17, 11.16], [2.5, 0.16, 15.13], [3, 0.14, 19.53]]],
  ['Hossain', H06, [127, 64], [[1, 0.32, 2.84], [1.5, 0.23, 5.10], [2, 0.20, 7.94], [2.5, 0.18, 10.87], [3, 0.17, 13.92]]],
  ['Hossain', H06, [152, 76], [[1, 0.44, 1.87], [1.5, 0.29, 3.62], [2, 0.24, 5.23], [2.5, 0.21, 7.85], [3, 0.18, 10.06]]],
  ['Hossain', H06, [178, 89], [[1, 0.51, 1.31], [1.5, 0.36, 2.76], [2, 0.26, 4.45], [2.5, 0.23, 6.23], [3, 0.19, 8.17]]],
  ['Butterbaugh & Kang', BK95, [46, 53], [[1, 0.70, 4.76], [2, 0.58, 12.20], [3, 0.52, 22.40], [4, 0.47, 35.70]]],
  ['Butterbaugh & Kang', BK95, [46, 66], [[1, 0.75, 3.17], [2, 0.61, 8.40], [3, 0.54, 16.00], [4, 0.50, 26.20]]],
  ['Butterbaugh & Kang', BK95, [46, 78], [[1, 0.79, 2.57], [2, 0.62, 6.93], [3, 0.55, 13.00], [4, 0.51, 20.40]]],
  ['Butterbaugh & Kang', BK95, [46, 91], [[1, 0.84, 2.06], [2, 0.65, 5.53], [3, 0.57, 10.80], [4, 0.52, 17.60]]],
  ['Butterbaugh & Kang', BK95, [46, 155], [[1, 1.16, 0.97], [2, 0.75, 2.97], [3, 0.64, 5.66], [4, 0.58, 9.64]]],
  ['Butterbaugh & Kang', BK95, [59, 53], [[1, 0.75, 3.43], [2, 0.61, 8.19], [3, 0.54, 16.20], [4, 0.49, 25.10]]],
  ['Butterbaugh & Kang', BK95, [71, 53], [[1, 0.83, 2.41], [2, 0.63, 6.24], [3, 0.55, 11.40], [4, 0.50, 19.80]]],
  ['Butterbaugh & Kang', BK95, [84, 53], [[1, 0.91, 1.76], [2, 0.66, 5.62], [3, 0.58, 10.50], [4, 0.52, 17.40]]],
  ['Butterbaugh & Kang', BK95, [148, 53], [[1, 1.12, 1.38], [2, 0.72, 3.74], [3, 0.61, 7.79], [4, 0.56, 12.60]]],
  ['Butterbaugh & Kang', BK95, [198, 53], [[1, 1.25, 1.16], [2, 0.74, 3.36], [3, 0.62, 6.66], [4, 0.56, 11.20]]],
  ['Butterbaugh & Kang', BK95, [97, 78], [[1, 1.03, 1.28], [2, 0.69, 3.47], [3, 0.61, 7.10], [4, 0.55, 10.80]]],
];

// Shrouded sinks by duct CFD (server/cfd/duct.js, base mesh; the fine mesh within 2%; laminar the same), Pa: the
// static drop from upstream to the fins' exit plane (cross-section means) and once mixed out (the sink's drag over the
// duct's area). Butterbaugh & Kang's sink above, and the page's default sink (100 × 100 mm, 20 fins 35 × 1.2 mm) at
// 3 m/s, 25 °C. docs/bypass.md.
export const CFD_SHROUDED = {
  bk: { exit: { 1: 4.46, 2: 12.61, 3: 24.19, 4: 38.94 }, mixed: { 2: 8.72 } },
  default3: { exit: 16.88, mixed: 10.92 },
};

const TIN = 22;
export function bypassDesign(sink, [CB, CH], Vd) {
  const side = Math.max(0, (CB - sink.W) / 2), tip = Math.max(0, CH - sink.H);
  const open = side > 0.5 || tip > 0.5;
  return applyChanges(completeDesign(), [
    { path: 'base.L', value: sink.L }, { path: 'base.W', value: sink.W }, { path: 'base.t', value: sink.tb },
    { path: 'fin.type', value: 'plate' }, { path: 'fin.H', value: sink.H }, { path: 'fin.t', value: sink.t }, { path: 'fin.N', value: sink.N }, { path: 'fin.layout', value: sink.layout || 'pitch' },
    { path: 'material', value: 'al6063' }, { path: 'tim', value: 0 },
    { path: 'sources.0.x', value: sink.L / 2 }, { path: 'sources.0.y', value: sink.W / 2 }, { path: 'sources.0.l', value: sink.L }, { path: 'sources.0.w', value: sink.W }, { path: 'sources.0.P', value: sink.P },
    { path: 'coolant.fluid', value: 'air' }, { path: 'coolant.Tin', value: TIN }, { path: 'coolant.spec', value: 'velocity' }, { path: 'coolant.U', value: Vd },
    { path: 'coolant.duct', value: open ? 'open' : 'ducted' }, { path: 'coolant.tip', value: tip }, { path: 'coolant.side', value: side },
  ]);
}

// the solver's answer, reduced as the experiment was: Tb the mean of the base's upstream and downstream end faces (at
// mid-width, through the thickness), and the mean over the whole base for comparison; ΔP_hs the static drop to the
// fins' exit plane, (1 + K_c + friction)·½ρU² − ½ρU∞² (dpExit). The duct CFD shows the taps 5 mm behind the sink read
// that, less 3–6%, not the drop once the jets have mixed (docs/bypass.md); behind an open sink the fins' exit is at the
// wake's pressure. dp is what a fan sees: the drop to the exit plane for a shrouded sink into open air (coolant.exit
// 'free', the default), the mixed-out drop for an open sink.
export function solveBypass(sink, duct, Vd, opts = {}) {
  const d = bypassDesign(sink, duct, Vd), st = solveSteady({ ...d, load: { ...d.load, kind: 'steady' }, solver: { res: 'normal' } }, opts), m = st.mesh;
  const nzb = m.nzb ?? (st.net.nB / (m.nx * m.ny)), base = (i, j, k) => st.T[(k * m.ny + j) * m.nx + i];
  const jm = Math.floor(m.ny / 2); let edge = 0, n = 0;
  for (let k = 0; k < nzb; k++) { edge += base(0, jm, k) + base(m.nx - 1, jm, k); n += 2; }
  let all = 0, cnt = 0; for (let i = 0; i < st.net.nB; i++) { all += st.T[i]; cnt++; }
  const P = sink.P, pr = props('air', TIN), g = st.geo, U = st.flow.Qfins / g.Ach, Uinf = st.flow.Qtotal / g.Ad;
  const dpStatic = (1 + sinkLoss(g, pr, U).B) * 0.5 * pr.rho * U * U - 0.5 * pr.rho * Uinf * Uinf;
  return { RthEdge: (edge / n - TIN) / P, RthMean: (all / cnt - TIN) / P, dp: st.flow.dp, dpExit: dpStatic, bypass: st.flow.bypass, Re: st.flow.Re, U };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pct = (a, b) => `${a / b - 1 >= 0 ? '+' : ''}${((a / b - 1) * 100).toFixed(1)}%`;
  const errs = { Hossain: { r: [], p: [] }, 'Butterbaugh & Kang': { r: [], p: [] } };
  console.log('| Source | duct CB × CH (mm) | V_d (m/s) | bypass | Re_ch | Rth meas. | solver (end faces) | solver (base mean) | ΔP meas. (Pa) | solver, to the fins’ exit |\n|---|---|---|---|---|---|---|---|---|---|');
  for (const [src, sink, duct, pts] of DATA) for (const [Vd, Rth, dp] of pts) {
    const r = solveBypass(sink, duct, Vd);
    errs[src].r.push(r.RthEdge / Rth - 1); errs[src].p.push(r.dpExit / dp - 1);
    console.log(`| ${src} | ${duct[0]} × ${duct[1]} | ${Vd} | ${(r.bypass * 100).toFixed(0)}% | ${r.Re.toFixed(0)} | ${Rth.toFixed(2)} | ${r.RthEdge.toFixed(3)} (${pct(r.RthEdge, Rth)}) | ${r.RthMean.toFixed(3)} | ${dp.toFixed(2)} | ${r.dpExit.toFixed(2)} (${pct(r.dpExit, dp)}) |`);
  }
  const st = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length, rms = Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length); return `mean ${(m * 100).toFixed(1)}%, rms ${(rms * 100).toFixed(1)}%, ${(Math.min(...v) * 100).toFixed(1)}…${(Math.max(...v) * 100).toFixed(1)}%`; };
  console.log('\n| Source | points | Rth | ΔP_hs |\n|---|---|---|---|');
  for (const [k, e] of Object.entries(errs)) console.log(`| ${k} | ${e.r.length} | ${st(e.r)} | ${st(e.p)} |`);
}
