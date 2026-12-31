// The FEA queue with the solver stood in for: order, cancelling, restarts, the plain errors and what a result may claim.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { withCfdLock } from '../server/cfd/lock.js';
import { createFeaJobs } from '../server/fea/jobs.js';
import { createFeaParts } from '../server/fea/parts.js';
import { openDb } from '../server/pg.js';
import { createStore } from '../server/store.js';
import { createWorkspace } from '../server/workspace.js';
import { readSurface } from '../src/lib/fea/surface.js';
import { describeCube, setupFor, solvedCube, STEP } from './fixtures/feaCube.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(read) {
  for (const end = Date.now() + 5000; ;) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < end, 'timed out');
    await tick();
  }
}
const status = (jobs, id, wanted) => until(async () => { const j = await jobs.get(id); return j.status === wanted && j; });

async function fixture(t, solve) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fea-jobs-'));
  const db = await openDb(), workspace = createWorkspace(db), store = createStore(db).of('local');
  t.after(async () => { await workspace.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const [org] = await workspace.enter('local', 'Local');
  const project = await workspace.createProject('local', org.id, { name: 'FEA' });
  const parts = createFeaParts(root, { describe: describeCube }), part = await parts.add('cube.step', STEP);
  const runs = { put: (calculation, run) => workspace.putRun('local', calculation, run) };
  const start = (solver = solve) => createFeaJobs(root, store, { parts, runs, solve: solver });
  const calculation = () => workspace.createCalculation('local', project.id, { kind: 'fea', name: `Study ${Math.random()}`, inputs: setupFor(part.id) });
  return { root, store, workspace, parts, part, setup: setupFor(part.id), start, jobs: start(), calculation };
}

// A solver that waits at each call until it is let go, and stops when it is cancelled.
function gate(answer = solvedCube) {
  const calls = [];
  const solve = (dir, request, { signal, onProgress }) => new Promise((resolve, reject) => {
    onProgress('Meshing');
    signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true });
    calls.push({ dir, request, onProgress, finish: () => resolve(answer(request)), fail: (message) => reject(Error(message)) });
  });
  return { calls, solve };
}

test('jobs solve one at a time in order, and each can be cancelled as it waits, runs or is over', async (t) => {
  const { calls, solve } = gate(), { jobs, setup, part, root } = await fixture(t, solve);
  const [a, b, c] = [await jobs.submit(setup), await jobs.submit(setup), await jobs.submit(setup)];
  await until(() => calls.length);
  assert.deepEqual([(await jobs.get(a.id)).stage, (await jobs.get(a.id)).position], ['Meshing, mesh 1 of 2', null]);
  assert.deepEqual([b.status, b.position, b.stage], ['queued', 1, 'Waiting for the job ahead']);
  assert.deepEqual([c.position, c.stage, c.seconds], [2, 'Waiting for 2 jobs ahead', null]);
  assert.deepEqual(jobs.partsInUse(), [part.id, part.id, part.id]);
  assert.equal((await jobs.latest()).id, c.id);

  const gone = await jobs.cancel(b.id);
  assert.deepEqual([gone.status, gone.position, Boolean(gone.finished)], ['cancelled', null, true]);
  assert.equal((await jobs.get(c.id)).position, 1);
  assert.ok(fs.existsSync(path.join(calls[0].dir, 'source.step')));
  calls[0].onProgress(' STEP            1');
  assert.equal((await jobs.get(a.id)).stage, 'Solving, mesh 1 of 2');
  calls[0].finish();
  await until(() => calls.length === 2);
  assert.equal(calls[1].request.mesh.size, setup.mesh.size / 1.5);
  calls[1].finish();
  const done = await status(jobs, a.id, 'done');
  assert.ok(done.result.checked && done.surface && done.seconds >= 0 && done.stage === '');
  assert.deepEqual([(await jobs.cancel(a.id)).status, (await jobs.cancel(b.id)).status], ['done', 'cancelled']);
  assert.ok(!fs.existsSync(path.join(calls[0].dir, 'source.step')), 'the copy of the part is removed');

  await until(() => calls.length === 3);
  assert.equal((await jobs.cancel(c.id)).status, 'cancelled');
  assert.equal((await jobs.get(c.id)).error, null);
  assert.deepEqual(jobs.partsInUse(), []);
  assert.deepEqual(fs.readdirSync(path.join(root, 'cfd', 'runs', 'fea', 'jobs')), [a.id], 'a cancelled job leaves no files');
  await assert.rejects(jobs.cancel('00000000'), (e) => e.status === 404);
});

