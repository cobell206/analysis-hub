// The wall condition and the conjugate factor, fitted and checked against every conjugate CFD channel
// (docs/calibration.md): the original sixteen (air on aluminium, water on copper) and the liquid sweep (water, glycols
// and silicone on copper and aluminium, fins 0.5–2 mm). The solver runs with constant properties at the CFD's
// temperature, as the CFD has them.
//
// For each channel: the solver's base rise with the isothermal-wall (T) and uniform-flux (H) correlations, each also
// times the fully developed conjugate factor φ_FD (tools/ductConjugate.js); the axial parameter m_x·L; then
//   fit:   β = 1 − exp(−(m_x·L / λ)^n) and φ = φ_FD^a, by grid search on the fitting half (air and liquids weighted
//          equally), interpolating each channel's rise between its four runs
//   check: the solver as implemented (correlations.js BLEND_MODEL) on every channel, fitting and checking halves apart
// `node validation/conjugate-fit.js` (needs the CFD sweeps' JSON in cfd/runs/calibrate)
import fs from 'node:fs';
import { MATRIX, calibrationDesign } from './cfd-calibrate.js';
import { solveSteady } from '../src/engine/thermal/index.js';
import { props } from '../src/engine/thermal/properties.js';
import { MATERIALS } from '../src/lib/thermal/design.js';
import { conjugateFactor } from '../tools/ductConjugate.js';

const dir = new URL('../cfd/runs/calibrate/', import.meta.url);
const load = (f) => (fs.existsSync(new URL(f, dir)) ? JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')) : []);
const ISO = load('iso-ratio.json');
// the fitting half: air at r 0.05 and 0.2 and water at r 0.1 of the original sixteen (as before), every other liquid
export const CASES = [
  ...load('real-base.json').map((r) => { const m = MATRIX.find((q) => q[0] === r.label); return { label: r.label, fluid: m[1], s: m[2], finH: m[3], Re: m[4], opts: {}, cfd: r.cfd, fit: (m[1] === 'air' && /ε0.05|ε0.20/.test(r.label)) || /^water ε0.10/.test(r.label) }; }),
  ...load('real-base-liquids.json').map((r, i) => ({ label: r.label, fluid: r.fluid, s: r.s, finH: r.H, Re: r.Re, opts: r.opts || {}, cfd: r.cfd, fit: i % 2 === 0 })),
];

export async function evaluate(c) {
  const des = calibrationDesign(c.fluid, c.s, c.finH, c.Re, 'real', c.opts), d = des.d, Tin = d.coolant.Tin;
  const Tc = Tin + (c.fluid === 'air' ? 2.5 : 1), mat = MATERIALS[d.material];
  const run = (o) => {
    const st = solveSteady({ ...d, solver: { res: 'normal' } }, { constProps: Tc, ...o }), m = st.mesh;
    let s = 0, a = 0; for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) { const w = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]); s += st.T[j * m.nx + i] * w; a += w; }
    return { e: (s / a - Tin) / c.cfd - 1, st };
  };
  const geo = { s: c.s, H: c.finH, t: d.fin.t, tb: d.base.t, kf: props(c.fluid, Tc).k, ks: mat.k };
  const fd = await conjugateFactor(geo);
  const model = run({}), L = { legacyBlend: true }; // legacyBlend: no φ, so the reference runs are the bare correlations
  const err = {
    T: run({ ...L, wall: 'T' }).e, H: run({ ...L, wall: 'H' }).e,
    TphiFd: run({ ...L, wall: 'T', hScale: fd.phi }).e, HphiFd: run({ ...L, wall: 'H', hScale: fd.phi }).e,
    previous: run(L).e, spec: run({ ...L, specRule: true }).e, model: model.e,
  };
  // the conjugate factor at the developing flow's own h (the fin parameter it really has): over-corrects (rejected)
  let hA = 0, A = 0; const hs = run({ ...L, wall: 'H' }).st; hs.net.conv.forEach((cv, q) => { hA += hs.h[q] * cv.A; A += cv.A; });
  const dev = await conjugateFactor(geo, hA / A);
  err.Hdev = run({ ...L, wall: 'H', hScale: dev.phi }).e;
  return { ...c, mat: d.material, t: d.fin.t, xs: 0.1 / (des.Dh * c.Re * props(c.fluid, Tc).Pr), mxL: model.st.mxL, beta: model.st.beta[0], phi: model.st.phi, phiFd: fd.phi, phiDev: dev.phi, mH: fd.mH, iso: ISO[c.label] ?? null, err };
}

