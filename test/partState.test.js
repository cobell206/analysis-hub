// Exercise the CFD store's setup, job polling, and field selection for heat and drag.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { placement } from '../src/lib/cfd/placement.js';
import { KINDS } from '../src/state/kinds.js';
import { canShowResult, DEFAULT_SETUP, initPart, openFile, resultForTiles, run, setLayers, setSetup, show, usePart } from '../src/state/part.js';
import { openCalculation, saveNew, saveOpen, startNew, unsaved, useProjects } from '../src/state/projects.js';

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
      surface: { T: { min: 28, max: 36 } }, volume: { T: { min: 20, max: 84 }, speed: { max: 4 }, p: { min: -3, max: 2 } } },
    standard: { Tin: 21, mount: 'floor', box: { lo: [-60, -20, -4.5], hi: [100, 20, 10] },
      surface: { T: { min: 29, max: 38 } }, volume: { T: { min: 21, max: 85 }, speed: { max: 5 }, p: { min: -1, max: 2 } } },
  };
  const finer = Promise.withResolvers(), requests = [], shown = [];
  t.after(usePart.subscribe((next, prev) => { if (next.shown !== prev.shown) shown.push(next.shown?.fidelity); }));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = url.replace(/^\/api\/cfd/, '');
    if (route === '/parts/sample') return Response.json(part);
    if (route === '/parts?name=new.stl') return Response.json({ ...part, id: 'new' });
    if (route === '/plan') return Response.json({});
    if (route === '/part-jobs/latest') return Response.json(null);
    if (route === '/part-jobs') {
      assert.deepEqual(JSON.parse(options.body), { setup: { ...setup, physics: 'heat' } });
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
  assert.deepEqual(state().setup, { ...setup, physics: 'heat' });

  show('standard');
  await setImmediate();
  assert.ok(state().view);
  await openFile(new File(['solid new'], 'new.stl'));
  assert.equal(state().setup.part, 'new');
  assert.equal(state().setup.physics, 'heat');
  assert.equal(state().job.id, job.id);
  assert.equal(resultForTiles(state()).state, 'empty');
  assert.equal(canShowResult(state()), false);
  assert.equal(state().view, null);
  show('standard');
  await setImmediate();
  assert.equal(state().shown, null);
  assert.equal(state().view, null);
  assert.equal(state().viewLoading, false);
});

