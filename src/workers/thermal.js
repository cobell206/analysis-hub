// The heat sink solver's worker: a design in; out come its steady result (pending: the run still to come) and the full
// result with its transient run (engine/thermal solveHeatSink), and with that it is free. Then, while no newer design
// comes: every fin type solved steady on the same base and coolant (compareFinTypes), each setting moved 10% either
// way (lib/thermal/sensitivity), and one setting's curve from half to double its value (the sensitivity row the user
// picked, else the top one), all on the coarse grid. A newer design stops them between solves; picking another row
// (a message { focus: path }) draws its curve instead.
import { compareFinTypes, quickSolve, solveHeatSink } from '../engine/thermal/index.js';
import { rangePlan, readTweaks, tweakPlan } from '../lib/thermal/sensitivity.js';

// latest: the newest design's id; focus: the row picked; ready: the design whose sensitivity was sent, for its
// curves; drawing: the newest curve begun
let latest = 0, focus = null, ready = null, drawing = 0;
const pause = () => new Promise((r) => setTimeout(r, 0));
// what each solve is compared by; perMass: the sink's conductance per kilogram, W/(K·kg) (1 / (Rth·mass): watts per
// kelvin of the hottest source's rise, per kg of sink)
const pick = (q) => ({ Tpeak: q.Tpeak, dp: q.dp, mass: q.mass, perMass: 1 / (q.Rth * q.mass) });

self.onmessage = ({ data }) => (data.design ? solve(data) : refocus(data.focus));

async function solve({ id, design, focus: f }) {
  latest = id; focus = f ?? null; ready = null;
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
    const rows = readTweaks(plan, at);
    self.postMessage({ id, sensitivity: rows });
    ready = { id, coarse, at, rows };
  } catch (e) {
    self.postMessage({ id, sensitivity: { error: e?.message || String(e) } });
  }
  if (ready?.id === id) await curve(ready);
}

// Another row picked: its curve for the design solved last, or (a solve under way) when that solve gets there.
function refocus(path) {
  focus = path ?? null;
  if (ready?.id === latest) curve(ready);
}

// The row in focus (else the top row) over its range: { path, label, unit, value, points: [{ value, Tpeak, dp, mass, perMass }
// or { value, why }] }. A newer design or another row stops it between solves.
async function curve(r) {
  const me = ++drawing, path = r.rows.some((x) => x.path === focus) ? focus : r.rows[0]?.path;
  if (!path) return;
  try {
    const plan = rangePlan(r.coarse, path), points = [];
    for (const p of plan.points) {
      if (p.own) { points.push({ value: p.value, ...r.at }); continue; }
      if (!p.design) { points.push({ value: p.value, why: p.why }); continue; }
      await pause();
      if (latest !== r.id || me !== drawing) return;
      try { points.push({ value: p.value, ...pick(quickSolve(p.design)) }); } catch (e) { points.push({ value: p.value, why: e?.message || String(e) }); }
    }
    self.postMessage({ id: r.id, curve: { path, label: plan.label, unit: plan.unit, value: plan.value, points } });
  } catch (e) {
    self.postMessage({ id: r.id, curve: { path, error: e?.message || String(e) } });
  }
}
