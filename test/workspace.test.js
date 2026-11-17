// What users keep (server/workspace.js on server/pg.js): organizations and their members, projects, calculations and
// runs; who reaches what; and that it outlives a restart.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/pg.js';
import { LIMITS, createWorkspace } from '../server/workspace.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-workspace-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
// one database for the file (opening Postgres takes half a second); each test works in its own organizations
const ws = createWorkspace(await openDb());
after(() => ws.close());
const fails = (p, status, re) => assert.rejects(p, (e) => { assert.equal(e.expose, true); assert.equal(e.status, status); if (re) assert.match(e.message, re); return true; });

test('everyone has an organization of their own, and can be in others', async () => {
  const [own] = await ws.enter('ann', 'Ann');
  assert.deepEqual({ name: own.name, role: own.role }, { name: 'Ann', role: 'owner' });
  assert.deepEqual(await ws.enter('ann', 'Again'), [own], 'entering again makes no second one');
  const co = await ws.createOrg('ann', 'Acme');
  assert.deepEqual((await ws.orgs('ann')).map((o) => o.name), ['Ann', 'Acme']);
  await ws.setMember('ann', co.id, 'bob', 'member');
  assert.deepEqual((await ws.orgs('bob')).map((o) => [o.name, o.role]), [['Acme', 'member']]);
  assert.deepEqual((await ws.members('bob', co.id)).map((m) => [m.user, m.role]), [['ann', 'owner'], ['bob', 'member']]);
});

test('roles: a member manages no one, an admin no owner, and an organization keeps an owner', async () => {
  const o = await ws.createOrg('r-owner', 'Roles');
  await ws.setMember('r-owner', o.id, 'r-admin', 'admin');
  await ws.setMember('r-admin', o.id, 'r-member', 'member');
  await fails(ws.setMember('r-member', o.id, 'r-x', 'member'), 403);
  await fails(ws.setMember('r-admin', o.id, 'r-x', 'owner'), 403);
  await fails(ws.setMember('r-admin', o.id, 'r-owner', 'member'), 403);
  await fails(ws.removeMember('r-admin', o.id, 'r-owner'), 403);
  await fails(ws.setMember('r-owner', o.id, 'r-owner', 'admin'), 400, /keeps an owner/);
  await fails(ws.removeMember('r-owner', o.id, 'r-owner'), 400, /keeps an owner/);
  await fails(ws.setMember('r-owner', o.id, 'r-x', 'boss'), 400);
  await fails(ws.members('stranger', o.id), 404);
  await ws.setMember('r-owner', o.id, 'r-admin', 'owner');
  await ws.removeMember('r-owner', o.id, 'r-owner');
  assert.deepEqual((await ws.members('r-admin', o.id)).map((m) => [m.user, m.role]), [['r-admin', 'owner'], ['r-member', 'member']]);
  await ws.removeMember('r-member', o.id, 'r-member');
  assert.deepEqual(await ws.orgs('r-member'), [], 'anyone may leave');
});

test('projects and calculations: names, saving, and what another organization sees', async () => {
  const o = await ws.createOrg('pat', 'Pat'), other = await ws.createOrg('quinn', 'Quinn');
  const p = await ws.createProject('pat', o.id, { name: ' Bracket ', note: 'rev B' });
  assert.equal(p.name, 'Bracket');
  await fails(ws.createProject('pat', o.id, { name: 'bracket' }), 409, /already a project/);
  await fails(ws.createProject('pat', o.id, { name: '' }), 400);
  await fails(ws.createProject('pat', o.id, { name: 'x'.repeat(LIMITS.name + 1) }), 400);
  assert.equal((await ws.createProject('quinn', other.id, { name: 'Bracket' })).name, 'Bracket', 'the same name in another organization');

  const beam = await ws.createCalculation('pat', p.id, { kind: 'beam', name: 'Arm', inputs: { L: 500 }, results: { safety: 2.1 } });
  assert.deepEqual([beam.version, beam.inputs, beam.results, beam.project.name], [1, { L: 500 }, { safety: 2.1 }, 'Bracket']);
  await ws.createCalculation('pat', p.id, { kind: 'joint', name: 'Arm', inputs: { kind: 'bolt' } });
  await fails(ws.createCalculation('pat', p.id, { kind: 'beam', name: 'ARM', inputs: {} }), 409, /already has one named/);
  await fails(ws.createCalculation('pat', p.id, { kind: 'truss', name: 'T', inputs: {} }), 400);
  await fails(ws.createCalculation('pat', p.id, { kind: 'beam', name: 'Big', inputs: { x: 'y'.repeat(LIMITS.bytes) } }), 400, /kB/);
  await fails(ws.createCalculation('pat', p.id, { kind: 'beam', name: 'None', inputs: [1] }), 400);

  const saved = await ws.saveCalculation('pat', beam.id, { inputs: { L: 600 }, results: { safety: 1.8 }, version: 1 });
  assert.deepEqual([saved.version, saved.inputs, saved.results, saved.name], [2, { L: 600 }, { safety: 1.8 }, 'Arm']);
  await fails(ws.saveCalculation('pat', beam.id, { inputs: { L: 700 }, version: 1 }), 409, /someone else/);
  assert.equal((await ws.saveCalculation('pat', beam.id, { name: 'Arm, long' })).inputs.L, 600, 'a rename keeps the inputs');
  const seen = await ws.project('pat', p.id);
  assert.deepEqual(seen.calculations.map((c) => [c.kind, c.name, c.runs]), [['beam', 'Arm, long', 0], ['joint', 'Arm', 0]], 'the last saved first');
  assert.deepEqual((await ws.projects('pat', o.id)).map((x) => [x.name, x.calculations]), [['Bracket', 2]]);
  assert.equal((await ws.updateProject('pat', p.id, { name: 'Bracket 2' })).note, 'rev B', 'a rename keeps the note');
  assert.deepEqual((await ws.named('pat', 'beam', 'arm, LONG')).map((c) => [c.project.name, c.inputs.L]), [['Bracket 2', 600]]);
  assert.equal((await ws.named('pat', 'beam', 'Arm, long', 'elsewhere')).length, 0);
  assert.deepEqual((await ws.calculations('pat', 'joint')).map((c) => c.name), ['Arm']);

  // to someone outside the organization none of it is there
  for (const call of [ws.projects('quinn', o.id), ws.project('quinn', p.id), ws.updateProject('quinn', p.id, { name: 'Mine' }), ws.removeProject('quinn', p.id), ws.createCalculation('quinn', p.id, { kind: 'beam', name: 'In', inputs: {} }),
    ws.calculation('quinn', beam.id), ws.saveCalculation('quinn', beam.id, { inputs: {} }), ws.removeCalculation('quinn', beam.id), ws.putRun('quinn', beam.id, { id: 'x', kind: 'cfd', status: 'done' })]) await fails(call, 404);
  assert.equal((await ws.calculations('quinn', 'beam')).length, 0);
  // and a new member reaches it at once
  await ws.setMember('pat', o.id, 'quinn', 'member');
  assert.equal((await ws.calculation('quinn', beam.id)).name, 'Arm, long');

  await ws.removeCalculation('pat', beam.id);
  await fails(ws.calculation('pat', beam.id), 404);
  await ws.removeProject('pat', p.id);
  assert.deepEqual(await ws.projects('pat', o.id), []);
});