test('restoring a drag job selects drag, and switching physics drops its result and resets duct margins', async (t) => {
  const { initPart, openFile, setLayers, setSetup, show, usePart } = await import('../src/state/part.js?drag');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const part = { id: 'body', closed: true, bounds: { lo: [0, 0, 0], hi: [1000, 389, 338] } };
  const setup = { part: part.id, physics: 'drag', flow: '+x', up: '+z', mount: 'floor', U: 41.5, fidelity: 'standard',
    margins: { up: 1500 } };
  const saved = { ...setup, physics: 'heat', U: 3, W: 10, margins: { up: 500 } };
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true,
    value: { getItem: () => JSON.stringify(saved), setItem() {} } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  });
  const place = placement(part.bounds, setup);
  const job = { id: 'drag-job', setup, part, status: 'done', plan: { place },
    runs: ['draft', 'standard'].map((fidelity) => ({ fidelity, status: 'done', view: true })) };
  const view = { physics: 'drag', Tin: 20, mount: setup.mount, box: place.box,
    focus: { lo: [-1100, -486.25, -168], hi: [2500, 486.25, 461.75] },
    surface: { field: 'cp', cp: { min: -2, max: 1 } }, volume: { speed: { max: 50 }, p: { min: -80, max: 20 } } };
  const draft = Promise.withResolvers(), requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = url.replace(/^\/api\/cfd/, '');
    if (route === '/parts/sample') return Response.json({ id: 'sample' });
    if (route === '/parts?name=new.stl') return Response.json({ ...part, id: 'new' });
    if (route === '/part-jobs/latest') return Response.json(job);
    if (route === '/plan') {
      const { setup: input } = JSON.parse(options.body);
      return Response.json({ physics: input.physics, place: placement(part.bounds, input) });
    }
    const [, fidelity, file] = /^\/part-jobs\/drag-job\/view\/(draft|standard)\/(.+)$/.exec(route);
    requests.push(`${fidelity}/${file}`);
    if (fidelity === 'draft') await draft.promise;
    return file === 'view.json' ? Response.json(view) : new Response(file === 'volume.bin' ? volume() : new Uint8Array(0));
  });
  const state = usePart.getState;

  await initPart();
  await setImmediate();
  assert.equal(state().setup.physics, 'drag');
  assert.equal(state().setup.U, 41.5);
  assert.deepEqual(state().setup.margins, { up: 1500 });
  assert.deepEqual(state().shown, { job: job.id, fidelity: 'standard' });
  assert.deepEqual(state().view.json.focus, view.focus);
  assert.equal(state().layers.surface, true);
  assert.equal(state().layers.streamlines, true);
  assert.equal(state().layers.streamColour, 'speed');
  assert.equal(state().layers.sectionField, 'speed');
  assert.equal(state().layers.hotspot, false);
  assert.deepEqual(state().layers.ranges, state().view.ranges);
  assert.deepEqual(Object.keys(state().layers.ranges).sort(), ['cp', 'p', 'speed']);
  assert.deepEqual(state().layers.ranges.cp, [-1, 1]);
  assert.deepEqual(state().layers.ranges.speed, [0, 50]);
  assert.deepEqual(state().layers.ranges.p, [-80, 20]);
  setLayers({ ranges: { cp: [-0.5, 0.5] } });
  show(null);
  show('standard');
  await setImmediate();
  assert.deepEqual(state().layers.ranges.cp, [-0.5, 0.5]);

  show('draft');
  assert.equal(state().viewLoading, true);
  setSetup({ physics: 'heat' });
  draft.resolve();
  await setImmediate();
  assert.equal(state().shown, null);
  assert.equal(state().view, null);
  assert.equal(state().viewLoading, false);
  assert.equal(state().setup.margins, undefined);
  assert.equal(state().layers.hotspot, true);
  assert.deepEqual(state().layers.ranges, { T: null, air: null, speed: null, p: null });
  show('standard');
  assert.equal(state().viewLoading, false);
  assert.equal(requests.length, 8);
  t.mock.timers.tick(300);
  await setImmediate();
  assert.deepEqual(state().plan.place.margins, { up: 1000, down: 2000, side: 195, top: 169 });

  setSetup({ margins: { top: 250 } });
  setSetup({ physics: 'drag' });
  await openFile(new File(['solid new'], 'new.stl'));
  assert.equal(state().setup.physics, 'drag');
  assert.equal(state().setup.part, 'new');
  t.mock.timers.tick(300);
  await setImmediate();
  assert.deepEqual(state().plan.place.margins, { up: 2334, down: 4668, side: 2000, top: 2000 });
  assert.equal(state().plan.place.box.hi[0] - state().plan.place.box.lo[0], 8002);
});

