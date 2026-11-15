// What the open-sink CFD (validation/cfd-duct.js → cfd/runs/calibrate/duct-<bk|h06>-<mesh>.json) says about the
// solver's bypass split, on Butterbaugh & Kang's sink (or Hossain's, --src h06):
//   1. the CFD's pressure drop against the measured one (floor taps 5 mm either side): is the CFD's flow right?
//   2. the share of the air through the fins, the CFD's against the solver's (BYPASS.wake as it stands)
//   3. the wake constant C_w each point would need for the solver's split to match the CFD's, by duct kind
//   4. Rth against the measurements as a difference from the shrouded sink at the same speed (ΔRth = Rth − Rth_shrouded):
//      a constant resistance in the test setup (the heater, the thermocouples) cancels in a difference, not in a ratio
//      — with C_w as it stands and with the C_w the CFD gives
//
// `node validation/bypass-cfd.js [base|fine] [C_w to try] [--src bk|h06]`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BYPASS } from '../src/engine/thermal/correlations.js';
import { DATA, solveBypass } from './bypass.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), si = argv.indexOf('--src'), src = si >= 0 ? argv[si + 1] : 'bk';
const pos = argv.filter((a, i) => i !== si && i !== si + 1), mesh = pos[0] || 'base', tryCw = pos[1] !== undefined ? +pos[1] : null;
const SOURCE = { bk: 'Butterbaugh & Kang', h06: 'Hossain' }[src];
const runs = JSON.parse(fs.readFileSync(path.join(root, 'cfd/runs/calibrate', `duct-${src}-${mesh}.json`), 'utf8'));
// each study's sets, its tightest duct first: the reference for the Rth differences (B&K's is shrouded; Hossain's
// has 3 mm clearances)
const sets = DATA.filter((r) => r[0] === SOURCE), sink = sets[0][1], ref = sets[0];
const C0 = BYPASS.wake;
const kind = ([CB, CH]) => (CB > sink.W && CH > sink.H ? 'both' : CB > sink.W ? 'side' : CH > sink.H ? 'top' : 'shrouded');
const pct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
const stats = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length, rms = Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length); return `mean ${pct(m)}, rms ${(rms * 100).toFixed(1)}%, ${pct(Math.min(...v))} … ${pct(Math.max(...v))} (${v.length})`; };
const withCw = (cw, f) => { const keep = BYPASS.wake; BYPASS.wake = cw; try { return f(); } finally { BYPASS.wake = keep; } };
const share = (duct, V) => 1 - solveBypass(sink, duct, V).bypass;

// the solver's side recomputed (the sweep's stored numbers are the model's as it stood when each point ran)
const pts = Object.values(runs).map((e) => { const s = solveBypass(sink, e.duct, e.V); return { ...e, kind: kind(e.duct), solver: { share: 1 - s.bypass, dp: s.dp, dpExit: s.dpExit } }; });
// 1
console.log('## The CFD against the measured pressure drop (floor taps)\n');
for (const k of ['shrouded', 'top', 'side', 'both']) { const v = pts.filter((p) => p.kind === k).map((p) => p.cfd.dp / p.measured.dp - 1); if (v.length) console.log(`- ${k}: ${stats(v)}`); }
console.log(`- all: ${stats(pts.map((p) => p.cfd.dp / p.measured.dp - 1))}`);
console.log(`- the solver, recovered drop (what a fan sees): ${stats(pts.filter((p) => p.kind !== 'shrouded').map((p) => p.solver.dp / p.measured.dp - 1))} (open ducts; the downstream tap is in the wake)`);
const mixed = pts.filter((p) => p.kind !== 'shrouded' && Number.isFinite(p.cfd.dpMixed));
if (mixed.length) console.log(`- the solver's recovered drop against the CFD's (its drag on the fins over the duct's area): ${stats(mixed.map((p) => p.solver.dp / p.cfd.dpMixed - 1))}`);
console.log(`- the solver, drop to the fins' exit: ${stats(pts.filter((p) => p.kind !== 'shrouded').map((p) => p.solver.dpExit / p.measured.dp - 1))} (open ducts)`);

// 2, 3
console.log(`\n## Through the fins: the CFD against the solver (C_w ${C0})\n\n| duct CB × CH | V | CFD | solver | C_w to match |\n|---|---|---|---|---|`);
const need = [];
for (const p of pts) {
  if (p.kind === 'shrouded') continue;
  let lo = 0, hi = 3, cw = NaN;
  const f = (c) => withCw(c, () => share(p.duct, p.V)) - p.cfd.share;
  if (f(lo) * f(hi) < 0) { for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (f(lo) * f(m) <= 0) hi = m; else lo = m; } cw = (lo + hi) / 2; }
  need.push({ ...p, cw });
  console.log(`| ${p.duct[0]} × ${p.duct[1]} (${p.kind}) | ${p.V} | ${(p.cfd.share * 100).toFixed(1)}% | ${(p.solver.share * 100).toFixed(1)}% | ${Number.isFinite(cw) ? cw.toFixed(2) : 'none in 0–3'} |`);
}
for (const k of ['top', 'side', 'both']) {
  const c = need.filter((p) => p.kind === k && Number.isFinite(p.cw)).map((p) => p.cw);
  if (c.length) console.log(`- ${k}: C_w ${(c.reduce((a, b) => a + b, 0) / c.length).toFixed(2)} mean, ${Math.min(...c).toFixed(2)}–${Math.max(...c).toFixed(2)}`);
}
const all = need.filter((p) => Number.isFinite(p.cw)).map((p) => p.cw), cwFit = tryCw ?? all.reduce((a, b) => a + b, 0) / all.length;
console.log(`- all: C_w ${cwFit.toFixed(2)} (${tryCw !== null ? 'as given' : 'the mean'})`);
console.log(`- the solver's share against the CFD's: C_w ${C0} ${stats(need.map((p) => p.solver.share / p.cfd.share - 1))}; C_w ${cwFit.toFixed(2)} ${stats(need.map((p) => withCw(cwFit, () => share(p.duct, p.V)) / p.cfd.share - 1))}`);

// 4
console.log(`\n## Rth: the difference from the ${ref[2].join(' × ')} duct at the same speed (K/W), measured against the solver\n`);
const shroudRth = (V, cw) => withCw(cw, () => solveBypass(sink, ref[2], V).RthEdge);
const meas = Object.fromEntries(ref[3].map(([V, R]) => [V, R]));
for (const cw of [C0, cwFit]) {
  const d = [];
  for (const [, , duct, rows] of sets.slice(1)) {
    for (const [V, R] of rows) { const s = withCw(cw, () => solveBypass(sink, duct, V).RthEdge); d.push((s - shroudRth(V, cw)) - (R - meas[V])); }
  }
  const m = d.reduce((a, b) => a + b, 0) / d.length, rms = Math.sqrt(d.reduce((a, b) => a + b * b, 0) / d.length);
  console.log(`- C_w ${cw.toFixed(2)}: the solver's ΔRth less the measured, mean ${m >= 0 ? '+' : ''}${m.toFixed(3)} K/W, rms ${rms.toFixed(3)} K/W, ${Math.min(...d).toFixed(3)} … ${Math.max(...d).toFixed(3)} (${d.length} points; the data are to ±0.005)`);
}
