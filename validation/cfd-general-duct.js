// The second spike for general CFD: the default sink standing free in a duct (5 mm over the tips and beside it, 3 m/s),
// flow only: the hand-built mesh (server/cfd/duct.js) against the automatic one from the fins' STL
// (server/cfd/general.js generalDuctCase). Needs Docker.
// `node validation/cfd-general-duct.js [ref|ref-fine] [level ...] [--mesh-only] [--procs=2] [--bg=4] [--model=laminar] [--tag=x]`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ductSettle } from '../server/cfd/ductFields.js';
import { generalDuctCase, referenceDuctCase } from '../server/cfd/general.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = (k, dflt) => +(args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? dflt);
const procs = opt('procs', 2), bg = opt('bg', 4), meshOnly = args.includes('--mesh-only');
// --model=laminar: both meshes without the turbulence model and its wall functions; --tag: a suffix for the run's directory
const word = (k) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1], model = word('model'), tag = word('tag') ?? (model ? `-${model}` : '');
const tune = { procs, ...(model ? { model } : {}) };
const d = completeDesign();
d.tim = 0; d.load.kind = 'steady'; d.coolant.duct = 'open'; d.coolant.tip = 5; d.coolant.side = 5; d.coolant.spec = 'velocity'; d.coolant.U = 3;

const out = [];
for (const which of args.filter((a) => !a.startsWith('--'))) {
  const ref = which.startsWith('ref'), name = (ref ? `gduct-${which}` : `gduct-${bg}-L${which}`) + tag;
  const { files, meta } = ref ? referenceDuctCase(d, which === 'ref' ? 'base' : which.slice(4), tune) : generalDuctCase(d, { bg, level: +which }, tune);
  if (meshOnly) files.Allrun = files.Allrun.replace(/mkdir -p 0[\s\S]*?echo done/, 'echo done');
  const dir = path.join(root, 'cfd', 'runs', name);
  writeCase(dir, files);
  console.log(`${name} …`);
  const run = await runCase(dir, { solver: 'simpleFoam', cpus: procs, settle: meshOnly ? undefined : ductSettle });
  const log = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const r = { name, ok: run.ok, minutes: run.ms / 60000, meshSeconds: +log('MESH_SECONDS') || null, cells: +(/cells:\s+(\d+)/.exec(log(ref ? 'log.subsetMesh' : 'log.checkMesh'))?.[1] ?? meta.cells),
    quality: ref ? 'hand-built' : (/Mesh OK/.test(log('log.checkMesh')) ? 'ok' : (/Failed (\d+) mesh checks/.exec(log('log.checkMesh'))?.[0] ?? '?')), nonOrtho: +(/non-orthogonality Max: ([\d.]+)/.exec(log('log.checkMesh'))?.[1] ?? NaN) };
  if (!run.ok) { console.log('FAILED\n', run.out.slice(-3000)); out.push(r); continue; }
  if (!meshOnly) {
    const m = readMonitors(dir), find = (re) => Object.entries(m).find(([k]) => re.test(k))?.[1], mean = (rows, c) => { const t = rows.slice(-20); return t.reduce((a, q) => a + q[c], 0) / t.length; };
    const p = find(/taps.*\/p$/), F = find(/sinkForce.*force\.dat$/), U = find(/chanU/);
    Object.assign(r, { iterations: p[p.length - 1][0], settled: run.settled, dp: (mean(p, 1) - mean(p, 2)) * meta.rho, dpMixed: mean(F, 1) / (meta.Wd * meta.Hd * 1e-6), Uchan: mean(U, 1), V: meta.V });
  }
  console.log(JSON.stringify(r));
  out.push(r);
}
fs.writeFileSync(path.join(root, 'cfd', 'runs', `gduct-${Date.now()}.json`), JSON.stringify(out, null, 1));