test('result tiles retain the shown mesh through a rerun until its first mesh finishes', async (t) => {
  const { loadSetup, openRun, resultForTiles, run, setSetup, usePart } = await import('../src/state/part.js?readout');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const part = { id: 'body', closed: true };
  const setup = { ...DEFAULT_SETUP, part: part.id, fidelity: 'standard' };
  const mesh = (fidelity, Tmax) => ({ fidelity, status: 'done', numbers: { Tmax } });
  const draft = mesh('draft', 25);
  const last = { id: 'older', part, setup, status: 'done', runs: [draft, mesh('standard', 24)] };
  const next = { id: 'newer', part, setup: { ...setup, U: 5 }, status: 'queued', runs: [] };
  const firstSubmission = Promise.withResolvers();
  let submitted = 0, polled = next;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/api/cfd/parts/body') return Response.json(part);
    if (url === '/api/cfd/parts/other') return Response.json({ ...part, id: 'other' });
    if (url === '/api/cfd/part-jobs/older') return Response.json(last);
    if (url === '/api/cfd/part-jobs') {
      submitted++;
      if (submitted === 1) return firstSubmission.promise;
      return Response.json(submitted === 2 ? next : { ...next, id: 'later' });
    }
    if (url === '/api/cfd/part-jobs/newer') return Response.json(polled);
    if (url === '/api/cfd/plan') return Response.json({});
    assert.fail(url);
  });
  const state = usePart.getState;
  const tiles = () => resultForTiles(state());
  const poll = async () => { t.mock.timers.tick(1500); await setImmediate(); };

  assert.equal(state().uploading, true);
  await loadSetup(setup);
  assert.equal(tiles().state, 'empty');
  const loading = run();
  assert.equal(tiles().state, 'loading');
  firstSubmission.resolve(Response.json({ ...next, status: 'cancelled' }));
  await loading;
  assert.equal(tiles().state, 'empty');

  await openRun(last.id);
  setSetup({ U: 5 });
  usePart.setState({ shown: { job: last.id, fidelity: 'draft' } });
  assert.deepEqual(tiles().run, draft);
  const rerun = run();
  assert.equal(state().job.id, null);
  assert.equal(tiles().state, 'stale');
  assert.equal(tiles().job.setup.U, setup.U);
  assert.deepEqual(tiles().run, draft);
  await rerun;
  assert.equal(tiles().state, 'stale');

  const newer = mesh('draft', 20);
  polled = { ...next, status: 'running', runs: [newer] };
  await poll();
  assert.deepEqual(tiles().run, newer);
  assert.equal(tiles().state, undefined);
  assert.equal(state().lastResult, null);
  polled = { ...polled, status: 'done' };
  await poll();

  await run();
  assert.equal(tiles().state, 'stale');
  setSetup({ physics: 'drag' });
  assert.equal(state().lastResult, null);
  assert.equal(tiles().state, 'empty');
  assert.equal(tiles().physics, 'drag');
  await openRun(last.id);
  setSetup({ physics: 'heat' });
  await run();
  assert.equal(tiles().state, 'stale');
  await loadSetup({ ...setup, part: 'other' });
  assert.equal(state().lastResult, null);
  assert.equal(tiles().state, 'empty');
});

for (const status of ['failed', 'cancelled']) {
  test(`a ${status} rerun restores the previous readout and keeps its run heading`, async (t) => {
    const { cancel, loadSetup, openRun, resultForTiles, run, setSetup, usePart } = await import(`../src/state/part.js?${status}`);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const part = { id: 'body', closed: true }, setup = { ...DEFAULT_SETUP, part: part.id };
    const draft = { fidelity: 'draft', status: 'done', numbers: { Tmax: 25 } };
    const last = { id: 'older', part, setup, status: 'done', runs: [draft] };
    const next = { id: 'newer', part, setup: { ...setup, U: 5 }, status: 'queued', runs: [] };
    let polled = { ...next, status: 'running' };
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url === '/api/cfd/parts/body') return Response.json(part);
      if (url === '/api/cfd/part-jobs/older') return Response.json(last);
      if (url === '/api/cfd/part-jobs') return Response.json(next);
      if (url === '/api/cfd/part-jobs/newer') return Response.json(polled);
      if (url === '/api/cfd/part-jobs/newer/cancel') return Response.json({ ...next, status: 'cancelled' });
      if (url === '/api/cfd/plan') return Response.json({});
      assert.fail(url);
    });
    const state = usePart.getState, tiles = () => resultForTiles(state());
    const poll = async () => { t.mock.timers.tick(1500); await setImmediate(); };

    await loadSetup(setup);
    await openRun(last.id);
    setSetup({ U: 5 });
    assert.equal(tiles().state, undefined);
    await run();
    assert.equal(tiles().state, 'stale');
    assert.equal(tiles().busy, true);
    await poll();
    assert.equal(state().job.status, 'running');
    assert.equal(tiles().state, 'stale');

    if (status === 'cancelled') await cancel();
    else {
      polled = { ...next, status };
      await poll();
    }
    assert.equal(state().job.status, status);
    assert.equal(tiles().state, undefined);
    assert.equal(tiles().busy, false);
    assert.equal(tiles().setupChanged, true);
    assert.deepEqual(tiles().job.setup, setup);
    assert.deepEqual(tiles().run, draft);
  });
}

