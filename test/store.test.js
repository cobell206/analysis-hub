// The Postgres working store across users and restarts, imports from SQLite, and the saved designs and CFD
// checks that the page and MCP tools read.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { openOldDb } from '../server/db.js';
import { createStore, moveOldState } from '../server/store.js';
import { openDb } from '../server/pg.js';
import { createWorkspace } from '../server/workspace.js';
import { moveOldLibrary, savedDesigns } from '../server/library.js';
import { createScreen } from '../server/screen.js';
import { mcpServer } from '../server/mcp.js';
import { createCfdJobs, folderBytes, jobRun, pruneCases } from '../server/cfd/jobs.js';
import { DEFAULT_DESIGN } from '../src/lib/thermal/design.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-store-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// an MCP client on a server over this store, as a fresh process would make one
async function agent(store, library) {
  const [a, b] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'test', version: '1' });
  await mcpServer(createScreen(store, library)).connect(a); await client.connect(b);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  return { call, close: () => client.close() };
}

test('the old SQLite screen, proposals, jobs and saved designs move once under the local user', async (t) => {
  const file = path.join(tmp, 'analysis.db');
  assert.equal(openOldDb(file), null);
  assert.equal(fs.existsSync(file), false);
  const d = structuredClone(DEFAULT_DESIGN), raw = new DatabaseSync(file), ms = Date.parse('2026-03-01T10:00:00Z');
  const at = new Date(ms).toISOString(), finished = new Date(ms + 1000).toISOString();
  // The first version of the old schema, before it recorded which designs had moved.
  raw.exec(`CREATE TABLE designs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, design TEXT NOT NULL CHECK (json_valid(design)),
    metrics TEXT CHECK (metrics IS NULL OR json_valid(metrics)), note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;
    CREATE TABLE screen (
      id INTEGER PRIMARY KEY CHECK (id = 1), design TEXT NOT NULL CHECK (json_valid(design)),
      updated_at INTEGER NOT NULL) STRICT;
    CREATE TABLE proposals (
      id TEXT PRIMARY KEY, proposal TEXT NOT NULL CHECK (json_valid(proposal)), status TEXT NOT NULL,
      created_at INTEGER NOT NULL, answered_at INTEGER) STRICT;
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, request TEXT NOT NULL CHECK (json_valid(request)),
      result TEXT CHECK (result IS NULL OR json_valid(result)), error TEXT, created_at INTEGER NOT NULL,
      finished_at INTEGER) STRICT;
    CREATE INDEX jobs_kind ON jobs (kind, created_at);
    PRAGMA user_version = 1`);
  const put = raw.prepare('INSERT INTO designs (id, name, design, metrics, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  put.run('a', 'Wide fins', JSON.stringify({ ...d, limit: 70 }), JSON.stringify({ Rth: 0.38 }), 1, 1);
  put.run('b', 'Other', JSON.stringify(d), null, 2, 2);
  raw.prepare('INSERT INTO screen VALUES (1, ?, ?)').run(JSON.stringify({ ...d, limit: 77 }), ms);
  const prop = raw.prepare('INSERT INTO proposals VALUES (?, ?, ?, ?, ?)');
  prop.run('p', JSON.stringify({ name: 'Waiting', at }), 'pending', ms, null);
  prop.run('q', JSON.stringify({ name: 'Answered', at }), 'dismissed', ms, ms + 1000);
  const job = raw.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  job.run('old-job', 'optimize', 'done', '{"design":"default"}', '{"best":1}', null, ms, ms + 1000);
  job.run('unfinished', 'cfd', 'queued', '{"design":{},"mesh":"base"}', null, null, ms, null);
  raw.close();

  const db = await openDb(), ws = createWorkspace(db), store = createStore(db), local = store.of('local');
  t.after(() => ws.close());
  const [o] = await ws.enter('local', 'Local');
  await ws.createProject('local', o.id, { name: 'Saved designs' });
  const old = openOldDb(file);
  try {
    await moveOldState(old, db, 'local');
    assert.equal(await moveOldLibrary(old, ws, 'local', o.id), 2);
  } finally { old.close(); }
  const lib = savedDesigns(ws, 'local');
  assert.deepEqual((await lib.list()).map((x) => [x.name, x.project, x.design, x.metrics?.Rth]).sort(), [['Other', 'Saved designs 2', 'saved:Other', undefined], ['Wide fins', 'Saved designs 2', 'saved:Wide fins', 0.38]], 'in a project of their own (the name was taken)');
  assert.equal((await lib.named('wide FINS')).limit, 70);
  assert.deepEqual(await local.screen(), { design: { ...d, limit: 77 }, at });
  assert.deepEqual(await local.pendingProposals(), [{ id: 'p', name: 'Waiting', at, status: 'pending', answeredAt: null }]);
  assert.deepEqual(await local.proposal('q'), { id: 'q', name: 'Answered', at, status: 'dismissed', answeredAt: finished });
  assert.deepEqual(await local.job('old-job'), { id: 'old-job', kind: 'optimize', status: 'done', request: { design: 'default' },
    result: { best: 1 }, error: null, submitted: at, finished, org: null });
  assert.equal(await store.interruptJobs(), 1);
  assert.equal((await local.job('unfinished')).status, 'failed');
  assert.equal(await store.of('other').screen(), null);
  assert.deepEqual(await store.of('other').pendingProposals(), []);
  assert.equal(await store.of('other').job('old-job'), undefined);

  // A restart can reread the file, even after the user changes the screen and Postgres drops old rows.
  await local.putScreen({ limit: 82 });
  await db.run('DELETE FROM proposals WHERE user_id = $1', ['local']);
  await db.run('DELETE FROM jobs WHERE user_id = $1', ['local']);
  const again = openOldDb(file);
  try {
    await moveOldState(again, db, 'local');
    assert.equal(await moveOldLibrary(again, ws, 'local', o.id), 0, 'once');
  } finally { again.close(); }
  assert.deepEqual((await local.screen()).design, { limit: 82 });
  assert.equal(await local.proposal('q'), undefined);
  assert.equal(await local.job('old-job'), undefined);
});

test('screens, proposals and jobs are scoped to a user, including writes with guessed ids', async (t) => {
  const db = await openDb(), store = createStore(db), a = store.of('a'), b = store.of('b');
  t.after(() => db.close());
  const at = '2026-03-01T10:00:00.000Z';
  const p = { id: 'same', name: 'A proposal', design: { limit: 79 }, status: 'pending', at };
  const j = { id: 'same', kind: 'cfd', status: 'done', request: { design: { limit: 79 } }, submitted: at, finished: at };
  await a.putScreen({ limit: 79 });
  await a.putScreen({ L: 1000 }, 'beam');
  await a.putProposal(p);
  await a.putJob(j);
  assert.equal(await b.screen(), null);
  assert.equal(await b.screen('beam'), null);
  assert.equal(await b.proposal(p.id), undefined);
  assert.deepEqual(await b.pendingProposals(), []);
  assert.equal(await b.job(j.id), undefined);
  assert.equal(await b.latestJob('cfd'), undefined);
  assert.deepEqual(await b.recentJobs('cfd'), []);

  await b.putScreen({ limit: 83 });
  await b.putScreen({ L: 1200 }, 'beam');
  await b.putProposal({ ...p, name: 'B proposal', status: 'loaded', answeredAt: at });
  await b.putJob({ ...j, request: { design: { limit: 83 } }, status: 'running', finished: null });
  assert.deepEqual([(await a.screen()).design, (await a.screen('beam')).design], [{ limit: 79 }, { L: 1000 }]);
  assert.deepEqual([(await b.screen()).design, (await b.screen('beam')).design], [{ limit: 83 }, { L: 1200 }]);
  assert.equal((await a.proposal(p.id)).status, 'pending');
  assert.equal((await b.proposal(p.id)).name, 'B proposal');
  assert.equal((await b.proposal(p.id)).answeredAt, at);
  assert.equal((await a.job(j.id)).status, 'done');
  assert.deepEqual((await b.job(j.id)).request.design, { limit: 83 });
  assert.equal((await a.latestJob('cfd')).id, j.id);
  assert.equal(await b.latestJob('cfd'), undefined);

  await a.putJob({ ...j, id: 'queued', status: 'queued', finished: null });
  assert.equal(await store.interruptJobs(), 2);
  assert.equal((await a.job('queued')).status, 'failed');
  assert.equal((await b.job(j.id)).status, 'failed');
  assert.equal((await a.job(j.id)).status, 'done');
  assert.equal(await store.interruptJobs(), 0);
});

test('each user keeps their newest 200 jobs and proposals', async (t) => {
  const db = await openDb(), store = createStore(db), a = store.of('a'), b = store.of('b');
  t.after(() => db.close());
  const first = '2026-03-01T10:00:00.000Z';
  await b.putProposal({ id: '0', status: 'pending', at: first });
  await b.putJob({ id: '0', kind: 'cfd', status: 'done', request: {}, submitted: first, finished: first });
  await Promise.all(Array.from({ length: 201 }, (_, i) => {
    const id = String(i), at = new Date(Date.parse(first) + i).toISOString();
    return Promise.all([
      a.putProposal({ id, status: 'pending', at }),
      a.putJob({ id, kind: 'cfd', status: 'done', request: {}, submitted: at, finished: at }),
    ]);
  }));
  const props = await a.pendingProposals(), jobs = await a.recentJobs('cfd', 201);
  assert.deepEqual([props.length, props[0].id, props.at(-1).id], [200, '1', '200']);
  assert.deepEqual([jobs.length, jobs[0].id, jobs.at(-1).id], [200, '200', '1']);
  assert.equal(await a.proposal('0'), undefined);
  assert.equal(await a.job('0'), undefined);
  assert.equal((await b.proposal('0')).status, 'pending');
  assert.equal((await b.job('0')).status, 'done');
});

test('job pruning keeps queued and running jobs beyond the newest 200', async (t) => {
  const db = await openDb(), store = createStore(db), s = store.of('local', 'first');
  t.after(() => db.close());
  const at = '2026-03-01T10:00:00.000Z', later = '2026-03-01T10:01:00.000Z';
  const job = { kind: 'cfd', request: {}, submitted: at };
  await s.putJob({ ...job, id: 'old', status: 'done', finished: at });
  for (const status of ['queued', 'running']) await s.putJob({ ...job, id: status, status });
  await Promise.all(Array.from({ length: 200 }, (_, i) =>
    s.putJob({ ...job, id: String(i), status: 'done', submitted: later, finished: later })));
  for (const status of ['queued', 'running']) {
    const kept = await s.job(status);
    assert.deepEqual([kept?.status, kept?.org], [status, 'first']);
  }
  assert.equal(await s.job('old'), undefined);
  assert.equal((await s.recentJobs('cfd', 201)).length, 200);

  await store.of('local', 'second').putJob({ ...job, id: 'running', status: 'done', submitted: later, finished: later });
  assert.equal(await s.job('running'), undefined);
  assert.equal((await s.job('queued')).status, 'queued');
});

test('a job keeps the organization it was first written with', async (t) => {
  const db = await openDb(), store = createStore(db), local = store.of('local', 'first'), other = store.of('local', 'second');
  t.after(() => db.close());
  const job = { id: 'job', kind: 'cfd', status: 'queued', request: {} };
  await local.putJob(job);
  await local.putJob({ ...job, id: 'override', org: 'picked' });
  await store.of('local').putJob({ ...job, id: 'unassigned' });
  await other.putJob({ ...job, status: 'done', finished: new Date().toISOString() });
  await other.putJob({ ...job, id: 'override', status: 'running', org: 'second' });
  await other.putJob({ ...job, id: 'unassigned', status: 'running' });
  assert.equal((await other.job('override')).org, 'picked');
  assert.equal((await local.job('unassigned')).org, null);
  assert.equal((await local.job('job')).status, 'done');
  assert.equal((await local.latestJob('cfd')).org, 'first');
  assert.equal((await local.recentJobs('cfd'))[0].org, 'first');
});

test('jobs cut short by a restart read as failed; the last finished CFD check is found', async (t) => {
  const db = await openDb(), store = createStore(db), s = store.of('local');
  t.after(() => db.close());
  const at = new Date().toISOString();
  await s.putJob({ id: 'run1', kind: 'cfd', status: 'running', request: { design: {}, mesh: 'base' }, submitted: at });
  await s.putJob({ id: 'ok1', kind: 'cfd', status: 'done', request: { design: { limit: 81 }, mesh: 'base' }, result: { rows: [] }, submitted: at, finished: at });
  assert.equal(await store.interruptJobs(), 1);
  const interrupted = await s.job('run1');
  assert.equal(interrupted.status, 'failed'); assert.match(interrupted.error, /server stopped/);
  const cfd = createCfdJobs(tmp, s), kept = await cfd.get('ok1');
  assert.equal(kept.status, 'done'); assert.equal(kept.mesh, 'base');
  assert.deepEqual((await cfd.latest()).forDesign, { limit: 81 }, 'the design as the page sent it, to compare with the one on screen');
  assert.equal((await cfd.find({ limit: 81 })).job.id, 'ok1');
  await assert.rejects(() => cfd.get('nope'), /No such CFD job/);
});

test('a CFD check of a saved calculation is recorded as its run, with its case folder while that is kept', async () => {
  const ws = createWorkspace(await openDb()), [o] = await ws.enter('local', 'Local'), [p] = await ws.projects('local', o.id);
  const c = await ws.createCalculation('local', p.id, { kind: 'heatsink', name: 'Plate', inputs: { limit: 80 } });
  const dir = path.join(tmp, 'cfd', 'runs', 'job-r1'), at = '2026-03-01T10:00:00.000Z';
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'DONE'), '123456');
  const job = { id: 'r1', status: 'done', mesh: 'base', sent: { limit: 80 }, submitted: at, finished: at, result: { kind: 'channel', rows: [{ id: 'dp' }], effect: { Tpeak: { solver: 60, cfd: 61 } }, visual: { big: 'x'.repeat(1000) } } };
  const run = jobRun(tmp, job);
  assert.deepEqual([run.files, run.bytes, Object.keys(run.result)], [dir, 6, ['kind', 'rows', 'effect']], 'the pictures\' fields stay with the job');
  await ws.putRun('local', c.id, { ...jobRun(tmp, { ...job, status: 'queued', result: null, finished: null }) });
  await ws.putRun('local', c.id, run);
  const [kept] = (await ws.calculation('local', c.id)).runs;
  assert.deepEqual([kept.status, kept.request, kept.result.effect.Tpeak.cfd, kept.files, kept.bytes], ['done', { design: { limit: 80 }, mesh: 'base' }, 61, dir, 6]);
  assert.deepEqual(await ws.storage('local', o.id), { bytes: 6, runs: 1 });
  // this machine deleted the case (it keeps the last few): the run stays, without files
  await ws.dropFiles([dir]);
  assert.deepEqual(await ws.storage('local', o.id), { bytes: 0, runs: 0 });
  assert.equal((await ws.calculation('local', c.id)).runs[0].result.kind, 'channel');
  const failed = jobRun(tmp, { id: 'r2', status: 'failed', mesh: 'base', sent: {}, error: 'Docker isn\'t running: start Docker Desktop.', submitted: at, finished: at });
  assert.deepEqual([failed.files, failed.bytes, failed.result, failed.error], [null, 0, null, 'Docker isn\'t running: start Docker Desktop.']);
  await ws.close();
});