test('runs: written as submitted and as finished, the newest kept, their files counted until they expire', async () => {
  const o = await ws.createOrg('rae', 'Rae'), p = await ws.createProject('rae', o.id, { name: 'Sink' });
  const c = await ws.createCalculation('rae', p.id, { kind: 'heatsink', name: 'Plate', inputs: { fin: {} } });
  const t0 = Date.parse('2026-01-01T00:00:00Z'), at = (i) => new Date(t0 + i * 60000).toISOString();
  await ws.putRun('rae', c.id, { id: 'run-0', kind: 'cfd', status: 'queued', request: { mesh: 'base' }, submitted: at(0) });
  await ws.putRun('rae', c.id, { id: 'run-0', kind: 'cfd', status: 'done', request: { mesh: 'base' }, result: { dT: 3 }, files: '/runs/job-0', bytes: 2.6e7, submitted: at(0), finished: at(5) });
  let runs = (await ws.calculation('rae', c.id)).runs;
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].status, runs[0].result, runs[0].bytes, runs[0].finished, runs[0].expiresAt], ['done', { dT: 3 }, 2.6e7, at(5), new Date(Date.parse(at(5)) + LIMITS.days * 864e5).toISOString()]);
  // a run's id in another calculation writes nothing over it
  const d = await ws.createCalculation('rae', p.id, { kind: 'heatsink', name: 'Pins', inputs: {} });
  await ws.putRun('rae', d.id, { id: 'run-0', kind: 'cfd', status: 'failed', submitted: at(1) });
  assert.equal((await ws.calculation('rae', c.id)).runs[0].status, 'done');
  for (let i = 1; i <= LIMITS.runs + 2; i++) await ws.putRun('rae', c.id, { id: `run-${i}`, kind: 'cfd', status: 'done', files: `/runs/job-${i}`, bytes: 1000, submitted: at(10 + i), finished: at(11 + i) });
  runs = (await ws.calculation('rae', c.id)).runs;
  assert.equal(runs.length, LIMITS.runs); assert.equal(runs[0].id, `run-${LIMITS.runs + 2}`, 'the newest first');
  assert.deepEqual(await ws.storage('rae', o.id), { bytes: 1000 * LIMITS.runs, runs: LIMITS.runs });
  assert.equal((await ws.project('rae', p.id)).calculations.find((x) => x.id === c.id).runs, LIMITS.runs);
  assert.deepEqual(await ws.expireFiles(at(0)), [], 'none yet');
  const freed = await ws.expireFiles(new Date(t0 + 40 * 864e5).toISOString());
  assert.equal(freed.length, LIMITS.runs); assert.ok(freed.includes('/runs/job-5'));
  assert.deepEqual(await ws.storage('rae', o.id), { bytes: 0, runs: 0 });
  assert.equal((await ws.calculation('rae', c.id)).runs[0].result, null, 'the record stays');
  await ws.removeProject('rae', p.id);
});

test('it outlives a restart', async () => {
  const dir = path.join(tmp, 'pg');
  let w = createWorkspace(await openDb(dir));
  const [o] = await w.enter('local', 'Local'), p = await w.createProject('local', o.id, { name: 'Kept' });
  await w.createCalculation('local', p.id, { kind: 'beam', name: 'B', inputs: { L: 1 } });
  await w.close();
  w = createWorkspace(await openDb(dir));
  const [again] = await w.enter('local', 'Local');
  assert.equal(again.id, o.id);
  assert.deepEqual((await w.project('local', p.id)).calculations.map((c) => c.name), ['B']);
  await w.close();
});