test('a rejected submission restores the selected Draft mesh and its view', async (t) => {
  const { loadSetup, openRun, resultForTiles, run, show, usePart } = await import('../src/state/part.js?rejected');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const part = { id: 'body', closed: true }, setup = { ...DEFAULT_SETUP, part: part.id, fidelity: 'standard' };
  const draft = { fidelity: 'draft', status: 'done', numbers: { Tmax: 25 }, view: true };
  const standard = { ...draft, fidelity: 'standard', numbers: { Tmax: 24 } };
  const job = { id: 'finished', part, setup, status: 'done', runs: [draft, standard] };
  const submission = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/api/cfd/parts/body') return Response.json(part);
    if (url === '/api/cfd/part-jobs/finished') return Response.json(job);
    if (url === '/api/cfd/part-jobs') return submission.promise;
    const match = /\/view\/(draft|standard)\/(.+)$/.exec(url);
    if (match?.[2] === 'view.json') return Response.json({ Tin: match[1] === 'draft' ? 20 : 21,
      volume: { speed: { max: 4 }, p: { min: -3, max: 2 } } });
    if (match) return new Response(match[2] === 'volume.bin' ? volume() : new Uint8Array());
    assert.fail(url);
  });
  const state = usePart.getState, tiles = () => resultForTiles(state());

  await loadSetup(setup);
  await openRun(job.id);
  await setImmediate();
  assert.equal(state().shown.fidelity, 'standard');
  show('draft');
  await setImmediate();
  const { shown, view } = state();
  assert.deepEqual(shown, { job: job.id, fidelity: 'draft' });
  assert.equal(view.json.Tin, 20);

  const rerun = run();
  assert.equal(state().view, null);
  assert.deepEqual(tiles().run, draft);
  submission.resolve(Response.json({ error: 'Submission refused.' }, { status: 400 }));
  await rerun;
  assert.deepEqual(state().job, job);
  assert.deepEqual(state().shown, shown);
  assert.equal(state().view, view);
  assert.equal(state().viewLoading, false);
  assert.equal(state().error, 'Submission refused.');
  assert.equal(tiles().state, undefined);
  assert.deepEqual(tiles().run, draft);
});

