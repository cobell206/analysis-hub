// The heat sink solver's worker: a design in; out come its steady result (pending: the run still to come) and the full
// result with its transient run (engine/thermal solveHeatSink), and with that it is free. Then, while no newer design
// comes: every fin type solved steady on the same base and coolant (compareFinTypes), and each setting moved 10%
// either way (lib/thermal/sensitivity), on the coarse grid. A newer design stops them between solves.
import { compareFinTypes, quickSolve, solveHeatSink } from '../engine/thermal/index.js';
import { readTweaks, tweakPlan } from '../lib/thermal/sensitivity.js';

let latest = 0;
const pause = () => new Promise((r) => setTimeout(r, 0));
const pick = (q) => ({ Tpeak: q.Tpeak, dp: q.dp, mass: q.mass });

self.onmessage = async ({ data: { id, design } }) => {
  latest = id;
  try {
    const result = solveHeatSink(design, (steady) => self.postMessage({ id, result: steady }));
    self.postMessage({ id, result, free: true });
  } catch (e) {
    self.postMessage({ id, error: e?.message || String(e), free: true });
    return;
  }
  const current = async () => { await pause(); return latest === id; };
  try {
    if (!await current()) return;
    self.postMessage({ id, compare: compareFinTypes(design) });
    const coarse = { ...design, solver: { res: 'coarse' } }, plan = tweakPlan(coarse);
    if (!await current()) return;
    const at = pick(quickSolve(coarse));
    for (const row of plan) for (const side of row.sides) {
      if (!side.design) continue;
      if (!await current()) return;
      try { side.q = pick(quickSolve(side.design)); } catch (e) { side.why = e?.message || String(e); }
    }
    self.postMessage({ id, sensitivity: readTweaks(plan, at) });
  } catch (e) {
    self.postMessage({ id, sensitivity: { error: e?.message || String(e) } });
  }
};
