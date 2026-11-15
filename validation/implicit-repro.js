// A reproducer for OpenFOAM's implicit (one-matrix) conjugate energy coupling, for testing upstream merge requests
// !910 (energy across dissimilar Cp), !902 (decomposing coupled regions) and !920 (coupled solid assembly). The
// default channel case (air over aluminium, heater flux on the base), laminar:
//   segregated  the reference (explicit interface coupling), 4 processes
//   implicit-1  useImplicit on both interface sides, 1 process
//   implicit-4  the same on 4 processes, each region decomposed on its own (scotch)
//   implicit-4c the same with the regions decomposed together (multiRegionCoupled, !902)
// Each: did it run, iterations, energy balance (heat out with the coolant over the heater's), the largest
// difference in a monitored temperature rise from the reference. `node validation/implicit-repro.js [develop|mrtest]`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelCase } from '../server/cfd/channel.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { completeDesign } from '../src/lib/thermal/settings.js';
import { evenlyHeated } from '../server/cfd/compare.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15, tree = process.argv[2] || 'develop';
const RES = { U: 1e-5, p_rgh: 1e-5, h: 1e-6, hSolid: 1e-6 };
const CASES = [
  ['segregated', { residual: RES, procs: 4 }],
  ['implicit-1', { residual: RES, implicit: true, procs: 1 }],
  ['implicit-4', { residual: RES, implicit: true, procs: 4 }],
  ['implicit-4c', { residual: RES, implicit: true, procs: 4, decompose: 'multiRegionCoupled' }],
];

const d = evenlyHeated(completeDesign()), rows = [];
for (const [name, tune] of CASES) {
  const { files, meta } = channelCase(d, 'base', { ...tune, endTime: 1500 }), dir = path.join(root, 'cfd', 'runs', 'implicit', `${tree}-${name}`);
  writeCase(dir, files);
  const r = await runCase(dir, { tree });
  const log = fs.existsSync(path.join(dir, 'log.chtMultiRegionSimpleFoam')) ? fs.readFileSync(path.join(dir, 'log.chtMultiRegionSimpleFoam'), 'utf8') : '';
  if (!r.ok) {
    // the message under OpenFOAM's FATAL ERROR, from whichever step stopped
    const text = ['log.decomposePar', 'log.chtMultiRegionSimpleFoam'].map((f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '')).join('\n') + r.out;
    const lines = text.split('\n').map((l) => l.replace(/^\[\d+\]\s*/, '')), at = lines.findIndex((l) => /FATAL ERROR/.test(l));
    rows.push({ name, ran: false, why: at >= 0 ? lines.slice(at + 1, at + 3).join(' ').trim().slice(0, 220) : 'failed' }); console.log(name, 'FAILED', rows.at(-1).why); continue;
  }
  const m = readMonitors(dir), last = (re) => { const e = Object.entries(m).find(([k]) => re.test(k))[1]; return e[e.length - 1]; };
  const out = last(/outletT/)[1], flow = last(/outletFlow/)[1], vals = { base: last(/baseBottom\//)[1], baseMax: last(/baseBottomMax/)[1], out, tip: last(/finProbes/)[1], root: last(/finProbes/)[2] };
  rows.push({ name, ran: true, iterations: (log.match(/^Time = /gm) || []).length, seconds: r.ms / 1000, converged: /converged in all regions/.test(log), balance: (flow * meta.props.cp * (out - meta.Tin - K)) / meta.heatIn - 1, vals, Tin: meta.Tin });
  console.log(name, 'ran', rows.at(-1).iterations, 'iterations', rows.at(-1).seconds.toFixed(1), 's, energy balance', (rows.at(-1).balance * 100).toFixed(2) + '%');
}
const ref = rows.find((r) => r.name === 'segregated' && r.ran);
console.log(`\n| Run (${tree}) | Ran | Iterations | Time | Energy balance | Worst difference from segregated |\n|---|---|---|---|---|---|`);
for (const r of rows) {
  if (!r.ran) { console.log(`| ${r.name} | no: ${r.why} | | | | |`); continue; }
  const worst = ref ? Math.max(...Object.keys(r.vals).map((k) => Math.abs((r.vals[k] - K - r.Tin) / (ref.vals[k] - K - r.Tin) - 1))) : NaN;
  console.log(`| ${r.name} | yes | ${r.iterations}${r.converged ? '' : ' (not converged)'} | ${r.seconds.toFixed(1)} s | ${(r.balance * 100).toFixed(2)}% | ${(worst * 100).toFixed(2)}% |`);
}