test('a saved calculation submits its id and refreshes runs even while an older job is selected', async (t) => {
  const { loadSetup, openRun, run, usePart } = await import('../src/state/part.js?runs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  useProjects.setState({ open: { cfd: { id: 'duct' } }, cfdRuns: [] });
  t.after(() => useProjects.setState({ open: {}, cfdRuns: [] }));
  const part = { id: 'current', closed: true }, setup = { ...DEFAULT_SETUP, part: part.id };
  const previousPart = { id: 'older-part', closed: true };
  const previous = { id: 'older', part: previousPart, setup: { ...setup, part: previousPart.id, U: 2 }, status: 'done', runs: [] };
  const job = { id: 'newer', part, setup, status: 'queued', runs: [] };
  let status = 'queued';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/cfd/parts/current') return Response.json(part);
    if (url === '/api/cfd/plan') return Response.json({});
    if (url === '/api/cfd/part-jobs') {
      assert.deepEqual(JSON.parse(options.body), { setup, calculation: 'duct' });
      return Response.json(job);
    }
    if (url === '/api/cfd/part-jobs/older') return Response.json(previous);
    if (url === '/api/cfd/part-jobs/newer') return Response.json({ ...job, status });
    if (url === '/api/calculations/duct') return Response.json({ runs: [{ id: job.id, status }, { id: previous.id, status: 'done' }] });
    if (url === '/api/cfd/part-jobs/missing') return new Response(null, { status: 404 });
    assert.fail(url);
  });

  await loadSetup(setup);
  await run();
  assert.equal(useProjects.getState().cfdRuns[0].status, 'queued');
  // an older run is shown again without replacing the set-up being edited
  await openRun(previous.id);
  assert.deepEqual(usePart.getState().job, previous);
  assert.deepEqual(usePart.getState().part, part);
  assert.deepEqual(usePart.getState().setup, setup);

  status = 'running';
  t.mock.timers.tick(1500);
  await setImmediate();
  assert.equal(useProjects.getState().cfdRuns[0].status, 'running');
  status = 'done';
  t.mock.timers.tick(1500);
  await setImmediate();
  assert.equal(useProjects.getState().cfdRuns[0].status, 'done');
  assert.equal(usePart.getState().job.id, previous.id);
  await openRun('missing');
  assert.equal(usePart.getState().error, 'Run no longer stored.');
});

test('a save made while a run is being submitted attaches the run once it has an id', async (t) => {
  const { attachRun, loadSetup, run } = await import('../src/state/part.js?attach');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const part = { id: 'current', closed: true }, setup = { ...DEFAULT_SETUP, part: part.id };
  const job = { id: 'fresh', part, setup, status: 'queued', runs: [] }, attached = [];
  let submit;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/cfd/parts/current') return Response.json(part);
    if (url === '/api/cfd/part-jobs') return new Promise((resolve) => { submit = () => resolve(Response.json(job)); });
    if (url === '/api/cfd/part-jobs/fresh/calculation') { attached.push(JSON.parse(options.body)); return Response.json(job); }
    assert.fail(url);
  });
  await loadSetup(setup);
  const running = run(), saving = attachRun('duct');
  await setImmediate();
  assert.deepEqual(attached, []);
  submit();
  await Promise.all([running, saving]);
  assert.deepEqual(attached, [{ calculation: 'duct' }]);
});

test('a reload keeps the open calculation\'s edited set-up and shows its newest run', async (t) => {
  const edited = { ...DEFAULT_SETUP, part: 'cad', physics: 'drag', U: 9 }, writes = [];
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => key === 'analysis-cfd-setup' ? JSON.stringify(edited) : null, setItem: (key, value) => writes.push([key, value]) } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  useProjects.setState({ open: { cfd: { id: 'duct' } }, cfdRuns: [] });
  t.after(() => useProjects.setState({ open: {}, cfdRuns: [] }));
  const part = { id: 'cad', closed: true }, job = { id: 'ran', part, setup: { ...edited, U: 3 }, status: 'done', runs: [] };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/api/cfd/parts/cad') return Response.json(part);
    if (url === '/api/calculations/duct') return Response.json({ runs: [{ id: 'ran', status: 'done' }] });
    if (url === '/api/cfd/part-jobs/ran') return Response.json(job);
    assert.fail(url);
  });
  const { initPart, usePart } = await import('../src/state/part.js?reload');
  await initPart();
  assert.deepEqual(usePart.getState().setup, edited);
  assert.deepEqual(usePart.getState().job, job);
  assert.ok(writes.every(([key, value]) => key !== 'analysis-cfd-setup' || JSON.parse(value).U === 9));
});