// the grid search: each channel's rise for a β and a factor s = φ_FD^a, interpolated from its four runs (linear in
// β, linear in ln s between 1 and φ_FD)
export function fit(rows) {
  const rise = (r, w, s) => { const a = 1 + r.err[w], b = 1 + r.err[`${w}phiFd`]; return a + ((b - a) * Math.log(s)) / Math.log(r.phiFd); };
  const err = (r, [lam, n, a]) => { const b = 1 - Math.exp(-((r.mxL / lam) ** n)), s = r.phiFd ** a, T = rise(r, 'T', s), H = rise(r, 'H', s); return T + b * (H - T) - 1; };
  const train = rows.filter((r) => r.fit), air = train.filter((r) => r.fluid === 'air'), liq = train.filter((r) => r.fluid !== 'air');
  const ms = (set, p) => set.reduce((s, r) => s + err(r, p) ** 2, 0) / set.length;
  let best = null;
  for (let lam = 1; lam <= 10.001; lam += 0.2) for (const n of [0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5, 2]) for (const a of [0, 0.4, 0.5, 0.6, 0.7, 0.8, 1]) {
    const sc = Math.sqrt((ms(air, [lam, n, a]) + ms(liq, [lam, n, a])) / 2);
    if (!best || sc < best.rms) best = { rms: sc, lambda: +lam.toFixed(1), n, a };
  }
  return best;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = [];
  for (const c of CASES) rows.push(await evaluate(c));
  fs.writeFileSync(new URL('conjugate-fit.json', dir), JSON.stringify(rows, null, 1));
  const f = fit(rows);
  console.log(`Fit (balanced, on the fitting half): λ ${f.lambda}, n ${f.n}, a ${f.a} (rms ${(f.rms * 100).toFixed(2)}%)\n`);
  const M = ['T', 'H', 'previous', 'spec', 'Hdev', 'HphiFd', 'model'], pct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}`;
  console.log(`| Channel | half | x* | m_x·L | mH | φ_FD | composite / CFD (isothermal) | β | φ | ${M.join(' | ')} |\n|---|---|---|---|---|---|---|---|---|${M.map(() => '---|').join('')}`);
  for (const r of rows) console.log(`| ${r.label} | ${r.fit ? 'fit' : 'check'} | ${r.xs.toFixed(4)} | ${r.mxL.toFixed(2)} | ${r.mH.toFixed(2)} | ${r.phiFd.toFixed(3)} | ${r.iso?.toFixed(3) ?? '—'} | ${r.beta.toFixed(2)} | ${r.phi.toFixed(3)} | ${M.map((k) => pct(r.err[k])).join(' | ')} |`);
  const stat = (sel, k) => { const v = rows.filter(sel).map((r) => r.err[k]); return `rms ${(Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length) * 100).toFixed(1)}, ${pct(Math.min(...v))}…${pct(Math.max(...v))}`; };
  const groups = [['air, fit', (r) => r.fluid === 'air' && r.fit], ['air, check', (r) => r.fluid === 'air' && !r.fit], ['liquids, fit', (r) => r.fluid !== 'air' && r.fit], ['liquids, check', (r) => r.fluid !== 'air' && !r.fit]];
  console.log(`\n| Model | ${groups.map((g) => g[0]).join(' | ')} |\n|---|${groups.map(() => '---|').join('')}`);
  for (const k of M) console.log(`| ${k} | ${groups.map(([, sel]) => stat(sel, k)).join(' | ')} |`);
}
