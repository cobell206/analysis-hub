// What outlives a restart on this machine (server/db.js): the design on screen, proposals, CFD checks and
// optimizations, each read back by a fresh server on the same file; the CFD case folders pruned to the last few; and
// the saved heat sinks an agent reads, which are the projects' (server/library.js).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../server/db.js';
import { openDb } from '../server/pg.js';
import { createWorkspace } from '../server/workspace.js';
import { moveOldLibrary, savedDesigns } from '../server/library.js';
import { createScreen } from '../server/screen.js';
import { mcpServer } from '../server/mcp.js';
import { createCfdJobs, folderBytes, jobRun, pruneCases } from '../server/cfd/jobs.js';
import { DEFAULT_DESIGN } from '../src/lib/thermal/design.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-store-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const file = path.join(tmp, 'analysis.db');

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

test('the design on screen outlives a restart; the library from before there were projects moves into one, once', async () => {
  const s = openStore(file), d = structuredClone(DEFAULT_DESIGN);
  s.putScreen({ ...d, limit: 77 });
  s.close();
  // two designs as the old library kept them
  const raw = new DatabaseSync(file), put = raw.prepare('INSERT INTO designs (id, name, design, metrics, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  put.run('a', 'Wide fins', JSON.stringify({ ...d, limit: 70 }), JSON.stringify({ Rth: 0.38 }), 1, 1);
  put.run('b', 'Other', JSON.stringify(d), null, 2, 2);
  raw.close();
  const t = openStore(file), ws = createWorkspace(await openDb());
  assert.equal(t.screen().design.limit, 77);
  const [o] = await ws.enter('local', 'Local');
  await ws.createProject('local', o.id, { name: 'Saved designs' });
  assert.equal(await moveOldLibrary(t, ws, 'local', o.id), 2);
  assert.equal(await moveOldLibrary(t, ws, 'local', o.id), 0, 'once');
  const lib = savedDesigns(ws, 'local');
  assert.deepEqual((await lib.list()).map((x) => [x.name, x.project, x.design, x.metrics?.Rth]).sort(), [['Other', 'Saved designs 2', 'saved:Other', undefined], ['Wide fins', 'Saved designs 2', 'saved:Wide fins', 0.38]], 'in a project of their own (the name was taken)');
  assert.equal((await lib.named('wide FINS')).limit, 70);
  t.close(); await ws.close();
});

test('jobs cut short by a restart read as failed; the last finished CFD check is found', () => {
  const s = openStore(file);
  const at = new Date().toISOString();
  s.putJob({ id: 'run1', kind: 'cfd', status: 'running', request: { design: {}, mesh: 'base' }, submitted: at });
  s.putJob({ id: 'ok1', kind: 'cfd', status: 'done', request: { design: { limit: 81 }, mesh: 'base' }, result: { rows: [] }, submitted: at, finished: at });
  assert.equal(s.interruptJobs(), 1);
  assert.equal(s.job('run1').status, 'failed'); assert.match(s.job('run1').error, /server stopped/);
  const cfd = createCfdJobs(tmp, s);
  assert.equal(cfd.get('ok1').status, 'done'); assert.equal(cfd.get('ok1').mesh, 'base');
  assert.deepEqual(cfd.latest().forDesign, { limit: 81 }, 'the design as the page sent it, to compare with the one on screen');
  assert.throws(() => cfd.get('nope'), /No such CFD job/);
  s.close();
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

test('a proposal still waiting is shown again by a new server; an answered one is not', () => {
  const s = openStore(file), screen = createScreen(s);
  // the solve's verdict goes with it, and doesn't stand in for its answer
  const p = screen.propose({ name: 'More fins', note: 'why', design: { limit: 80 }, changes: [], metrics: { Rth: 0.3 }, verdict: 'within the limit', status: 'within the limit' });
  assert.equal(p.status, 'pending');
  const q = screen.propose({ name: 'Thicker base', design: { limit: 80 }, changes: [], metrics: {} });
  s.putProposal({ ...s.proposal(q.id), status: 'dismissed', answeredAt: new Date().toISOString() });
  s.close();
  const t = openStore(file), again = createScreen(t);
  assert.deepEqual(t.pendingProposals().map((x) => x.id), [p.id]);
  assert.equal(again.proposal(p.id).note, 'why'); assert.equal(again.proposal(q.id).status, 'dismissed');
  t.close();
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

test('over MCP: saved designs by name, and the last design shown and an optimization after a restart', async () => {
  const ws = createWorkspace(await openDb()), [o] = await ws.enter('local', 'Local'), lib = savedDesigns(ws, 'local');
  const fins = (N) => ({ ...structuredClone(DEFAULT_DESIGN), fin: { ...DEFAULT_DESIGN.fin, N } });
  const rack = await ws.createProject('local', o.id, { name: 'Rack' });
  await ws.createCalculation('local', rack.id, { kind: 'heatsink', name: '26 fins', inputs: fins(26), results: { Rth: 0.3 } });
  await ws.createCalculation('local', rack.id, { kind: 'beam', name: 'Not a heat sink', inputs: {} });
  const s = openStore(file);
  let ag = await agent(s, lib);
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
  const opt = await ag.call('optimize_design', { design: 'saved:Rack/26 fins', variables: [{ path: 'fin.N', min: 20, max: 24 }], objective: { minimize: 'Rth' }, confirm: 'none', wait: 40 });
  assert.equal(opt.value.status, 'done');
  await ag.close(); s.close(); await ws.close();

  // a new server on the same file
  const t = openStore(file);
  ag = await agent(t);
  assert.equal((await ag.call('current_design')).value.design.limit, 77, 'the design last shown, with no page open');
  const back = await ag.call('check_optimization', { id: opt.value.id });
  assert.equal(back.value.status, 'done'); assert.deepEqual(back.value.best.values, opt.value.best.values);
  await ag.close(); t.close();
});
