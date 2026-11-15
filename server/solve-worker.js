// One solver thread of the pool (server/pool.js): a design in, its report out (server/report.js).
import { parentPort } from 'node:worker_threads';
import { compareFinTypes, solveHeatSink } from '../src/engine/thermal/index.js';
import { report } from './report.js';

parentPort.on('message', ({ id, kind, design, transient, detail, probes }) => {
  try {
    if (kind === 'compare') { parentPort.postMessage({ id, ok: true, value: compareFinTypes(design) }); return; }
    const d = transient ? design : { ...design, load: { ...design.load, kind: 'steady' } };
    parentPort.postMessage({ id, ok: true, value: report(d, solveHeatSink(d), transient, { detail, probes }) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: e?.message || String(e) });
  }
});