test('a job waits for a CFD run, and a CFD run for a job', async (t) => {
  const { calls, solve } = gate(), { jobs, setup } = await fixture(t, solve), order = [];
  let endCfd;
  const cfd = withCfdLock(() => new Promise((resolve) => { endCfd = resolve; }));
  const j = await jobs.submit(setup);
  await tick();
  assert.deepEqual([j.status, j.position, j.stage, calls.length], ['queued', 1, 'Waiting for a CFD run to finish', 0]);
  const next = withCfdLock(async () => { order.push('cfd'); });
  endCfd(); await cfd;
  await until(() => calls.length);
  assert.deepEqual(order, []);
  await jobs.cancel(j.id); await next;
  assert.deepEqual(order, ['cfd']);
});

test('each way a solve fails is a sentence saying what to do', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const { calls, solve } = gate(), { jobs, setup } = await fixture(t, solve);
  const cases = [
    ['solver unavailable', /^Docker is not running\. Start Docker Desktop/],
    ['missing solver image', /Build it with: sh fea\/calculix\/build\.sh$/],
    ['out of memory', /ran out of memory\. Use a larger mesh size/],
    ['the solve passed its time limit: use a coarser mesh', /limit of 15 minutes\. Use a larger mesh size/],
    ['unsupported part (free to move)', /free to move.*Hold another face/],
    ['meshing failed', /could not be meshed at this size/],
    ['reactions do not balance the loads', /did not balance the loads.*thrown away/],
    ['missing solver results', /^The solve could not finish/],
  ];
  for (const [i, [message, sentence]] of cases.entries()) {
    const { id } = await jobs.submit(setup);
    (await until(() => calls[i])).fail(message);
    const j = await status(jobs, id, 'failed');
    assert.match(j.error, sentence);
    assert.deepEqual([j.result, j.surface], [null, false]);
  }
  assert.equal(error.mock.callCount(), cases.length);
});

test('when only the finer mesh fails the numbers stand, unconfirmed and with no factor', async (t) => {
  const { calls, solve } = gate(), { jobs, setup } = await fixture(t, solve);
  const { id } = await jobs.submit(setup);
  (await until(() => calls[0])).finish();
  (await until(() => calls[1])).fail('out of memory');
  const { result } = await status(jobs, id, 'done'), [step] = result.cases;
  assert.deepEqual([result.checked, result.mesh.size, step.peak.stress, step.peak.settled, step.factor, step.governing], [false, 2, 50, false, null, null]);
  assert.match(result.notes[0], /finer mesh.*did not finish: The solve ran out of memory/);
  assert.match(step.notes.join(' '), /comes from one mesh only, so it is not confirmed\. There is no factor/);
});

test('a factor is given only for a stress a finer mesh confirmed, away from corners and supports', async (t) => {
  let answers;
  const solve = async (dir, request) => solvedCube(request, [answers[request.mesh.size === 2 ? 0 : 1]]);
  const { jobs, setup } = await fixture(t, solve);
  const study = async (coarse, fine, change = {}) => {
    answers = [coarse, fine];
    const { id } = await jobs.submit({ ...setup, ...change });
    const j = await status(jobs, id, 'done');
    return { ...j.result.cases[0], text: j.result.cases[0].notes.join(' '), result: j.result };
  };
  const settled = await study([{ stress: 100 }], [{ stress: 102 }]);
  assert.deepEqual([settled.factor, settled.governing, settled.peak.settled], [250 / 102, 0, true]);
  assert.equal(settled.peak.faceId, 2);
  assert.ok(Math.abs(settled.result.mass - 7.85) < 1e-6);

  const climbing = await study([{ stress: 100 }], [{ stress: 120 }]);
  assert.deepEqual([climbing.factor, climbing.peak.climbing], [null, true]);
  assert.match(climbing.text, /120 MPa.*still rising: it was 100 MPa.*There is no factor: no stress/);

  // a corner's false peak does not hide the settled stress below it, and is not covered by the factor
  const corner = await study([{ stress: 200, sharpCorner: true }, { stress: 100 }], [{ stress: 201, sharpCorner: true }, { stress: 101 }]);
  assert.deepEqual([corner.factor, corner.governing, corner.peak.stress, corner.peak.settled], [250 / 101, 1, 201, false]);
  assert.match(corner.text, /201 MPa.*sharp inside corner.*not a real value.*says nothing about the higher stress/);

  const support = await study([{ stress: 200, nearSupport: true }], [{ stress: 200, nearSupport: true }]);
  assert.equal(support.factor, null);
  assert.match(support.text, /beside a held face.*no factor/);

  // real stress that has not settled is higher than the one that has: neither may stand for the part
  const open = await study([{ stress: 100 }, { stress: 90 }], [{ stress: 130 }, { stress: 91 }]);
  assert.deepEqual([open.factor, open.governing], [null, 1]);
  assert.match(open.text, /highest stress that settled is 91 MPa.*There is no factor: a higher stress/);

  // what is left out is said: how far from the held faces or the corner nothing is counted, and that nothing is known there
  assert.match(support.text, /Nothing within 4 mm of the held faces( \(at faces? [\d, and]+\))? is counted in the factor, and the highest stress there is not known\./);
  assert.match(corner.text, /Nothing within 4 mm of a sharp inside corner( \(at faces? [\d, and]+\))? is counted in the factor/);
  assert.doesNotMatch(settled.text, /Nothing within/);
  // a stress in the open just outside that zone, higher than the one that settled, takes the factor away
  const outside = await study([{ stress: 200, nearSupport: true }, { stress: 70 }, { stress: 60 }], [{ stress: 200, nearSupport: true }, { stress: 90 }, { stress: 61 }]);
  assert.deepEqual([outside.factor, outside.governing, outside.peaks[1].settled], [null, 2, false]);
  assert.match(outside.text, /Nothing within 4 mm of the held faces.*There is no factor: a higher stress away from corners and supports has not settled|There is no factor: a higher stress.*Nothing within 4 mm of the held faces/);

  const yielding = await study([{ stress: 300 }], [{ stress: 300 }]);
  assert.ok(yielding.factor < 1);
  assert.match(yielding.text, /above yield/);
  const unknown = await study([{ stress: 100 }], [{ stress: 100 }], { material: { ...setup.material, yield: null, density: null } });
  assert.deepEqual([unknown.factor, unknown.result.mass], [null, null]);
  const once = await study([{ stress: 100 }], [], { mesh: { size: 2, check: false } });
  assert.deepEqual([once.factor, once.result.checked], [null, false]);
  assert.match(once.result.notes[0], /one mesh, as asked/);
  for (const { text } of [settled, climbing, corner, support, open, yielding]) assert.doesNotMatch(text, /\bsafe\b/i);
});

