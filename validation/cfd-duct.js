// Open sinks in their ducts, by CFD (server/cfd/duct.js), against the measured pressure drops and against the solver's
// bypass split: every point of validation/bypass.js's Butterbaugh & Kang data (11 ducts × 1–4 m/s; --src h06: Hossain's,
// 4 ducts × 1–3 m/s), or those matching a filter. The CFD's pressure drop is read where the experiment read it (floor taps 5 mm before and after
// the sink); its split is the share of the duct's flow passing through the sink's footprint (W × H) at mid-length.
//
// Each run stops once its answers settle (ductSettle: within 0.25% of a 1200-iteration run's, 3.5× fewer iterations
// over the first 19 points), or on its residuals, or at 1200 iterations.
//
// The sink as Butterbaugh & Kang built it, its outer fins flush with the base's edges (validation/bypass.js); an earlier
// sweep with the solver's even-pitch layout, 4–8% narrower channels, is kept as duct-bk-base-pitch.json (it read the
// enclosed sink's pressure drop 12–16% high).
//
// Results go to cfd/runs/calibrate/duct-<bk|h06>-<mesh>.json, one entry per point, written as each run ends (a rerun skips
// the points already there). Each run's directory is removed once read, but for its fields (the last time), unless
// --keep.
//
// `node validation/cfd-duct.js [base|fine] [filter, e.g. 84x53 or @2] [--src bk|h06] [--keep] [--procs N]` (needs Docker)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ductCase } from '../server/cfd/duct.js';
import { ductResult, ductSettle } from '../server/cfd/ductFields.js';
import { runCase, writeCase } from '../server/cfd/run.js';
import { bypassDesign, DATA, solveBypass } from './bypass.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// --procs N: MPI processes, and the cores the run may use (default 2: a background sweep shouldn't load the machine)
const args = process.argv.slice(2), keep = args.includes('--keep'), opt = (k, dflt) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : dflt; };
const procs = +opt('--procs', 2), src = opt('--src', 'bk'), SOURCES = { bk: 'Butterbaugh & Kang', h06: 'Hossain' };
if (!SOURCES[src]) throw new Error(`--src: one of ${Object.keys(SOURCES).join(', ')}`);
const rest = args.filter((a, i) => a !== '--keep' && !['--procs', '--src'].includes(a) && !['--procs', '--src'].includes(args[i - 1]));
const mesh = ['base', 'fine'].includes(rest[0]) ? rest.shift() : 'base', filter = rest[0] || '';
const out = path.join(root, 'cfd/runs/calibrate', `duct-${src}-${mesh}.json`);
const done = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};

const pts = DATA.filter((r) => r[0] === SOURCES[src]).flatMap(([, sink, duct, rows]) => rows.map(([V, Rth, dp]) => ({ sink, duct, V, Rth, dp, key: `${duct[0]}x${duct[1]}@${V}` })));
for (const p of pts) {
  if (filter && !p.key.includes(filter)) continue;
  if (done[p.key]) continue;
  const d = bypassDesign(p.sink, p.duct, p.V), { files, meta } = ductCase(d, mesh, { procs });
  const dir = path.join(root, 'cfd/runs', `duct-${src}-${mesh}-${p.key.replace('@', '-')}`);
  writeCase(dir, files);
  const run = await runCase(dir, { solver: 'simpleFoam', settle: ductSettle });
  if (!run.ok) { console.log(`${p.key}: failed\n${run.log.split('\n').slice(-8).join('\n')}`); continue; }
  const iters = +([...fs.readFileSync(path.join(dir, 'log.simpleFoam'), 'utf8').matchAll(/^Time = (\d+)/gm)].pop()?.[1] ?? NaN);
  const r = ductResult(dir, meta), s = solveBypass(p.sink, p.duct, p.V);
  done[p.key] = {
    duct: p.duct, V: p.V, measured: { dp: p.dp, Rth: p.Rth }, cells: meta.cells, seconds: Math.round(run.ms / 1000), iterations: iters, settled: run.settled, converged: iters < 1200,
    cfd: { dp: +r.dp.toFixed(3), dpMixed: r.dpMixed === null ? null : +r.dpMixed.toFixed(3), share: +r.share.toFixed(4), Ufin: +r.Ufin.toFixed(4), drift: +r.drift.toFixed(5), continuity: +r.continuity.toFixed(5), along: r.along },
    solver: { share: +(1 - s.bypass).toFixed(4), U: +s.U.toFixed(4), dp: +s.dp.toFixed(3), dpExit: +s.dpExit.toFixed(3), Rth: +s.RthEdge.toFixed(4) },
  };
  fs.writeFileSync(out, JSON.stringify(done, null, 1));
  const e = done[p.key];
  console.log(`${p.key}: ${e.cells} cells, ${e.iterations} it, ${e.seconds} s | Δp measured ${p.dp}, CFD ${e.cfd.dp} (${((e.cfd.dp / p.dp - 1) * 100).toFixed(1)}%), solver at the exit ${e.solver.dpExit} | mixed out: CFD ${e.cfd.dpMixed}, solver ${e.solver.dp} | through the fins CFD ${(e.cfd.share * 100).toFixed(1)}%, solver ${(e.solver.share * 100).toFixed(1)}%`);
  if (!keep) for (const f of fs.readdirSync(dir)) if (/^processor\d+$/.test(f)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
}