test('Projects opens the saved CFD setup and newest run, then resets to a blank sample', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = { location: { pathname: '/projects' }, history: { pushState(_data, _unused, path) { window.location.pathname = path; } }, scrollTo() {} };
  globalThis.window = window;
  t.after(() => { delete globalThis.window; useProjects.setState({ open: {}, cfdRuns: [] }); });
  const part = { id: 'saved-part', closed: true }, sample = { id: 'sample', closed: true };
  const inputs = { ...DEFAULT_SETUP, part: part.id, U: 7 };
  const newest = { id: 'newest', part: sample, setup: { ...DEFAULT_SETUP, physics: 'drag' }, status: 'done',
    runs: [{ fidelity: 'draft', status: 'done', numbers: { cd: 0.347 }, view: true }] };
  let calculation = { id: 'duct', name: 'Duct', kind: 'cfd', project: { id: 'project', name: 'Project' }, version: 1,
    inputs, runs: [{ id: newest.id }, { id: 'older' }] };
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    routes.push(url);
    if (url === '/api/calculations/duct' && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.deepEqual(body, { inputs: { ...inputs, W: 20 }, results: null, version: 1 });
      calculation = { ...calculation, ...body, version: 2 };
    }
    if (url === '/api/calculations/duct') return Response.json(calculation);
    if (url === '/api/cfd/parts/saved-part') return Response.json(part);
    if (url === '/api/cfd/parts/sample') return Response.json(sample);
    if (url === '/api/cfd/part-jobs/newest') return Response.json(newest);
    if (url === '/api/cfd/part-jobs/newest/view/draft/view.json') {
      return Response.json({ physics: 'drag', volume: { speed: { max: 12 }, p: { min: -3, max: 3 } } });
    }
    if (url === '/api/cfd/part-jobs/newest/view/draft/volume.bin') return new Response(volume());
    if (/\/view\/draft\/(surface|streamlines)\.bin$/.test(url)) return new Response(new Uint8Array());
    if (url === '/api/projects/project/calculations') {
      const body = JSON.parse(options.body);
      assert.deepEqual(body, { kind: 'cfd', name: 'Sample', inputs: DEFAULT_SETUP, results: null });
      return Response.json({ ...calculation, ...body, id: 'fresh', version: 1, runs: [] });
    }
    if (url === '/api/calculations/fresh') return Response.json({ runs: [] });
    assert.fail(url);
  });

  await openCalculation('duct');
  await initPart();
  await setImmediate();
  assert.equal(window.location.pathname, '/cfd');
  assert.deepEqual(usePart.getState().setup, inputs);
  assert.deepEqual(usePart.getState().part, part);
  assert.equal(usePart.getState().job.id, newest.id);
  assert.deepEqual(usePart.getState().shown, { job: newest.id, fidelity: 'draft' });
  assert.equal(usePart.getState().view.json.physics, 'drag');
  assert.deepEqual(useProjects.getState().cfdRuns, calculation.runs);
  assert.equal(unsaved('cfd'), false);
  assert.ok(!routes.includes('/api/cfd/part-jobs/latest'));

  setSetup({ W: 20 });
  assert.equal(unsaved('cfd'), true);
  await saveOpen('cfd');
  assert.equal(unsaved('cfd'), false);
  assert.equal(routes.filter((url) => url === '/api/calculations/duct').length, 3);

  startNew('cfd');
  await setImmediate();
  assert.equal(usePart.getState().job, null);
  assert.equal(usePart.getState().shown, null);
  assert.deepEqual(usePart.getState().part, sample);
  assert.deepEqual(usePart.getState().setup, DEFAULT_SETUP);
  assert.deepEqual(useProjects.getState().cfdRuns, []);
  assert.equal(unsaved('cfd'), false);
  await saveNew('cfd', 'project', 'Sample');
  assert.equal(useProjects.getState().open.cfd.id, 'fresh');
  assert.ok(routes.includes('/api/calculations/fresh'));
});

