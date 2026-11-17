// A pool of solver threads, so a sweep or a batch of designs runs on every core and the server keeps answering. One
// thread per core, less two for the page and the system; started on first use.
import os from 'node:os';
import { Worker } from 'node:worker_threads';

// (SOLVER_THREADS says otherwise where the machine is the server's alone: a Lambda function)
const SIZE = Number(process.env.SOLVER_THREADS) > 0 ? Math.min(16, Math.floor(Number(process.env.SOLVER_THREADS))) : Math.max(1, Math.min(8, (os.availableParallelism?.() || os.cpus().length) - 2));
let workers = null, seq = 0;
const queue = [], waiting = new Map();

function start() {
  workers = Array.from({ length: SIZE }, () => {
    const w = new Worker(new URL('./solve-worker.js', import.meta.url));
    w.busy = false;
    w.on('message', ({ id, ok, value, error }) => {
      const p = waiting.get(id); waiting.delete(id); w.busy = false;
      if (ok) p.resolve(value); else p.reject(Object.assign(new Error(error), { expose: true }));
      pump();
    });
    w.on('error', (e) => { console.error('solver thread', e); w.busy = false; pump(); });
    w.unref();
    return w;
  });
}
function pump() {
  for (const w of workers) {
    if (w.busy || !queue.length) continue;
    const job = queue.shift(); w.busy = true; w.postMessage(job);
  }
}

// task: { kind?: 'compare', design, transient?, detail?, probes? } → the worker's value (server/report.js)
export function run(task) {
  if (!workers) start();
  const id = ++seq;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); queue.push({ ...task, id }); pump(); });
}
export const poolSize = () => SIZE;

// A lane through the pool: run() with at most n of this lane's tasks in flight, the rest waiting their turn. For work
// that is many solves and no hurry (the optimizer, server/optimize.js: two at a time), so it leaves the machine cool
// while every other tool keeps the whole pool.
export function lane(n, work = run) {
  const waiting = [];
  let active = 0;
  const next = () => {
    if (active >= n || !waiting.length) return;
    const { task, resolve, reject } = waiting.shift();
    active++;
    work(task).then(resolve, reject).finally(() => { active--; next(); });
  };
  return (task) => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); next(); });
}