test('a restart keeps finished jobs, fails the one it cut short, and tells their calculations', async (t) => {
  const { calls, solve } = gate(), f = await fixture(t, solve), [one, two] = [await f.calculation(), await f.calculation()];
  const done = await f.jobs.submit(f.setup, one.id), cut = await f.jobs.submit(f.setup, two.id), waiting = await f.jobs.submit(f.setup);
  (await until(() => calls[0])).finish(); (await until(() => calls[1])).finish();
  const before = await status(f.jobs, done.id, 'done');
  await until(() => calls.length === 3);
  f.jobs.close();
  await tick();
  assert.equal((await f.store.job(cut.id)).status, 'running');

  const next = f.start();
  assert.equal(await next.recover(), 2);
  assert.equal(await next.recover(), 0);
  assert.deepEqual(await next.get(done.id), before);
  for (const { id } of [cut, waiting]) {
    const j = await next.get(id);
    assert.deepEqual([j.status, j.error, j.result], ['failed', 'The server stopped before it finished.', null]);
    assert.deepEqual(j.setup, f.setup);
  }
  assert.ok(readSurface(new Uint8Array(fs.readFileSync(path.join(f.root, 'cfd/runs/fea/jobs', done.id, 'case-0.bin'))).buffer).stress);
  const [kept] = (await f.workspace.calculation('local', one.id)).runs, [lost] = (await f.workspace.calculation('local', two.id)).runs;
  assert.deepEqual([kept.kind, kept.status, kept.request, kept.result], ['fea', 'done', f.setup, before.result]);
  assert.deepEqual([lost.status, lost.error], ['failed', 'The server stopped before it finished.']);
  assert.deepEqual(await f.workspace.feaParts(), [f.part.id]);
  assert.deepEqual(await f.workspace.cfdParts(), []);
});

test('a job run before its calculation was saved is recorded under it, and under no other', async (t) => {
  const { calls, solve } = gate(), f = await fixture(t, solve), [one, two] = [await f.calculation(), await f.calculation()];
  const { id } = await f.jobs.submit({ ...f.setup, mesh: { size: 2, check: false } });
  await until(() => calls[0]);
  await f.jobs.attach(id, one.id);
  await assert.rejects(f.jobs.attach(id, two.id), (e) => e.status === 409);
  calls[0].finish();
  await status(f.jobs, id, 'done');
  assert.equal((await f.workspace.calculation('local', one.id)).runs[0].status, 'done');
});

test('a job attached to its calculation while it runs is failed under it by a restart', async (t) => {
  const { calls, solve } = gate(), f = await fixture(t, solve), one = await f.calculation();
  const { id } = await f.jobs.submit({ ...f.setup, mesh: { size: 2, check: false } });
  await until(() => calls[0]);
  await f.jobs.attach(id, one.id);
  assert.equal((await f.workspace.calculation('local', one.id)).runs[0].status, 'running');
  f.jobs.close();
  await tick();
  const next = f.start();
  assert.equal(await next.recover(), 1);
  const [run] = (await f.workspace.calculation('local', one.id)).runs;
  assert.deepEqual([run.status, run.error], ['failed', 'The server stopped before it finished.']);
});