test('loading a saved setup supersedes a pending latest-job lookup and reports missing CAD', async (t) => {
  const { initPart, loadSetup, usePart } = await import('../src/state/part.js?saved');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const latest = Promise.withResolvers(), sample = { id: 'sample' }, kept = { id: 'kept' };
  const replacement = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/api/cfd/part-jobs/latest') return latest.promise;
    if (url === '/api/cfd/parts/sample') return Response.json(sample);
    if (url === '/api/cfd/parts/kept') return replacement.promise;
    if (url === '/api/cfd/parts/missing') return new Response(null, { status: 404 });
    assert.fail(url);
  });
  const initializing = initPart();
  const setup = { ...DEFAULT_SETUP, part: kept.id };
  const loading = loadSetup(setup);
  latest.resolve(Response.json({ id: 'latest', part: sample, setup: DEFAULT_SETUP, status: 'done', runs: [] }));
  await initializing;
  assert.equal(usePart.getState().uploading, true);
  replacement.resolve(Response.json(kept));
  await loading;
  assert.equal(usePart.getState().uploading, false);
  assert.deepEqual(usePart.getState().setup, setup);
  assert.deepEqual(usePart.getState().part, kept);
  assert.equal(usePart.getState().job, null);
  await loadSetup({ ...setup, part: 'missing' });
  assert.equal(usePart.getState().part, null);
  assert.equal(usePart.getState().uploading, false);
  assert.equal(usePart.getState().partError, 'CAD part no longer stored.');
});

test('opening a saved run clears loading when it supersedes initialization', async (t) => {
  const { initPart, openRun, usePart } = await import('../src/state/part.js?interrupted');
  const setup = { ...DEFAULT_SETUP, part: 'cad' }, part = { id: setup.part };
  const job = { id: 'saved', setup, part, status: 'done', runs: [] };
  const loading = Promise.withResolvers();
  useProjects.setState({ open: { cfd: { id: 'duct' } }, cfdRuns: [{ id: job.id }] });
  t.after(() => useProjects.setState({ open: {}, cfdRuns: [] }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/api/cfd/parts/cad') return loading.promise;
    if (url === '/api/cfd/part-jobs/saved') return Response.json(job);
    assert.fail(url);
  });
  usePart.setState({ setup });

  const initializing = initPart();
  assert.equal(usePart.getState().uploading, true);
  await openRun(job.id);
  loading.resolve(Response.json(part));
  await initializing;
  assert.equal(usePart.getState().uploading, false);
  assert.deepEqual(usePart.getState().job, job);
});

test('CFD headlines use the finest finished mesh and only the current setup', (t) => {
  const before = usePart.getState();
  t.after(() => usePart.setState(before, true));
  const { results, headline } = KINDS.cfd;
  const heat = { ...DEFAULT_SETUP, fidelity: 'fine' };
  const run = (fidelity, numbers) => ({ fidelity, status: 'done', numbers });
  const heatRuns = [run('standard', { R: 4, Tmax: 40 }), run('fine', { R: 3.02, Tmax: 30.2 })];
  usePart.setState({ setup: heat, job: { id: 'heat', setup: { ...heat }, runs: heatRuns }, shown: { job: 'heat', fidelity: 'standard' } });
  assert.deepEqual(results(), { physics: 'heat', R: 3.02, Tmax: 30.2 });
  assert.equal(headline(results()), '3.02 K/W · 30.2 K');
  usePart.setState({ setup: { ...heat, U: 12 } });
  assert.equal(results(), null);

  const drag = { ...DEFAULT_SETUP, physics: 'drag', fidelity: 'standard' };
  usePart.setState({ setup: drag, job: { setup: drag, runs: [run('draft', { cd: 0.347, drag: 37.5 }), { fidelity: 'standard', status: 'failed' }] } });
  assert.deepEqual(results(), { physics: 'drag', cd: 0.347, drag: 37.5 });
  assert.equal(headline(results()), 'Cd 0.347 · 37.5 N');
  usePart.setState({ job: { setup: drag, runs: [] } });
  assert.equal(results(), null);
});
