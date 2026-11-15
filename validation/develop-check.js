// The CFD cases on our develop build (cfd/openfoam): each run three ways, stock SIMPLE to a fixed 600 iterations (the
// reference: every case has converged by 250), the residual stop (our branch), the stop and SIMPLEC (our branches),
// on 4 processes; and the answers set against the v2506 runs in docs/validation.md. `node validation/develop-check.js`
import { channelCase } from '../server/cfd/channel.js';
import { sinkCase } from '../server/cfd/halfsink.js';
import { runCase, writeCase } from '../server/cfd/run.js';
import { readRun, diff } from './foam-speed.js';
import { completeDesign } from '../src/lib/thermal/settings.js';
import { evenlyHeated } from '../server/cfd/compare.js';
import { coldPlate } from './cfd-liquid.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15;
const RES = { U: 1e-5, p_rgh: 1e-5, h: 1e-6, hSolid: 1e-6 };
const VARIANTS = [['stock-600', { endTime: 600, procs: 4 }], ['stop', { residual: RES, procs: 4 }], ['stop+SIMPLEC', { residual: RES, consistent: true, relax: { U: 0.7, p_rgh: 1, h: 0.95 }, procs: 4 }]];
const sinkD = () => { const d = completeDesign(); d.tim = 0; d.load.kind = 'steady'; return d; };
const CASES = [
  ['channel', () => channelCase(evenlyHeated(completeDesign()), 'base', {}), (t) => channelCase(evenlyHeated(completeDesign()), 'base', t), 15.19, /baseBottom\//],
  ['cold plate', null, (t) => channelCase(evenlyHeated(coldPlate()), 'base', t), 4.838, /baseBottom\//],
  ['half sink', null, (t) => sinkCase(sinkD(), 'base', t), 22.02, /heaterMax/],
];
console.log('| Case | Run | Iterations | Solver time | In all | Worst difference from stock-600 | Key rise (°C) | v2506 (°C) |\n|---|---|---|---|---|---|---|---|');
for (const [name, , make, v2506, keyRe] of CASES) {
  let ref = null;
  for (const [vn, tune] of VARIANTS) {
    const { files } = make(tune), dir = path.join(root, 'cfd', 'runs', 'develop', `${name.replace(' ', '-')}-${vn}`);
    writeCase(dir, files);
    const r = await runCase(dir);
    if (!r.ok) { console.log(`| ${name} | ${vn} | FAILED | | | | | |`); continue; }
    const run = readRun(dir), key = Object.entries(run.vals).find(([k]) => keyRe.test(k))[1] - K - 25;
    if (!ref) ref = run;
    const d = diff(run, ref, 25);
    console.log(`| ${name} | ${vn} | ${run.iterations}${vn !== 'stock-600' && !run.converged ? ' (not converged)' : ''} | ${run.seconds.toFixed(1)} s | ${(r.ms / 1000).toFixed(1)} s | ${vn === 'stock-600' ? '(reference)' : (d.worst * 100).toFixed(3) + '%'} | ${key.toFixed(3)} | ${v2506} |`);
  }
}
