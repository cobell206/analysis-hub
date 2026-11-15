// The heat sink solver's worker: a design in; out come its steady result (pending: the run still to come), the full
// result with its transient run (engine/thermal solveHeatSink), every fin type solved steady on the same base and
// coolant (compareFinTypes), and 'done'.
import { compareFinTypes, solveHeatSink } from '../engine/thermal/index.js';

self.onmessage = ({ data }) => {
  try {
    const result = solveHeatSink(data.design, (steady) => self.postMessage({ id: data.id, result: steady }));
    self.postMessage({ id: data.id, result });
    self.postMessage({ id: data.id, compare: compareFinTypes(data.design), done: true });
  } catch (e) {
    self.postMessage({ id: data.id, error: e?.message || String(e), done: true });
  }
};
