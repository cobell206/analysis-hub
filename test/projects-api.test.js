// The projects over HTTP (server/projects.js), as the page calls them.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { pageAuthRouter } from '../server/auth.js';
import { localOnly } from '../server/local.js';
import { openDb } from '../server/pg.js';
import { createTokens } from '../server/tokens.js';
import { createWorkspace } from '../server/workspace.js';
import { projectsRouter } from '../server/projects.js';

const db = await openDb(), ws = createWorkspace(db), tokens = createTokens(db);
const app = express();
// who asks is the request's to say here, so two users can be tried (the local server has one)
app.use('/api', projectsRouter(ws, (req) => req.headers['x-user'] || 'local', { tokens }));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
after(async () => { server.close(); await ws.close(); });
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, body, user) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

test('a project, a calculation saved into it, saved over, opened and deleted', async () => {
  const orgs = (await call('GET', '/orgs')).body;
  assert.deepEqual(orgs.map((o) => [o.name, o.role]), [['Local', 'owner']]);
  assert.deepEqual((await call('GET', '/projects')).body.map((p) => [p.name, p.calculations]), [['First project', 0]], 'somewhere to save from the start');
  const p = (await call('POST', '/projects', { name: 'Gantry' })).body;
  assert.equal(p.org, orgs[0].id);
  assert.equal((await call('POST', '/projects', { name: 'gantry' })).status, 409);
  assert.equal((await call('POST', '/projects', {})).status, 400);

  const made = await call('POST', `/projects/${p.id}/calculations`, { kind: 'beam', name: 'Rail', inputs: { L: 1200 }, results: { safety: 3 } });
  assert.equal(made.status, 200);
  const c = made.body;
  assert.deepEqual([c.name, c.version, c.project.name], ['Rail', 1, 'Gantry']);
  const saved = (await call('PUT', `/calculations/${c.id}`, { inputs: { L: 1500 }, results: { safety: 2 }, version: 1 })).body;
  assert.deepEqual([saved.version, saved.inputs.L, saved.results.safety], [2, 1500, 2]);
  const stale = await call('PUT', `/calculations/${c.id}`, { inputs: { L: 1 }, version: 1 });
  assert.equal(stale.status, 409); assert.match(stale.body.error, /someone else/);
  assert.equal((await call('GET', `/calculations/${c.id}`)).body.inputs.L, 1500);
  assert.deepEqual((await call('GET', `/projects/${p.id}`)).body.calculations.map((x) => [x.kind, x.name, x.results.safety]), [['beam', 'Rail', 2]]);
  assert.deepEqual((await call('GET', '/projects')).body.map((x) => x.name), ['Gantry', 'First project'], 'the last changed first');
  assert.equal((await call('PATCH', `/projects/${p.id}`, { name: 'Gantry 2' })).body.name, 'Gantry 2');

  // someone else: their own organization, and none of this
  assert.deepEqual((await call('GET', '/projects', null, 'other')).body.map((x) => x.name), ['First project']);
  for (const [m, path] of [['GET', `/projects/${p.id}`], ['DELETE', `/projects/${p.id}`], ['GET', `/calculations/${c.id}`], ['DELETE', `/calculations/${c.id}`], ['GET', `/projects?org=${orgs[0].id}`]]) assert.equal((await call(m, path, null, 'other')).status, 404, `${m} ${path}`);
  assert.equal((await call('PUT', `/calculations/${c.id}`, { inputs: {} }, 'other')).status, 404);

  assert.deepEqual((await call('DELETE', `/calculations/${c.id}`)).body, { ok: true });
  assert.equal((await call('GET', `/calculations/${c.id}`)).status, 404);
  assert.deepEqual((await call('DELETE', `/projects/${p.id}`)).body, { ok: true });
  assert.equal((await call('GET', `/projects/${p.id}`)).status, 404);
});

test('an organization member can read its token balance and ledger', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const [org] = (await call('GET', '/orgs')).body;
  const grant = await tokens.add(org.id, 20, { ref: 'allowance' });
  t.mock.timers.tick(1);
  const hold = await tokens.hold(org.id, 3, { ref: 'work' });
  assert.deepEqual(await call('GET', '/tokens'), { status: 200, body: { tokens: 17, held: 3, entries: [hold, grant] } });
  assert.deepEqual(await call('GET', `/tokens?org=${org.id}`, null, 'outsider'),
    { status: 404, body: { error: 'No such organization.' } });
  // entries: how many of the ledger's newest; 0, the balance alone
  assert.deepEqual(await call('GET', '/tokens?entries=0'), { status: 200, body: { tokens: 17, held: 3, entries: [] } });
  assert.deepEqual(await call('GET', `/tokens?org=${org.id}&entries=1`), { status: 200, body: { tokens: 17, held: 3, entries: [hold] } });
  assert.deepEqual(await call('GET', '/tokens?entries=many'), { status: 400, body: { error: 'Limit must be a whole number of entries.' } });
  assert.equal((await call('GET', `/tokens?org=${org.id}&entries=0`, null, 'outsider')).status, 404);
});