test('a proposal still waiting is shown again by a new server; an answered one is not', async (t) => {
  const dir = path.join(tmp, 'proposals'), db = await openDb(dir), s = createStore(db).of('local'), screen = createScreen(s);
  // the solve's verdict goes with it, and doesn't stand in for its answer
  const p = await screen.propose({ name: 'More fins', note: 'why', design: { limit: 80 }, changes: [], metrics: { Rth: 0.3 }, verdict: 'within the limit', status: 'within the limit' });
  assert.equal(p.status, 'pending');
  const q = await screen.propose({ name: 'Thicker base', design: { limit: 80 }, changes: [], metrics: {} });
  await s.putProposal({ ...await s.proposal(q.id), status: 'dismissed', answeredAt: new Date().toISOString() });
  await db.close();
  const reopened = await openDb(dir), kept = createStore(reopened).of('local'), again = createScreen(kept);
  t.after(() => reopened.close());
  assert.deepEqual((await kept.pendingProposals()).map((x) => x.id), [p.id]);
  assert.equal((await again.proposal(p.id)).note, 'why'); assert.equal((await again.proposal(q.id)).status, 'dismissed');
  const server = express().use(again.router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${url}/events`, { signal: AbortSignal.timeout(4000) });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let frame = '';
    while (!frame.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      frame += value;
    }
    assert.match(frame, /^event: proposal\n/);
    assert.equal(JSON.parse(frame.split('\n')[1].slice(6)).id, p.id);
    assert.equal(again.pagesOpen(), 1);
    const answer = await fetch(`${url}/proposals/${p.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'loaded' }) });
    assert.deepEqual(await answer.json(), { ok: true });
    assert.equal((await kept.proposal(p.id)).status, 'loaded');
    await reader.cancel();
  } finally { again.events.emit('shutdown'); server.close(); }
});

