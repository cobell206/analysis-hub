// What outlives a restart (server/db.js): the saved designs, the design on screen, proposals, CFD checks and
// optimizations, each read back by a fresh server on the same file; and the CFD case folders pruned to the last few.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openStore } from '../server/db.js';
import { createScreen } from '../server/screen.js';
import { mcpServer } from '../server/mcp.js';
import { createCfdJobs, pruneCases } from '../server/cfd/jobs.js';
import { DEFAULT_DESIGN } from '../src/lib/thermal/design.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-store-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const file = path.join(tmp, 'analysis.db');

// an MCP client on a server over this store, as a fresh process would make one
async function agent(store) {
  const [a, b] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'test', version: '1' });
  await mcpServer(createScreen(store)).connect(a); await client.connect(b);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  return { call, close: () => client.close() };
}

test('saved designs: a name is unique in any case, saving it again replaces it, and they outlive a restart', () => {
  const s = openStore(file);
  const d = structuredClone(DEFAULT_DESIGN);
  const a = s.saveDesign({ name: 'Wide fins', design: d, metrics: { Rth: 0.4 } });
  s.saveDesign({ name: 'Other', design: d });
  const again = s.saveDesign({ name: 'wide FINS', design: { ...d, limit: 70 }, metrics: { Rth: 0.38 } });
  assert.equal(again.id, a.id, 'the same row'); assert.equal(again.name, 'Wide fins', 'keeps its first spelling');
  assert.equal(again.design.limit, 70); assert.equal(s.designs().length, 2);
  s.putScreen({ ...d, limit: 77 });
  s.close();
  const t = openStore(file);
  assert.deepEqual(t.designs().map((x) => x.name).sort(), ['Other', 'Wide fins']);
  assert.equal(t.designNamed('wide fins').metrics.Rth, 0.38);
  assert.equal(t.screen().design.limit, 77);
  assert.ok(t.removeDesign(a.id)); assert.equal(t.designs().length, 1);
  t.close();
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
  assert.equal(pruneCases(runs, 3), 4);
  assert.deepEqual(fs.readdirSync(runs).sort(), ['duct-base-46x53-1', 'job-4', 'job-5', 'job-6']);
});

test('over MCP: saved designs by name, and the last design shown and an optimization after a restart', async () => {
  const s = openStore(file);
  s.saveDesign({ name: '26 fins', design: { ...structuredClone(DEFAULT_DESIGN), fin: { ...DEFAULT_DESIGN.fin, N: 26 } }, metrics: { Rth: 0.3 } });
  let ag = await agent(s);
  const listed = await ag.call('list_designs');
  assert.ok(listed.value.some((x) => x.name === '26 fins' && x.design === 'saved:26 fins'));
  const ev = await ag.call('evaluate_design', { design: 'saved:26 fins', grid: 'coarse' });
  assert.equal(ev.value.design.fin.N, 26);
  assert.match((await ag.call('evaluate_design', { design: 'saved:nothing' })).error, /No saved design named "nothing"/);
  const opt = await ag.call('optimize_design', { design: 'saved:26 fins', variables: [{ path: 'fin.N', min: 20, max: 24 }], objective: { minimize: 'Rth' }, confirm: 'none', wait: 40 });
  assert.equal(opt.value.status, 'done');
  await ag.close(); s.close();

  // a new server on the same file
  const t = openStore(file);
  ag = await agent(t);
  assert.equal((await ag.call('current_design')).value.design.limit, 77, 'the design last shown, with no page open');
  const back = await ag.call('check_optimization', { id: opt.value.id });
  assert.equal(back.value.status, 'done'); assert.deepEqual(back.value.best.values, opt.value.best.values);
  await ag.close(); t.close();
});
