// Exercise the CFD store against the job and field responses it receives while a two-run solve is open.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { initPart, run, setLayers, setSetup, show, usePart } from '../src/state/part.js';

function volume() {
  const bytes = Buffer.alloc(40);
  bytes.write('VOL1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(1, 8);
  bytes.writeUInt32LE(1, 12);
  bytes.writeUInt16LE(0x4000, 22); // Air rises 2 °C.
  bytes.writeUInt16LE(0x5400, 30); // Solid rises 64 °C.
  bytes[37] = 255;
  return bytes;
}

test('polling shows the finished draft and replaces it with standard when its fields arrive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {} } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  });
  const part = { id: 'sample', closed: true, bounds: { lo: [0, 0, 0], hi: [40, 20, 10] } };
  const setup = { part: 'sample', flow: '+x', up: '+z', mount: 'floor', U: 3, W: 10, fidelity: 'standard' };
  const job = { id: 'part-job', setup, part, plan: {}, status: 'queued', runs: [] };
  const running = (fidelity, prior = []) => ({ ...job, status: 'running', progress: { fidelity, stage: 'solving' },
    runs: [...prior, { fidelity, status: 'running', view: false }] });
  const finished = (fidelity) => ({ fidelity, status: 'done', view: true, numbers: { Tmax: 10 } });
  const draft = finished('draft'), standard = finished('standard');
  const polls = [running('draft'), { ...running('draft'), runs: [draft] }, running('standard', [draft]),
    { ...job, status: 'done', runs: [draft, standard] }];
  const replies = {
    draft: { Tin: 20, mount: 'floor', box: { lo: [-60, -20, -4.75], hi: [100, 20, 10] },
      surface: { T: { min: 28, max: 36 } }, volume: { speed: { max: 4 }, p: { min: -3, max: 2 } } },
    standard: { Tin: 21, mount: 'floor', box: { lo: [-60, -20, -4.5], hi: [100, 20, 10] },
      surface: { T: { min: 29, max: 38 } }, volume: { speed: { max: 5 }, p: { min: -1, max: 2 } } },
  };
  const finer = Promise.withResolvers(), requests = [], shown = [];
  t.after(usePart.subscribe((next, prev) => { if (next.shown !== prev.shown) shown.push(next.shown?.fidelity); }));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = url.replace(/^\/api\/cfd/, '');
    if (route === '/parts/sample') return Response.json(part);
    if (route === '/plan') return Response.json({});
    if (route === '/part-jobs/latest') return Response.json(null);
    if (route === '/part-jobs') {
      assert.deepEqual(JSON.parse(options.body), { setup });
      return Response.json(job);
    }
    if (route === '/part-jobs/part-job') {
      assert.equal(options.cache, 'no-store');
      return Response.json(polls.shift());
    }
    const [, fidelity, file] = /^\/part-jobs\/part-job\/view\/(draft|standard)\/(.+)$/.exec(route);
    requests.push(`${fidelity}/${file}`);
    if (fidelity === 'standard') await finer.promise;
    return file === 'view.json' ? Response.json(replies[fidelity]) : new Response(file === 'volume.bin' ? volume() : new Uint8Array(0));
  });
  const state = usePart.getState;
  const poll = async () => { t.mock.timers.tick(1500); await setImmediate(); };

  await initPart();
  setSetup({ fidelity: 'standard' });
  await run();
  assert.equal(state().job.status, 'queued');
  assert.deepEqual(state().layers.ranges, { T: null, air: null, speed: null, p: null });
  await poll();
  assert.equal(state().job.progress.fidelity, 'draft');
  assert.equal(state().view, null);
  assert.equal(requests.length, 0);

  await poll();
  assert.deepEqual(state().shown, { job: job.id, fidelity: 'draft' });
  assert.deepEqual(state().view.json.box, replies.draft.box);
  assert.deepEqual(state().view.ranges, { T: [28, 36], air: [20, 22], speed: [0, 4], p: [-3, 3] });
  setLayers({ ranges: { air: [20, 24] } });

  await poll();
  assert.equal(state().job.progress.fidelity, 'standard');
  assert.equal(state().shown.fidelity, 'draft');
  assert.equal(requests.length, 4);

  await poll();
  assert.equal(state().job.status, 'done');
  assert.equal(state().viewLoading, true);
  assert.equal(state().shown.fidelity, 'draft');
  finer.resolve();
  await setImmediate();
  assert.deepEqual(shown, ['draft', 'standard']);
  assert.deepEqual(state().view.json.box, replies.standard.box);
  assert.deepEqual(state().view.ranges, { T: [29, 38], air: [21, 23], speed: [0, 5], p: [-2, 2] });
  assert.deepEqual(state().layers.ranges.air, [20, 24]);
  assert.equal(state().viewLoading, false);
  assert.equal(requests.length, 8);
  assert.equal(polls.length, 0);

  show(null);
  assert.equal(state().view, null);
  assert.deepEqual(state().setup, setup);
});