test('a restart marks every unfinished job, not only the newest 200', async (t) => {
  const f = await fixture(t, gate().solve);
  for (let i = 0; i < 205; i++) {
    await f.store.putJob({ id: `q${i}`, kind: 'fea', status: 'queued', request: { setup: f.setup, calculation: null },
      result: { part: null, seconds: null, result: null }, error: null, submitted: new Date(Date.now() - i * 1000).toISOString(), finished: null });
  }
  assert.equal(await f.start().recover(), 205);
  assert.equal((await f.store.recentJobs('fea', 1000, 'queued')).length + (await f.store.recentJobs('fea', 1000, 'running')).length, 0);
});

test('a job does not start while a container of an earlier solve cannot be removed', async (t) => {
  const { calls, solve } = gate();
  let broken = true;
  const f = await fixture(t, solve), jobs = createFeaJobs(f.root, f.store, { parts: f.parts, runs: undefined, solve,
    remove: async () => { if (broken) throw Object.assign(Error('timed out'), { code: 'ETIMEDOUT' }); return 0; } });
  const { id } = await jobs.submit(f.setup);
  const failed = await status(jobs, id, 'failed');
  assert.match(failed.error, /earlier solver container could not be removed/);
  assert.equal(calls.length, 0);
  broken = false;
  const next = await jobs.submit({ ...f.setup, mesh: { size: 2, check: false } });
  (await until(() => calls[0])).finish();
  await status(jobs, next.id, 'done');
});

test('only the newest 20 jobs keep their surfaces, and the rest keep their numbers', async (t) => {
  const { jobs, setup } = await fixture(t, async (dir, request) => solvedCube(request)), ids = [];
  for (let i = 0; i < 22; i++) {
    const { id } = await jobs.submit({ ...setup, mesh: { size: 2, check: false } });
    ids.push(id);
    await status(jobs, id, 'done');
    await tick();
  }
  await until(async () => !(await jobs.get(ids[1])).surface);
  assert.deepEqual([(await jobs.get(ids[0])).surface, (await jobs.get(ids[2])).surface, (await jobs.get(ids[0])).result.cases.length], [false, true, 1]);
  await assert.rejects(jobs.picture(ids[0]), /older jobs are removed\. Run it again/);
});

test('the routes start, read, draw and cancel a job, and refuse in sentences', async (t) => {
  const { calls, solve } = gate(), { jobs, setup } = await fixture(t, solve);
  const server = express().use('/api/fea/jobs', jobs.router).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const request = (at, options) => fetch(`http://127.0.0.1:${server.address().port}/api/fea/jobs${at}`, options);
  const post = (at, body) => request(at, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const error = async (res) => { const r = await res; return [r.status, (await r.json()).error]; };
  assert.equal(await (await request('/latest')).json(), null);
  assert.deepEqual(await error(post('', { setup: { part: '../x' } })), [400, 'Choose an uploaded part.']);
  assert.deepEqual(await error(post('', {})), [400, 'Choose an uploaded part.']);
  assert.deepEqual(await error(request('/nothing')), [404, 'No such FEA job.']);
  const cases = [setup.cases[0], { ...setup.cases[0], name: 'Push' }];
  const job = await (await post('', { setup: { ...setup, cases } })).json();
  assert.deepEqual(await error(request(`/${job.id}/surface`)), [404, 'That job has no result to show.']);
  (await until(() => calls[0])).finish(); (await until(() => calls[1])).finish();
  await until(async () => (await (await request(`/${job.id}`)).json()).status === 'done');
  const surface = readSurface(await (await request(`/${job.id}/surface?case=1`)).arrayBuffer());
  assert.deepEqual([surface.stress[0], new Set(surface.faceIds)], [1, new Set([1, 2, 3, 4, 5, 6])]);
  assert.deepEqual(await error(request(`/${job.id}/surface?case=2`)), [404, 'No such load case.']);
  for (const query of ['', '?case=1&view=left&field=displacement&deform=auto&theme=light', '?deform=20']) {
    const res = await request(`/${job.id}/picture${query}`), bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([res.status, bytes.toString('latin1', 1, 4)], [200, 'PNG']);
  }
  assert.deepEqual(await error(request(`/${job.id}/picture?field=heat`)), [400, 'field: stress or displacement.']);
  assert.deepEqual(await error(request(`/${job.id}/picture?deform=-1`)), [400, 'deform: auto, or a number from 0.']);
  const second = await (await post('', { setup })).json();
  await until(() => calls.length === 3);
  assert.equal((await (await post(`/${second.id}/cancel`)).json()).status, 'cancelled');
});
