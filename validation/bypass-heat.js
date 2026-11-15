// Does an open sink shed heat as the solver says? Duct CFD (server/cfd/duct.js with tune.heat: the fins and the base's
// top held at one temperature, a passive temperature carried by the flow) against the solver for a sink of infinite
// conductivity, open and shrouded, on Butterbaugh & Kang's and Hossain's sinks. The solver is set to the CFD's own
// split (C_w solved per point so its share through the fins matches the CFD's), so what's left is heat transfer, not
// the split; and each study's shrouded (or tightest) duct at the same speed is the reference, so the solver's channel
// correlations cancel. docs/bypass.md.
//
// `node validation/bypass-heat.js [src CB CH V …]`, e.g. `Butter 46 155 2` (3000/V iterations, 1000–4000, or ITERATIONS; 2 cores,
// 3–40 minutes a point; needs Docker). Each point is kept in cfd/runs/calibrate/duct-heat.json. With no points:
// compare the stored. The temperature settles more slowly than the flow in a slow, tall wake: a point whose
// conductance still moves by more than 0.5% over its last 200 iterations is listed as not settled and left out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ductCase } from '../server/cfd/duct.js';
import { ductResult } from '../server/cfd/ductFields.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { MATERIALS } from '../src/lib/thermal/design.js';
import { solveSteady } from '../src/engine/thermal/index.js';
import { BYPASS } from '../src/engine/thermal/correlations.js';
import { DATA, bypassDesign } from './bypass.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = path.join(root, 'cfd/runs/calibrate/duct-heat.json');

// the solver's conductance for a sink of (nearly) infinite conductivity: power over the sink's mean rise, W/K; opts to
// solveSteady (leak: the leakage over the tips)
export function gSolver(d, cw = BYPASS.wake, opts = {}) {
  const keep = { k: MATERIALS[d.material].k, cw: BYPASS.wake };
  MATERIALS[d.material].k = 1e6; BYPASS.wake = cw;
  try {
    const st = solveSteady({ ...d, tim: 0, load: { ...d.load, kind: 'steady' }, solver: { res: 'normal' } }, opts);
    let s = 0; for (let i = 0; i < st.net.nB; i++) s += st.T[i];
    return { G: d.sources.reduce((a, x) => a + x.P, 0) / (s / st.net.nB - d.coolant.Tin), share: 1 - st.flow.bypass };
  } finally { MATERIALS[d.material].k = keep.k; BYPASS.wake = keep.cw; }
}

const designOf = (point) => {
  const [src, dv] = point.split(' '), [duct, V] = dv.split('@'), [CB, CH] = duct.split('x').map(Number);
  const row = DATA.find((r) => r[0].startsWith(src) && r[2][0] === CB && r[2][1] === CH);
  return { src: row[0], sink: row[1], duct: row[2], V: +V, d: bypassDesign(row[1], row[2], +V) };
};

// the solver at the CFD's split: C_w by bisection (the share rises with C_w: the wake draws the fins), held to
// [CW_MIN, 3]. Below about −1.2 the bypass's loss over a short stretch goes negative and tipLeak starves the front of
// the channels (at −1.5 no air enters them over the first 5 mm), so a split the solver can't reach above CW_MIN is
// taken at CW_MIN and flagged: Hossain's tightest duct at 1 m/s, where the CFD has 82.2% through the fins and the
// solver 84.9% at most, which moves its conductance by about 1%.
export const CW_MIN = -1;
export function atCfdSplit(point, cfdShare, opts = {}) {
  const { d } = designOf(point);
  if (cfdShare > 0.999) return { cw: null, ...gSolver(d, BYPASS.wake, opts) };
  if (gSolver(d, CW_MIN).share > cfdShare) return { cw: CW_MIN, floored: true, ...gSolver(d, CW_MIN, opts) };
  let lo = CW_MIN, hi = 3;
  for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (gSolver(d, m).share > cfdShare) hi = m; else lo = m; }
  const cw = (lo + hi) / 2;
  return { cw, ...gSolver(d, cw, opts) };
}