test('deleted routes return the organization’s trash and restore projects and calculations', async () => {
  const user = 'restorer';
  const [org] = (await call('GET', '/orgs', null, user)).body;
  const save = (path, body) => call('POST', path, body, user);
  const { body: p } = await save('/projects', { name: 'Frame', note: 'Rev B' });
  const add = (name) => save(`/projects/${p.id}/calculations`, { kind: 'beam', name, inputs: { L: 1 }, results: { safety: 2 } });
  const { body: c } = await add('Rail'), { body: live } = await add('Arm');
  const project = `/projects/${p.id}`, calculation = `/calculations/${c.id}`;
  const get = (path) => call('GET', path, null, user);
  const remove = (path) => call('DELETE', path, null, user);
  assert.deepEqual(await remove(calculation), { status: 200, body: { ok: true } });
  assert.deepEqual(await get(calculation), { status: 404, body: { error: 'No such calculation.' } });
  assert.equal((await get(project)).body.calculations.length, 1);
  assert.equal((await get('/projects')).body.find((row) => row.id === p.id).calculations, 1);
  const { body: trash } = await get(`/deleted?org=${org.id}`);
  const [deleted] = trash.calculations;
  assert.deepEqual(trash, { projects: [], calculations: [{ id: c.id, kind: c.kind, name: c.name,
    project: { id: p.id, name: p.name }, deletedAt: deleted.deletedAt, expiresAt: deleted.expiresAt }] });
  for (const at of [deleted.deletedAt, deleted.expiresAt]) assert.equal(new Date(at).toISOString(), at);
  assert.equal(Date.parse(deleted.expiresAt) - Date.parse(deleted.deletedAt), 30 * 864e5);
  assert.equal((await add('rail')).status, 200);
  assert.deepEqual(await remove(project), { status: 200, body: { ok: true } });
  assert.equal((await get(project)).status, 404);
  assert.equal((await get(`/calculations/${live.id}`)).status, 404);
  assert.ok(!(await get('/projects')).body.some((row) => row.id === p.id));
  const envelope = (await get('/deleted')).body;
  const [hidden] = envelope.projects;
  assert.deepEqual(envelope, { projects: [{ id: p.id, name: p.name, calculations: 2,
    deletedAt: hidden.deletedAt, expiresAt: hidden.expiresAt }], calculations: [] });
  assert.deepEqual(await save(calculation + '/restore'), { status: 409, body: { error: 'Restore the project first.' } });
  for (const [method, path] of [['GET', `/deleted?org=${org.id}`], ['POST', project + '/restore'], ['POST', calculation + '/restore']]) {
    const r = await call(method, path, null, 'outsider');
    assert.equal(r.status, 404);
    assert.equal(typeof r.body.error, 'string');
  }
  assert.deepEqual((await call('GET', '/deleted', null, 'outsider')).body, { projects: [], calculations: [] });
  assert.equal((await save('/projects', { name: 'frame' })).status, 200);
  const restored = await save(project + '/restore');
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body, { ...p, name: 'Frame (2)', calculations: 2, updatedAt: restored.body.updatedAt });
  assert.deepEqual((await get('/projects')).body.find((row) => row.id === p.id), restored.body);
  const rail = await save(calculation + '/restore');
  assert.equal(rail.status, 200);
  assert.deepEqual(rail.body, { id: c.id, kind: c.kind, name: 'Rail (2)', results: c.results,
    updatedAt: rail.body.updatedAt, project: { id: p.id, name: 'Frame (2)' } });
  assert.deepEqual((await get(calculation)).body.inputs, c.inputs);
  assert.deepEqual((await get('/deleted')).body, { projects: [], calculations: [] });
});

test('the local server, as server.js mounts it: its one user renames the Local organization, and there is no /api/me', async (t) => {
  const local = express();
  local.use('/api', ...localOnly(), pageAuthRouter(null), projectsRouter(ws, undefined, { tokens }));
  const s = local.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  t.after(() => { s.close(); s.closeAllConnections(); });
  const at = `http://127.0.0.1:${s.address().port}/api`;
  const send = async (method, path, body) => {
    const res = await fetch(at + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
  };
  const [org] = JSON.parse((await send('GET', '/orgs')).body);
  assert.deepEqual([org.name, org.role], ['Local', 'owner']);
  const renamed = await send('PATCH', `/orgs/${org.id}`, { name: ' Bench ' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(JSON.parse(renamed.body), { id: org.id, name: 'Bench', role: 'owner' });
  assert.equal(JSON.parse((await send('GET', '/orgs')).body)[0].name, 'Bench');
  assert.equal((await send('PATCH', `/orgs/${org.id}`, { name: '' })).status, 400);
  // the local server has the stress page: a study is saved, kept with its run's headline and read back
  const project = JSON.parse((await send('POST', '/projects', { name: 'Brackets' })).body);
  const made = await send('POST', `/projects/${project.id}/calculations`, { kind: 'fea', name: 'Study', inputs: { part: 'p1' }, results: { stress: 90, factor: 3.1, movement: 0.2 } });
  assert.equal(made.status, 200);
  const study = JSON.parse(made.body), read = JSON.parse((await send('GET', `/calculations/${study.id}`)).body);
  assert.deepEqual([read.kind, read.inputs.part, read.results.factor], ['fea', 'p1', 3.1]);
  // the person's routes are the hosted server's: here no route answers them
  for (const [method, body] of [['GET'], ['PATCH', { name: 'Ada' }]]) {
    const r = await send(method, '/me', body);
    assert.equal(r.status, 404, method);
    assert.ok(!r.type?.includes('json'), `${method}: no route of ours answered`);
  }
  await send('PATCH', `/orgs/${org.id}`, { name: 'Local' });
});

test('a stress study cannot be saved as a calculation where the server has no page for it', async () => {
  const p = (await call('POST', '/projects', { name: 'Brackets' })).body;
  const refused = await call('POST', `/projects/${p.id}/calculations`, { kind: 'fea', name: 'Study', inputs: {} });
  assert.deepEqual([refused.status, refused.body.error], [400, 'Stress studies cannot be saved on this server.']);
});
