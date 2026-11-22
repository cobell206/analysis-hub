// Runs the heat sink solver (engine/thermal) in a web worker whenever the design changes, so the page never waits on
// it: the last result stays on screen, marked busy, until the new one arrives (solve.steady: the steady result on
// screen is the latest design's; its run may still be to come). A change made while a solve runs
// starts the next one as soon as it ends (only the latest design is solved). After the solve the worker compares the
// fin types, moves each setting either way (the sensitivity) and draws the picked setting's curve; a new design stops
// that and goes first, and picking another sensitivity row asks for its curve.
import { useThermal } from './thermal.js';
import { designErrors } from '../lib/thermal/design.js';

let worker = null, busy = false, queued = null, seq = 0, timer = null, sentDesign = null;

function send(design) {
  busy = true;
  sentDesign = design;
  worker.postMessage({ id: ++seq, design, focus: useThermal.getState().sensPick });
}

function request(design) {
  const errors = designErrors(design);
  if (errors.length) {
    queued = null;
    useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: errors.join(' '), errorDesign: design } }));
    return;
  }
  useThermal.setState((s) => ({ solve: { ...s.solve, status: 'solving', steady: false, error: null, errorDesign: null } }));
  if (busy) queued = design; else send(design);
}

export function startSolver() {
  if (worker) return;
  worker = new Worker(new URL('../workers/thermal.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const design = useThermal.getState().design;
    // the worker answers with the design's result ('free': it takes the next design), then the fin types compared,
    // the sensitivity and a setting's curve, each kept with the id of the design it is for (on screen until the next
    // arrives, stale)
    if (data.free) {
      busy = false;
      // (a queued design that has itself been replaced is dropped: the edit that replaced it has a request of its
      // own on the way, from the subscription below, 40 ms after it settles)
      if (queued) { const d = queued; queued = null; if (d === design) send(d); }
    }
    if (data.id !== seq || sentDesign !== design) return;
    if (data.error) { useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: data.error, errorDesign: design } })); return; }
    // (the worker sends a design's result before its comparison and its sensitivity, so the result is there to read)
    if (data.compare) {
      useThermal.setState((s) => {
        const { summary: { Tpeak, Rth, dp }, mass } = s.solve.result;
        return { solve: { ...s.solve, compare: data.compare, compareId: data.id, compareBase: { Tpeak, Rth, dp, mass, limit: design.limit } } };
      });
      return;
    }
    if (data.sensitivity) {
      const { sensitivity, id } = data;
      useThermal.setState((s) => ({ solve: { ...s.solve, ...(sensitivity.error
        ? { sensitivityError: { id, text: sensitivity.error } }
        : { sensitivity, sensitivityId: id, sensitivityDp: s.solve.result.summary.dp, sensitivityError: null }) } }));
      return;
    }
    if (data.curve) {
      const { curve, id } = data;
      useThermal.setState((s) => ({ solve: { ...s.solve, ...(curve.error
        ? { curveError: { id, path: curve.path, text: curve.error } }
        : { curve, curveId: id, curveLimit: design.limit, curveError: null }) } }));
      return;
    }
    const incoming = data.result;
    useThermal.setState((s) => {
      const previous = s.solve.run?.result;
      const { series: S } = incoming, end = S.t.at(-1), prevEnd = previous?.series.t.at(-1);
      // The previous run and its clock stay together while the new steady result fills the readouts.
      const run = incoming.pending ? s.solve.run : end === undefined ? null : { result: incoming, design };
      const result = incoming.pending && previous ? {
        ...incoming, series: previous.series,
        stats: { ...incoming.stats, steps: previous.stats.steps, msTransient: previous.stats.msTransient },
      } : incoming;
      const solve = {
        ...s.solve, status: incoming.pending ? 'solving' : 'done', steady: true, result,
        resultDesign: design, id: data.id, error: null, errorDesign: null, run,
      };
      if (incoming.pending) return { solve };
      // A new run opens at its hottest moment. A run of the same length keeps the current playback time.
      const sameLength = end !== undefined && end === prevEnd;
      const t = end === undefined ? null : sameLength && s.pb.t !== null ? s.pb.t : S.t[S.peak.indexOf(Math.max(...S.peak))];
      return { solve, pb: { ...s.pb, t, playing: sameLength && s.pb.playing } };
    });
  };
  worker.onerror = (e) => {
    busy = false;
    queued = null;
    useThermal.setState((s) => ({ solve: { ...s.solve, status: 'error', error: e.message || 'The solver stopped.', errorDesign: s.design } }));
  };
  request(useThermal.getState().design);
  // a burst of edits (typing, a stepper held down) solves once, 40 ms after it settles
  useThermal.subscribe((s, prev) => {
    if (s.design === prev.design) return;
    clearTimeout(timer);
    timer = setTimeout(() => request(useThermal.getState().design), 40);
  });
  useThermal.subscribe((s, prev) => { if (s.sensPick !== prev.sensPick) worker.postMessage({ focus: s.sensPick }); });
}
