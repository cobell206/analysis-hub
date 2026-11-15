// Runs the heat sink solver (engine/thermal) in a web worker whenever the design changes, so the page never waits on
// it: the last result stays on screen, marked busy, until the new one arrives (solve.steady: the steady result on
// screen is the latest design's; its run may still be to come). A change made while a solve runs
// starts the next one as soon as it ends (only the latest design is solved). After the solve the worker compares the
// fin types, moves each setting either way (the sensitivity) and draws the picked setting's curve; a new design stops
// that and goes first, and picking another sensitivity row asks for its curve.
import { useThermal } from './thermal.js';
import { designErrors } from '../lib/thermal/design.js';

let worker = null, busy = false, queued = null, seq = 0, timer = null;

function send(design) {
  busy = true;
  worker.postMessage({ id: ++seq, design, focus: useThermal.getState().sensPick });
}

function request(design) {
  const errors = designErrors(design);
  if (errors.length) { useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: errors.join(' ') } })); return; }
  useThermal.setState((s) => ({ solve: { ...s.solve, status: 'solving', steady: false, error: null } }));
  if (busy) queued = design; else send(design);
}

export function startSolver() {
  if (worker) return;
  worker = new Worker(new URL('../workers/thermal.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    // the worker answers with the design's result ('free': it takes the next design), then the fin types compared,
    // the sensitivity and a setting's curve, each kept with the id of the design it is for (on screen until the next
    // arrives, stale)
    if (data.free) {
      busy = false;
      if (queued) { const d = queued; queued = null; send(d); }
    }
    if (data.id !== seq) return; // an older design's answer
    if (data.error) { useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: data.error } })); return; }
    if (data.compare) { useThermal.setState((s) => ({ solve: { ...s.solve, compare: data.compare, compareId: data.id } })); return; }
    if (data.sensitivity) { useThermal.setState((s) => ({ solve: { ...s.solve, sensitivity: data.sensitivity, sensitivityId: data.id } })); return; }
    if (data.curve) { useThermal.setState((s) => ({ solve: { ...s.solve, curve: data.curve, curveId: data.id } })); return; }
    let r = data.result;
    const prev = useThermal.getState().solve.result;
    if (r.pending && prev) {
      // the steady part of a new solve, its run to follow: keep the last run on screen meanwhile, its frames too if
      // the mesh is the same shape (an edit of power or flow), else the views show the new steady field
      const same = prev.steady.base.length === r.steady.base.length && prev.steady.fin.length === r.steady.fin.length && prev.steady.fluid.length === r.steady.fluid.length;
      r = { ...r, series: prev.series, frames: same ? prev.frames : [], stats: { ...r.stats, steps: prev.stats.steps, msTransient: prev.stats.msTransient } };
    }
    const S = r.series, end = S.t.length ? S.t[S.t.length - 1] : null;
    // a new run opens at its hottest moment; the same run length keeps the time on screen (an edit while scrubbing)
    const prevEnd = prev?.series.t.length ? prev.series.t[prev.series.t.length - 1] : null;
    const hottest = () => S.t[S.peak.indexOf(Math.max(...S.peak))];
    useThermal.setState((s) => ({
      solve: { ...s.solve, status: r.pending || queued ? 'solving' : 'done', steady: !queued, result: r, id: data.id, error: null },
      pb: { ...s.pb, t: end === null ? null : s.pb.t !== null && end === prevEnd ? s.pb.t : hottest(), playing: s.pb.playing && end !== null && end === prevEnd },
    }));
  };
  worker.onerror = (e) => { busy = false; useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: e.message || 'The solver stopped.' } })); };
  request(useThermal.getState().design);
  // a burst of edits (typing, a stepper held down) solves once, 40 ms after it settles
  useThermal.subscribe((s, prev) => {
    if (s.design === prev.design) return;
    clearTimeout(timer);
    timer = setTimeout(() => request(useThermal.getState().design), 40);
  });
  useThermal.subscribe((s, prev) => { if (s.sensPick !== prev.sensPick) worker.postMessage({ focus: s.sensPick }); });
}
