// The CFD check for an open sink (server/cfd/jobs.js): the sink in its duct by CFD (server/cfd/duct.js, flow only)
// beside the solver's bypass split for the same design. Compared: the share of the duct's air through the fins, its
// velocity between them, the static pressure drop from 5 mm before the sink to 5 mm after it on the floor (where
// Butterbaugh & Kang and Hossain measured it), and the drop once the streams have mixed out (what a fan driving the duct
// sees: the CFD's drag on the fins over the duct's area). Behind an open sink the downstream tap sits in the wake, so
// the solver's side there is its drop to the fins' exit, (1 + K_c + friction)·½ρU² − ½ρU∞², which carries the wake's
// suction.
import fs from 'node:fs';
import path from 'node:path';
import { ductCase } from './duct.js';
import { ductResult, ductSettle, ductVisual, readDuctGrid } from './ductFields.js';
import { runCase, writeCase } from './run.js';
import { solveSteady } from '../../src/engine/thermal/index.js';
import { sinkLoss } from '../../src/engine/thermal/correlations.js';
import { props } from '../../src/engine/thermal/properties.js';

export function solverFlow(design) {
  const t0 = performance.now(), st = solveSteady({ ...design, load: { ...design.load, kind: 'steady' } }), g = st.geo, f = st.flow;
  const pr = props(design.coolant.fluid, design.coolant.Tin), U = f.Qfins / g.Ach, Uinf = f.Qtotal / g.Ad, q = (u) => 0.5 * pr.rho * u * u;
  return { share: f.Qfins / f.Qtotal, U, dp: f.dp, dpExit: (1 + sinkLoss(g, pr, U).B) * q(U) - q(Uinf), ms: Math.round(performance.now() - t0) };
}

// Runs the duct case for a design in dir; onProgress({ stage, iteration, of }). Resolves with the CFD's numbers and
// the pictures.
// tune (server/cfd/duct.js): procs 4 by default, as fast per iteration as 8 on this laptop (the efficiency cores add
// nothing), on half the machine; validation runs in the background take fewer
export async function cfdDuct(design, mesh, dir, onProgress, tune = {}) {
  const { files, meta } = ductCase(design, mesh, { procs: 4, ...tune }), endTime = +/endTime (\d+)/.exec(files['system/controlDict'])[1];
  writeCase(dir, files);
  const run = await runCase(dir, {
    solver: 'simpleFoam', settle: ductSettle,
    onLine: (l) => { const st = /^Running (\w+)/.exec(l); if (st) onProgress?.({ stage: st[1], iteration: 0, of: endTime }); },
    onIteration: (i) => onProgress?.({ stage: 'simpleFoam', iteration: i, of: endTime }),
  });
  if (!run.ok) throw Object.assign(new Error(`OpenFOAM failed: ${(run.log || run.out).split('\n').filter((x) => /FATAL|Error/i.test(x)).slice(0, 3).join(' ') || 'see its log'}`), { log: run.log });
  const iterations = +([...fs.readFileSync(path.join(dir, 'log.simpleFoam'), 'utf8').matchAll(/^Time = (\d+)/gm)].pop()?.[1] ?? NaN);
  const g = readDuctGrid(dir, meta), r = ductResult(dir, meta, g);
  let visual = null, visualError = null;
  try { visual = ductVisual(dir, meta, g); } catch (e) { visualError = e.message; }
  for (const f of fs.readdirSync(dir)) if (/^processor\d+$/.test(f)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  return { cfd: { mesh, cells: meta.cells, minutes: run.ms / 60000, iterations, converged: iterations < endTime, drift: r.drift, continuity: r.continuity, dp: r.dp, dpMixed: r.dpMixed, share: r.share, tipShare: r.tipShare, sideShare: r.sideShare, Ufin: r.Ufin, along: r.along }, visual, visualError };
}

// [{ label, unit, dec, tier1, cfd, diff }]
export function ductRows(t1, cfd) {
  return [
    { label: 'Share through the fins', unit: '%', dec: 1, tier1: t1.share * 100, cfd: cfd.share * 100 },
    { label: 'Channel velocity, mid-length', unit: 'm/s', dec: 2, tier1: t1.U, cfd: cfd.Ufin },
    { label: 'Pressure drop across the sink', unit: 'Pa', dec: 2, tier1: t1.dpExit, cfd: cfd.dp },
    ...(Number.isFinite(cfd.dpMixed) ? [{ label: 'Pressure drop, mixed out', unit: 'Pa', dec: 2, tier1: t1.dp, cfd: cfd.dpMixed }] : []),
  ].map((r) => ({ ...r, diff: r.tier1 / r.cfd - 1 }));
}
