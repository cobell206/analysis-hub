// What users keep (server/workspace.js on server/pg.js): organizations and their members, projects, calculations and
// runs; who reaches what; how deletion and restoration work; and what outlives a restart.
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
const db = await openDb(), ws = createWorkspace(db);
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

test('a CFD calculation keeps its set-up and part runs', async () => {
  const user = 'part-owner', org = await ws.createOrg(user, 'CFD');
  const project = await ws.createProject(user, org.id, { name: 'Duct' });
  const inputs = { part: 'sample', physics: 'drag', U: 12, fidelity: 'draft' };
  const calculation = await ws.createCalculation(user, project.id, { kind: 'cfd', name: 'Drag', inputs });
  const older = { id: 'part-drag', kind: 'part', status: 'done', request: inputs, files: null, bytes: 0,
    result: { runs: [{ fidelity: 'draft', numbers: { cd: 0.347 } }], sensitivity: null }, error: null,
    submitted: '2026-01-01T00:00:00.000Z', finished: '2026-01-01T00:01:00.000Z' };
  const newer = { ...older, id: 'part-drag-2', status: 'queued', result: null, submitted: '2026-01-01T00:02:00.000Z', finished: null };
  await ws.putRun(user, calculation.id, older);
  await ws.putRun(user, calculation.id, newer);
  const saved = await ws.calculation(user, calculation.id);
  assert.equal(saved.kind, 'cfd');
  assert.deepEqual(saved.inputs, inputs);
  // the uploads its set-up and its runs name are kept, a deleted calculation's too while it can be restored
  await ws.putRun(user, calculation.id, { ...newer, id: 'part-drag-3', request: { ...inputs, part: '0000abcd' }, submitted: '2026-01-01T00:03:00.000Z' });
  assert.deepEqual((await ws.cfdParts()).sort(), ['0000abcd', 'sample']);
  await ws.removeCalculation(user, calculation.id);
  assert.deepEqual((await ws.cfdParts()).sort(), ['0000abcd', 'sample']);
  await ws.restoreCalculation(user, calculation.id);
  assert.deepEqual(saved.runs, [{ ...newer, expiresAt: null }, { ...older, expiresAt: null }]);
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
  await fails(ws.putRun('rae', d.id, { id: 'run-0', kind: 'cfd', status: 'failed', submitted: at(1) }), 409);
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

test('deleted projects and calculations hide everything they hold and release their names', async (t) => {
  const start = Date.parse('2026-04-01T00:00:00Z'), day = 864e5;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const user = 'restore', org = await ws.createOrg(user, 'Restores');
  const stranger = 'elsewhere', other = await ws.createOrg(stranger, 'Elsewhere');
  const long = 'S'.repeat(LIMITS.name), short = long.slice(0, -4);
  const p = await ws.createProject(user, org.id, { name: long, note: 'Keep the note' });
  const calc = (name) => ws.createCalculation(user, p.id, { kind: 'heatsink', name, inputs: { L: 1 }, results: { Rth: 2 } });
  const c = await calc(long), d = await calc('Other'), live = await calc('Live');
  const run = { id: 'restore-run', kind: 'cfd', status: 'done', files: '/runs/restore', bytes: 7,
    submitted: new Date().toISOString(), finished: new Date().toISOString() };
  await ws.putRun(user, live.id, run);
  const before = await ws.calculation(user, live.id);
  await fails(ws.updateProject(user, p.id, { name: 'a\x01b' }), 400, /control characters/);
  await fails(calc(' leading\t'), 400, /control characters/);
  await ws.removeCalculation(user, c.id);
  await fails(ws.removeCalculation(user, c.id), 404);
  await fails(ws.calculation(user, c.id), 404);
  await fails(ws.saveCalculation(user, c.id, { name: 'New' }), 404);
  await fails(ws.putRun(user, c.id, run), 404);
  assert.deepEqual(await ws.named(user, 'heatsink', long), []);
  assert.equal((await ws.projects(user, org.id))[0].calculations, 2);
  assert.equal((await ws.project(user, p.id)).calculations.length, 2);
  assert.equal((await ws.calculations(user, 'heatsink')).length, 2);
  assert.deepEqual((await db.query('SELECT name, name_key, deleted_by FROM calculations WHERE id = $1', [c.id]))[0],
    { name: long, name_key: '\x01' + c.id, deleted_by: user });

  t.mock.timers.tick(day);
  await ws.removeCalculation(user, d.id);
  assert.deepEqual(await ws.deleted(user, org.id), { projects: [], calculations: [d, c].map((row, i) => ({
    id: row.id, kind: row.kind, name: row.name, project: { id: p.id, name: long },
    deletedAt: new Date(start + (1 - i) * day).toISOString(),
    expiresAt: new Date(start + (LIMITS.days + 1 - i) * day).toISOString(),
  })) });
  await calc(long.toLowerCase());
  await calc(short + ' (2)');
  const restored = await ws.restoreCalculation(user, c.id);
  assert.deepEqual(restored, { id: c.id, kind: c.kind, name: short + ' (3)', results: c.results,
    updatedAt: new Date().toISOString(), project: { id: p.id, name: long } });

  t.mock.timers.tick(day);
  await ws.removeProject(user, p.id);
  await fails(ws.removeProject(user, p.id), 404);
  await fails(ws.project(user, p.id), 404);
  await fails(ws.updateProject(user, p.id, { name: 'New' }), 404);
  await fails(calc('Hidden'), 404);
  await fails(ws.calculation(user, live.id), 404);
  await fails(ws.saveCalculation(user, live.id, { inputs: {} }), 404);
  await fails(ws.removeCalculation(user, live.id), 404);
  await fails(ws.putRun(user, live.id, run), 404);
  assert.deepEqual(await ws.projects(user, org.id), []);
  assert.deepEqual(await ws.calculations(user, 'heatsink'), []);
  assert.deepEqual(await ws.named(user, 'heatsink', 'Live'), []);
  assert.deepEqual(await ws.named(user, 'heatsink', 'Live', long), []);
  await fails(ws.restoreCalculation(user, live.id), 409, /Restore the project first/);
  await fails(ws.restoreCalculation(user, d.id), 409, /Restore the project first/);
  await fails(ws.deleted(stranger, org.id), 404);
  await fails(ws.restoreProject(stranger, p.id), 404);
  await fails(ws.restoreCalculation(stranger, d.id), 404);
  assert.deepEqual(await ws.deleted(stranger, other.id), { projects: [], calculations: [] });
  assert.deepEqual(await ws.deleted(user, org.id), { projects: [{ id: p.id, name: long, calculations: 4,
    deletedAt: new Date().toISOString(), expiresAt: new Date(start + (LIMITS.days + 2) * day).toISOString() }],
  calculations: [] });
  assert.deepEqual(await ws.expireFiles(new Date(start + (LIMITS.days + 1) * day).toISOString()), []);
  assert.deepEqual(await ws.storage(user, org.id), { bytes: 7, runs: 1 });

  await ws.createProject(user, org.id, { name: long.toLowerCase() });
  const again = await ws.restoreProject(user, p.id);
  assert.deepEqual(again, { ...p, name: short + ' (2)', updatedAt: new Date().toISOString(), calculations: 4 });
  assert.deepEqual((await ws.calculation(user, live.id)).runs, before.runs);
  assert.equal((await ws.calculation(user, c.id)).name, restored.name);
  assert.deepEqual((await ws.named(user, 'heatsink', 'live', again.name)).map((row) => row.id), [live.id]);
  assert.deepEqual((await ws.deleted(user, org.id)).calculations.map((row) => row.id), [d.id]);
  await fails(ws.restoreProject(user, p.id), 404);
  await fails(ws.restoreCalculation(user, live.id), 404);
});

test('live limits leave room for replacements and refuse restores when full', async (t) => {
  const { projects, calculations } = LIMITS;
  t.after(() => Object.assign(LIMITS, { projects, calculations }));
  Object.assign(LIMITS, { projects: 1, calculations: 1 });
  const user = 'limits', org = await ws.createOrg(user, 'Limits');
  const p = await ws.createProject(user, org.id, { name: 'Project' });
  const calc = (kind) => ws.createCalculation(user, p.id, { kind, name: 'Fit', inputs: {} });
  const c = await calc('beam');
  await ws.removeCalculation(user, c.id);
  const replacement = await calc('joint');
  await fails(ws.restoreCalculation(user, c.id), 409, /1 calculations/);
  await fails(calc('heatsink'), 400, /1 calculations/);
  await ws.removeCalculation(user, replacement.id);
  assert.equal((await ws.restoreCalculation(user, c.id)).id, c.id);
  await ws.removeProject(user, p.id);
  const next = await ws.createProject(user, org.id, { name: p.name });
  await fails(ws.restoreProject(user, p.id), 409, /1 projects/);
  await fails(ws.createProject(user, org.id, { name: 'Overflow' }), 400, /1 projects/);
  await ws.removeProject(user, next.id);
  assert.equal((await ws.restoreProject(user, p.id)).calculations, 1);
});

test('purge returns expired files, and listing purges only the requested organization', async (t) => {
  const start = Date.parse('2026-05-01T00:00:00Z'), day = 864e5;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const user = 'purge', org = await ws.createOrg(user, 'Purge');
  const other = await ws.createOrg('other-purge', 'Other');
  const elsewhere = await ws.createProject('other-purge', other.id, { name: 'Other' });
  const project = (name) => ws.createProject(user, org.id, { name });
  const [old, keep, recent] = [await project('Old'), await project('Keep'), await project('Recent')];
  const calc = async (p, name) => {
    const c = await ws.createCalculation(user, p.id, { kind: 'beam', name, inputs: {} });
    await ws.putRun(user, c.id, { id: 'purge-' + name, kind: 'cfd', files: '/runs/' + name, bytes: 10, status: 'done' });
    return c;
  };
  const inside = await calc(old, 'Inside'), expired = await calc(keep, 'Expired');
  const fresh = await calc(keep, 'Fresh'), live = await calc(keep, 'Still live');
  await ws.removeCalculation(user, expired.id);
  await ws.removeProject(user, old.id);
  await ws.removeProject('other-purge', elsewhere.id);
  t.mock.timers.tick(day);
  await ws.removeProject(user, recent.id);
  await ws.removeCalculation(user, fresh.id);
  assert.deepEqual((await ws.deleted(user, org.id)).projects.map((row) => row.id), [recent.id, old.id]);
  const at = (offset) => new Date(start + LIMITS.days * day + offset).toISOString();
  assert.deepEqual(await ws.purgeDeleted(at(0)), []);
  assert.deepEqual((await ws.purgeDeleted(at(1))).sort(), ['/runs/Expired', '/runs/Inside']);
  assert.deepEqual(await ws.purgeDeleted(at(1)), []);
  await fails(ws.restoreProject(user, old.id), 404);
  await fails(ws.restoreCalculation(user, expired.id), 404);
  await fails(ws.restoreCalculation(user, inside.id), 404);
  assert.deepEqual(await ws.storage(user, org.id), { bytes: 20, runs: 2 });
  assert.equal((await ws.restoreProject(user, recent.id)).id, recent.id);
  assert.equal((await ws.restoreCalculation(user, fresh.id)).id, fresh.id);
  assert.equal((await ws.calculation(user, live.id)).runs.length, 1);
  const lazy = await project('Lazy'), lazyCalc = await calc(lazy, 'Lazy file');
  await ws.removeCalculation(user, lazyCalc.id);
  const otherLazy = await ws.createProject('other-purge', other.id, { name: 'Other lazy' });
  await ws.removeProject('other-purge', otherLazy.id);
  t.mock.timers.tick(LIMITS.days * day + 1);
  await fails(ws.restoreCalculation(user, lazyCalc.id), 404);
  assert.deepEqual(await ws.deleted(user, org.id, (files) => assert.deepEqual(files, ['/runs/Lazy file'])),
    { projects: [], calculations: [] });
  assert.deepEqual(await db.query('SELECT id FROM calculations WHERE id = $1', [lazyCalc.id]), []);
  assert.deepEqual(await db.query('SELECT id FROM projects WHERE id = $1', [otherLazy.id]), [{ id: otherLazy.id }]);
});

test('purge works in batches when deleted calculations put a project over the transaction limit', async () => {
  const user = 'batches', org = await ws.createOrg(user, 'Batches');
  const p = await ws.createProject(user, org.id, { name: 'Full' }), at = new Date().toISOString();
  const size = Math.ceil(3000 / LIMITS.runs);
  await db.run(`INSERT INTO calculations
    (id, project_id, kind, name, name_key, inputs, created_by, updated_by, created_at, updated_at, deleted_at, deleted_by)
    SELECT 'batch-' || i, $1, 'beam', 'Beam', 'batch-' || i, '{}', $2, $2, $3, $3, $3, $2
    FROM generate_series(1, $4::int) AS i`, [p.id, user, at, size]);
  await db.run(`INSERT INTO runs (id, calculation_id, kind, status, request, files, bytes, created_by, created_at)
    SELECT c.id || '-' || i, c.id, 'cfd', 'done', '{}', '/runs/' || c.id || '-' || i, 1, $2, $3
    FROM calculations c CROSS JOIN generate_series(1, $4::int) AS i WHERE c.project_id = $1`,
  [p.id, user, at, LIMITS.runs]);
  await ws.removeProject(user, p.id);
  const later = new Date(Date.parse(at) + (LIMITS.days + 1) * 864e5).toISOString();
  const files = await ws.purgeDeleted(later);
  assert.equal(new Set(files).size, size * LIMITS.runs);
  assert.ok(files.includes(`/runs/batch-${size}-${LIMITS.runs}`));
  assert.deepEqual(await db.query('SELECT 1 FROM projects WHERE id = $1', [p.id]), []);
  assert.deepEqual(await ws.purgeDeleted(later), []);
});

test('a database made before deletion gains the columns and keeps its rows across reopens', async () => {
  const dir = path.join(tmp, 'pg');
  const old = await openDb(dir), w = createWorkspace(old);
  const [o] = await w.enter('local', 'Local'), p = await w.createProject('local', o.id, { name: 'Kept' });
  await w.createCalculation('local', p.id, { kind: 'beam', name: 'B', inputs: { L: 1 } });
  for (const table of ['projects', 'calculations']) {
    await old.run(`ALTER TABLE ${table} DROP COLUMN deleted_at, DROP COLUMN deleted_by`);
  }
  await old.run('DELETE FROM schema_version WHERE id > 13');
  await w.close();
  for (let i = 0; i < 2; i++) {
    const reopened = await openDb(dir), again = createWorkspace(reopened);
    try {
      assert.equal((await again.enter('local', 'Local'))[0].id, o.id);
      assert.deepEqual((await again.project('local', p.id)).calculations.map((c) => c.name), ['B']);
      for (const table of ['projects', 'calculations']) {
        assert.deepEqual(await reopened.query(`SELECT DISTINCT deleted_at, deleted_by FROM ${table}`),
          [{ deleted_at: null, deleted_by: null }]);
      }
    } finally { await again.close(); }
  }
});