// each open point's CFD conductance over the solver's at the CFD's split, relative to its study's tightest duct at the
// same speed; opts.leak: the solver with the leakage over the tips
export const settled = (p) => Math.abs(p.cfd.drift200) < 0.005;
export function heatRatios(stored, opts = {}) {
  const pts = Object.values(stored), out = [];
  for (const p of pts) {
    const { src, sink, duct, V } = designOf(p.point), ref = pts.find((q) => { const r = designOf(q.point); return r.src === src && r.V === V && r.duct === DATA.find((x) => x[0] === src)[2]; });
    if (!ref || ref === p || !settled(p) || !settled(ref)) continue;
    const s = atCfdSplit(p.point, p.cfd.share, opts), r = atCfdSplit(ref.point, ref.cfd.share, opts);
    out.push({ point: p.point, open: duct[0] > sink.W ? (duct[1] > sink.H ? 'both' : 'side') : 'tip', cw: s.cw, floored: s.floored || r.floored ? [s.floored && p.point, r.floored && ref.point].filter(Boolean) : null, ratio: (p.cfd.G / s.G) / (ref.cfd.G / r.G), atOwnSplit: (p.cfd.G / gSolver(designOf(p.point).d, BYPASS.wake, opts).G) / (ref.cfd.G / r.G) });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2), stored = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : {};
  for (let i = 0; i + 3 < args.length; i += 4) {
    const point = `${args[i]} ${args[i + 1]}x${args[i + 2]}@${args[i + 3]}`, { d } = designOf(point);
    const iterations = +process.env.ITERATIONS || Math.min(4000, Math.max(1000, Math.round(3000 / +args[i + 3])));
    const { files, meta } = ductCase(d, 'base', { procs: 2, heat: true, endTime: iterations, residual: { p: 1e-12, U: 1e-12, k: 1e-12 } });
    const dir = path.join(root, 'cfd/runs', `duct-heat-${args[i].slice(0, 3)}-${args[i + 1]}x${args[i + 2]}-${args[i + 3]}`);
    writeCase(dir, files);
    const run = await runCase(dir, { solver: 'simpleFoam' });
    if (!run.ok) { console.log(`${point}: failed`); continue; }
    const r = ductResult(dir, meta), H = Object.entries(readMonitors(dir)).find(([k]) => /heatOut/.test(k))[1], g = (j) => 2 * meta.rho * meta.cp * H[H.length - 1 - j][1];
    stored[point] = { point, cells: meta.cells, iterations, seconds: Math.round(run.ms / 1000), cfd: { G: +r.G.toFixed(4), drift200: +((g(0) - g(20)) / g(0)).toExponential(2), share: +r.share.toFixed(4), dpMixed: r.dpMixed && +r.dpMixed.toFixed(3) } };
    fs.writeFileSync(store, JSON.stringify(stored, null, 1));
    console.log(`${point}: CFD ${stored[point].cfd.G} W/K, ${(r.share * 100).toFixed(1)}% through the fins`);
  }
  console.log(`CFD's conductance over the solver's, each relative to its study's tightest duct at the same speed: at the CFD's split, and at the solver's own (C_w ${BYPASS.wake}); without and with the leakage over the tips\n`);
  console.log('| point | clearance | C_w for the CFD\'s split | at the CFD\'s split | with leakage | at the solver\'s split | with leakage |\n|---|---|---|---|---|---|---|');
  const lk = new Map(heatRatios(stored, { leak: true }).map((r) => [r.point, r]));
  for (const r of heatRatios(stored)) { const l = lk.get(r.point); console.log(`| ${r.point} | ${r.open} | ${r.cw.toFixed(2)} | ${r.ratio.toFixed(3)} | ${l.ratio.toFixed(3)} | ${r.atOwnSplit.toFixed(3)} | ${l.atOwnSplit.toFixed(3)} |`); }
  const fl = [...new Set(heatRatios(stored).flatMap((r) => r.floored || []))];
  if (fl.length) console.log(`\nC_w held at ${CW_MIN} (the CFD's split out of the solver's reach above it): ${fl.join(', ')}`);
  const not = Object.values(stored).filter((p) => !settled(p));
  if (not.length) console.log(`\nNot settled (left out): ${not.map((p) => `${p.point} (${(p.cfd.drift200 * 100).toFixed(1)}% over its last 200 iterations)`).join(', ')}`);
}