test('pruning keeps the newest CFD cases and leaves everything else', () => {
  const runs = path.join(tmp, 'runs');
  for (let i = 0; i < 7; i++) {
    const d = path.join(runs, `job-${i}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f'), 'x');
    const t = new Date(Date.now() - (7 - i) * 60000); fs.utimesSync(d, t, t);
  }
  fs.mkdirSync(path.join(runs, 'duct-base-46x53-1'));
  fs.mkdirSync(path.join(runs, 'job-6', 'constant')); fs.writeFileSync(path.join(runs, 'job-6', 'constant', 'g'), 'four');
  assert.equal(folderBytes(path.join(runs, 'job-6')), 5, 'every file under it'); assert.equal(folderBytes(path.join(runs, 'none')), 0);
  assert.deepEqual(pruneCases(runs, 3).map((d) => path.basename(d)).sort(), ['job-0', 'job-1', 'job-2', 'job-3'], 'the folders it deleted');
  assert.deepEqual(fs.readdirSync(runs).sort(), ['duct-base-46x53-1', 'job-4', 'job-5', 'job-6']);
});

test('over MCP: saved designs by name, and the last designs shown and an optimization after a restart', async (t) => {
  const dir = path.join(tmp, 'projects'), db = await openDb(dir), ws = createWorkspace(db);
  const [o] = await ws.enter('local', 'Local'), lib = savedDesigns(ws, 'local');
  const fins = (N) => ({ ...structuredClone(DEFAULT_DESIGN), fin: { ...DEFAULT_DESIGN.fin, N } });
  const rack = await ws.createProject('local', o.id, { name: 'Rack' });
  await ws.createCalculation('local', rack.id, { kind: 'heatsink', name: '26 fins', inputs: fins(26), results: { Rth: 0.3 } });
  await ws.createCalculation('local', rack.id, { kind: 'beam', name: 'Not a heat sink', inputs: {} });
  const s = createStore(db).of('local'), screen = createScreen(s);
  await s.putScreen({ ...DEFAULT_DESIGN, limit: 77 });
  await screen.putBeam({ L: 1000 });
  await screen.putJoint({ kind: 'pin' });
  const writing = Promise.withResolvers(), release = Promise.withResolvers();
  const gated = { ...s, async putJob(j) {
    if (j.status === 'done') { writing.resolve(j.id); await release.promise; }
    return s.putJob(j);
  } };
  let ag = await agent(gated, lib);
  const listed = await ag.call('list_designs');
  assert.deepEqual(listed.value.map((x) => [x.name, x.project, x.design, x.metrics.Rth]), [['26 fins', 'Rack', 'saved:26 fins', 0.3]]);
  const ev = await ag.call('evaluate_design', { design: 'saved:26 fins', grid: 'coarse' });
  assert.equal(ev.value.design.fin.N, 26);
  assert.match((await ag.call('evaluate_design', { design: 'saved:nothing' })).error, /No saved design named "nothing"/);
  // a list of designs solves the ones it can read
  const many = await ag.call('evaluate_designs', { grid: 'coarse', designs: [{ design: 'saved:26 fins' }, { design: 'saved:nothing' }] });
  assert.ok(many.value[0].metrics.Rth > 0); assert.match(many.value[1].error, /saved design is named "nothing"/);
  // the same name in a second project: each is then named with its project
  const bench = await ws.createProject('local', o.id, { name: 'Bench' });
  await ws.createCalculation('local', bench.id, { kind: 'heatsink', name: '26 Fins', inputs: fins(30) });
  assert.deepEqual((await ag.call('list_designs')).value.map((x) => x.design).sort(), ['saved:Bench/26 Fins', 'saved:Rack/26 fins']);
  assert.match((await ag.call('evaluate_design', { design: 'saved:26 fins' })).error, /2 projects have a design named "26 fins"/);
  assert.equal((await ag.call('evaluate_design', { design: 'saved:bench/26 fins', grid: 'coarse' })).value.design.fin.N, 30);
  const optimizing = ag.call('optimize_design', { design: 'saved:Rack/26 fins', variables: [{ path: 'fin.N', min: 20, max: 24 }], objective: { minimize: 'Rth' }, confirm: 'none', wait: 40 });
  try {
    const id = await Promise.race([writing.promise, optimizing.then((r) => assert.fail(JSON.stringify(r)))]);
    assert.equal((await ag.call('check_optimization', { id })).value.status, 'running');
    assert.equal((await s.job(id)).status, 'queued');
  } finally { release.resolve(); }
  const opt = await optimizing;
  assert.equal(opt.value.status, 'done');
  assert.equal((await s.job(opt.value.id)).status, 'done', 'the job is stored before MCP reports completion');
  await ag.close(); await ws.close();

  // a new server on the same file
  const reopened = await openDb(dir), kept = createStore(reopened).of('local'), again = createScreen(kept);
  t.after(() => reopened.close());
  ag = await agent(kept);
  assert.equal((await ag.call('current_design')).value.design.limit, 77, 'the design last shown, with no page open');
  assert.deepEqual((await again.currentBeam()).design, { L: 1000 });
  assert.deepEqual((await again.currentJoint()).design, { kind: 'pin' });
  const back = await ag.call('check_optimization', { id: opt.value.id });
  assert.equal(back.value.status, 'done'); assert.deepEqual(back.value.best.values, opt.value.best.values);
  await ag.close();
});
