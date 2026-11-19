// The spike for general CFD: the reference whole-sink case (validation/cfd-sink.js, hand-built mesh) against the same
// sink meshed automatically from its STL (server/cfd/general.js), at one or more cube sizes. Needs Docker.
// `node validation/cfd-general.js [size mm ...] [--mesh-only] [--procs=2]`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generalSettle, generalSinkCase } from '../server/cfd/general.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { sinkDesign } from './cfd-sink.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15;
const args = process.argv.slice(2), sizes = args.filter((a) => !a.startsWith('--')).map(Number);
const procs = +(args.find((a) => a.startsWith('--procs='))?.slice(8) ?? 2), meshOnly = args.includes('--mesh-only');
// the reference (docs/validation.md, the whole sink with its real source): hand-built meshes of 299k and 979k cells
const REF = { heaterMax: [22.02, 21.89], heaterMean: [20.50, 20.36], Tout: [4.85, 4.85], dp: [13.58, 14.16] };

const tune = JSON.parse(args.find((a) => a.startsWith('--tune='))?.slice(7) ?? '{}'), tag = args.find((a) => a.startsWith('--tag='))?.slice(6) ?? '';
const d = sinkDesign(), out = [];
for (const size of sizes.length ? sizes : [1]) {
  const { files, meta } = generalSinkCase(d, size, { procs, ...tune });
  if (meshOnly) files.Allrun = files.Allrun.replace(/mkdir -p 0[\s\S]*?echo done/, 'echo done');
  const dir = path.join(root, 'cfd', 'runs', `general-${size}${tag}`);
  writeCase(dir, files);
  console.log(`${size} mm cubes: ${meta.cells.toLocaleString()} in the box …`);
  const run = await runCase(dir, { cpus: procs, settle: meshOnly ? undefined : { ...generalSettle, read: (dd) => generalSettle.read(dd, readMonitors) } });
  const log = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const cells = (f) => +(/cells:\s+(\d+)/.exec(log(f))?.[1] ?? NaN);
  const check = (f) => (/Mesh OK/.test(log(f)) ? 'ok' : (/Failed (\d+) mesh checks/.exec(log(f))?.[0] ?? '?'));
  const r = { size, ok: run.ok, minutes: run.ms / 60000, meshSeconds: +log('MESH_SECONDS'), fluid: cells('log.checkMesh.fluid'), solid: cells('log.checkMesh.solidRegion'),
    quality: `${check('log.checkMesh.fluid')} / ${check('log.checkMesh.solidRegion')}`, nonOrtho: +(/Max: ([\d.]+) average/.exec(log('log.checkMesh.fluid'))?.[1] ?? NaN) };
  if (!run.ok) { console.log('FAILED\n', run.out.slice(-3000)); out.push(r); continue; }
  if (!meshOnly) {
    const m = readMonitors(dir), find = (re) => Object.entries(m).find(([k]) => re.test(k))?.[1], last = (rows) => rows[rows.length - 1];
    const flow = last(find(/outletFlow/))[1], Tout = last(find(/outletT/))[1] - K - meta.Tin;
    Object.assign(r, { iterations: last(find(/heaterMax/))[0], settled: run.settled, heaterMax: last(find(/heaterMax/))[1] - K - meta.Tin, heaterMean: last(find(/heaterMean/))[1] - K - meta.Tin, Tout,
      dp: last(find(/inletP/))[1] - last(find(/outletP\//))[1], balance: (flow * meta.props.cp * Tout) / meta.P - 1 });
  }
  console.log(JSON.stringify(r));
  out.push(r);
}
fs.writeFileSync(path.join(root, 'cfd', 'runs', `general-${Date.now()}.json`), JSON.stringify(out, null, 1));
if (!meshOnly) {
  const pct = (a, b) => `${((a / b - 1) * 100).toFixed(1)}%`;
  console.log(`\n| Cube size (mm) | Cells (fluid + solid) | Mesh (min) | Whole run (min) | Hottest rise (°C) | Mean rise (°C) | Coolant rise (°C) | Pressure drop (Pa) |`);
  console.log('|---|---|---|---|---|---|---|---|');
  console.log(`| Reference, hand-built | 299k / 979k | | | ${REF.heaterMax.join(' / ')} | ${REF.heaterMean.join(' / ')} | ${REF.Tout.join(' / ')} | ${REF.dp.join(' / ')} |`);
  for (const r of out.filter((q) => q.ok)) console.log(`| ${r.size} | ${((r.fluid + r.solid) / 1000).toFixed(0)}k | ${(r.meshSeconds / 60).toFixed(1)} | ${r.minutes.toFixed(1)} | ${r.heaterMax.toFixed(2)} (${pct(r.heaterMax, REF.heaterMax[1])}) | ${r.heaterMean.toFixed(2)} (${pct(r.heaterMean, REF.heaterMean[1])}) | ${r.Tout.toFixed(2)} | ${r.dp.toFixed(2)} (${pct(r.dp, REF.dp[1])}) |`);
}
