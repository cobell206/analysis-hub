// The projects over HTTP (server/projects.js), as the page calls them.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../server/pg.js';
import { createWorkspace } from '../server/workspace.js';
import { projectsRouter } from '../server/projects.js';

const ws = createWorkspace(await openDb());
const app = express();
// who asks is the request's to say here, so two users can be tried (the local server has one)
app.use('/api', projectsRouter(ws, (req) => req.headers['x-user'] || 'local'));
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
