// How fast OpenFOAM reaches the answer on our cases, and what speeds it up (docs/openfoam-speed.md). Each variant
// runs the same case; each is judged against the stock solver run to 2000–3000 iterations: its wall time, its
// iterations, and the largest difference in any monitored result. Needs Docker and our OpenFOAM build (cfd/openfoam).
// `node validation/foam-speed.js channel|sink`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelCase } from '../server/cfd/channel.js';
import { sinkCase } from '../server/cfd/halfsink.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15;
const RES = { U: 1e-5, p_rgh: 1e-5, h: 1e-6, hSolid: 1e-6 };
// (on our integration branch, cfd/openfoam: residual and consistent need it)
const PRESETS = {
  stock: {},
  stop: { residual: RES },
  simplec: { residual: RES, consistent: true, relax: { U: 0.7, p_rgh: 1, h: 0.95 } },
  simplec09: { residual: RES, consistent: true, relax: { U: 0.9, p_rgh: 1, h: 0.95 }, endTime: 1000 },
  implicit: { residual: RES, implicit: true, procs: 1 },
  simplecImplicit: { residual: RES, consistent: true, relax: { U: 0.7, p_rgh: 1, h: 0.95 }, implicit: true, procs: 1 },
};

// the final value of every monitor, and the wall time and iterations from the solver log
export function readRun(dir) {
  const m = readMonitors(dir), log = fs.readFileSync(path.join(dir, 'log.chtMultiRegionSimpleFoam'), 'utf8');
  const times = [...log.matchAll(/^ExecutionTime = ([\d.]+) s/gm)].map((x) => +x[1]);
  const vals = {};
  for (const [name, rows] of Object.entries(m)) { const last = rows[rows.length - 1]; last.slice(1).forEach((v, i) => { vals[`${name}#${i}`] = v; }); }
  return { iterations: times.length, seconds: times.at(-1), vals, converged: /converged in all regions/.test(log) };
}
// the largest relative difference between two runs' results (temperatures as rises above the inlet; pressures as the
// drop between inlet and outlet), and which
export function diff(a, b, Tin) {
  let worst = 0, which = '';
  const dp = (v) => { const pin = Object.entries(v).find(([k]) => /inletP/.test(k))[1], pout = Object.entries(v).find(([k]) => /outletP\//.test(k))[1]; return pin - pout; };
  for (const k of Object.keys(b.vals)) {
    if (/inletP|outletP|outletFlow/.test(k) || !(k in a.vals)) continue;
    const ra = a.vals[k] - (Tin + K), rb = b.vals[k] - (Tin + K), e = Math.abs(ra / rb - 1);
    if (e > worst) { worst = e; which = k.split('/').slice(-2).join('/'); }
  }
  const e = Math.abs(dp(a.vals) / dp(b.vals) - 1);
  if (e > worst) { worst = e; which = 'pressure drop'; }
  return { worst, which };
}

export async function runVariant(kind, name, tune) {
  const d = completeDesign(); d.tim = 0;
  const { files } = kind === 'sink' ? sinkCase(d, 'base', tune) : channelCase(d, 'base', tune);
  const dir = path.join(root, 'cfd', 'runs', 'speed', `${kind}-${name}`);
  writeCase(dir, files);
  const r = await runCase(dir);
  if (!r.ok) throw new Error(`${name}: ${r.out.slice(-1500)}`);
  return { name, wall: r.ms / 1000, ...readRun(dir) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const kind = process.argv[2] || 'channel', only = process.argv[3]?.split(',');
  const refDir = path.join(root, 'cfd', 'runs', kind === 'sink' ? 'sink-base-keep' : 'channel-base'), ref = readRun(refDir);
  console.log(`reference: stock solver, ${ref.iterations} iterations, ${ref.seconds.toFixed(1)} s in the solver`);
  const rows = [];
  const variants = Object.entries(PRESETS).filter(([n]) => n !== 'stock' && (!only || only.includes(n)));
  for (const [n, tune] of variants) {
    try { const r = await runVariant(kind, n, tune); rows.push({ ...r, d: diff(r, ref, 25) }); console.log(`${n}: ${r.iterations} iterations, ${r.seconds.toFixed(1)} s solver, ${r.wall.toFixed(1)} s in all, worst difference ${(rows.at(-1).d.worst * 100).toFixed(3)}% (${rows.at(-1).d.which})${r.converged ? '' : ' — did not converge'}`); }
    catch (e) { console.log(`${n}: FAILED ${e.message.slice(-600)}`); }
  }
  // MPI scaling of the best variant
  if (!only || only.includes('procs')) {
    const best = rows.filter((r) => r.converged).sort((a, b) => a.seconds - b.seconds)[0];
    if (best) for (const procs of [1, 2, 4, 8]) {
      const r = await runVariant(kind, `${best.name}-np${procs}`, { ...PRESETS[best.name], procs });
      console.log(`${best.name} on ${procs} process(es): ${r.iterations} iterations, ${r.seconds.toFixed(1)} s solver, ${r.wall.toFixed(1)} s in all, ${(r.seconds / r.iterations * 1000).toFixed(1)} ms/iteration`);
    }
  }
}
