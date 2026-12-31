// Hosted enrollment, projects and working state over HTTP, with signed-in callers sharing an in-memory database.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth } from '../server/auth.js';
import { mountHosted } from '../server/hosted.js';
import { openDb } from '../server/pg.js';
import { createTokens } from '../server/tokens.js';
import { LIMITS, createWorkspace } from '../server/workspace.js';

const issuer = 'https://issuer.example', resource = 'https://designer.example/mcp';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] });
const token = (sub) => new SignJWT({ sub, token_use: 'access' }).setProtectedHeader({ alg: 'RS256', kid: 'test' })
  .setIssuer(issuer).setAudience(resource).setExpirationTime('5m').sign(privateKey);
const [alice, bob] = await Promise.all([token('alice'), token('bob')]);
const db = await openDb(), workspace = createWorkspace(db);
const config = authConfig({ AUTH_ISSUER: issuer, MCP_URL: resource });
const listenHosted = async (ws) => {
  const app = express();
  await mountHosted(app, db, ws, hostedAuth(config, keys));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
};
const server = await listenHosted(workspace);
after(async () => { server.close(); await db.close(); });
const baseOf = (server) => `http://127.0.0.1:${server.address().port}`;
const base = baseOf(server);

const apiAt = (base) => async (path, bearer, method = 'GET', body) => {
  const res = await fetch(`${base}/api${path}`, { method, headers: {
    ...(bearer ? { Authorization: `Bearer ${bearer}`, Origin: 'https://designer.example' } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const api = apiAt(base);
const rpc = (method, params, bearer) => fetch(`${base}/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const call = async (name, args, bearer) => {
  const res = await rpc('tools/call', { name, arguments: args }, bearer);
  assert.equal(res.status, 200);
  const { result } = await res.json();
  return result.isError ? { error: result.content[0].text } : { value: JSON.parse(result.content[0].text) };
};

test('health is open and both hosted endpoints challenge callers without tokens', async () => {
  assert.deepEqual(await api('/health'), { status: 200, body: { ok: true } });
  for (const path of ['/orgs', '/screen', '/events', '/me']) assert.equal((await api(path)).status, 401);
  const mcp = await rpc('tools/list');
  assert.equal(mcp.status, 401);
  assert.match(mcp.headers.get('www-authenticate'), /resource_metadata=/);
  await mcp.json();
  for (const user of ['local', 'alice', 'bob']) assert.deepEqual(await workspace.orgs(user), []);
});

test('each caller gets a Personal organization and can see only their projects and saved heat sinks', async () => {
  const [firstMcp, b] = await Promise.all([call('list_designs', {}, alice), api('/orgs', bob)]);
  assert.deepEqual(firstMcp.value, []);
  assert.deepEqual((await workspace.orgs('alice')).map((o) => o.name), ['Personal']);
  const a = await api('/orgs', alice);
  for (const r of [a, b]) {
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((o) => [o.name, o.role]), [['Personal', 'owner']]);
  }
  assert.notEqual(a.body[0].id, b.body[0].id);
  const [ap, bp] = await Promise.all([api('/projects', alice), api('/projects', bob)]);
  for (const r of [ap, bp]) {
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((p) => [p.name, p.calculations]), [['First project', 0]]);
  }
  const [project] = ap.body, [other] = bp.body;
  assert.deepEqual([project.org, other.org], [a.body[0].id, b.body[0].id]);
  const inputs = { base: { L: 125 } }, results = { Rth: 0.3 };
  const saved = await api(`/projects/${project.id}/calculations`, alice, 'POST', {
    kind: 'heatsink', name: 'Prototype', inputs, results,
  });
  assert.equal(saved.status, 200);
  const { id, updatedAt } = saved.body;
  assert.deepEqual((await api(`/calculations/${id}`, alice)).body.inputs, inputs);
  assert.deepEqual((await call('list_designs', {}, alice)).value, [{
    name: 'Prototype', project: project.name, savedAt: updatedAt, metrics: results, design: 'saved:Prototype',
  }]);
  const report = await call('evaluate_design', { design: 'saved:Prototype', grid: 'coarse' }, alice);
  assert.equal(report.value.design.base.L, 125);
  assert.ok(report.value.metrics.Rth > 0);

  assert.deepEqual((await api(`/projects/${other.id}`, bob)).body.calculations, []);
  for (const path of [`/projects?org=${project.org}`, `/projects/${project.id}`, `/calculations/${id}`]) {
    assert.equal((await api(path, bob)).status, 404, path);
  }
  assert.equal((await api(`/calculations/${id}`, bob, 'PUT', { name: 'Changed' })).status, 404);
  assert.equal((await api(`/calculations/${id}`, bob, 'DELETE')).status, 404);
  assert.deepEqual((await call('list_designs', {}, bob)).value, []);
  assert.match((await call('evaluate_design', { design: 'saved:Prototype' }, bob)).error, /No saved design named/);

  assert.equal((await api(`/projects/${project.id}`, alice, 'DELETE')).status, 200);
  assert.deepEqual((await api('/deleted', alice)).body.projects.map((p) => p.id), [project.id]);
  assert.deepEqual((await api('/deleted', bob)).body, { projects: [], calculations: [] });
  assert.equal((await api(`/deleted?org=${project.org}`, bob)).status, 404);
  assert.equal((await api(`/projects/${project.id}/restore`, bob, 'POST')).status, 404);
});

test('signed-in callers can only read tokens for organizations they belong to', async () => {
  const [org] = (await api('/orgs', alice)).body;
  const entry = await createTokens(db).add(org.id, 25, { ref: 'allowance' });
  const path = `/tokens?org=${org.id}`;
  assert.deepEqual(await api(path, alice), { status: 200, body: { tokens: 25, held: 0, entries: [entry] } });
  assert.deepEqual(await api(path, bob), { status: 404, body: { error: 'No such organization.' } });
  assert.deepEqual(await api('/tokens', bob), { status: 200, body: { tokens: 0, held: 0, entries: [] } });
  assert.equal((await api(path)).status, 401);
});

test('the signed-in user\'s own record: read, named (trimmed), refused, cleared, and theirs alone', async () => {
  const ana = await token('ana');
  const first = await api('/me', ana);
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.body).sort(), ['created', 'id', 'name']);
  assert.deepEqual([first.body.id, first.body.name], ['ana', null]);
  assert.ok(Date.parse(first.body.created) <= Date.now());
  assert.deepEqual(await api('/me', ana, 'PATCH', { name: '  Ana Lima ' }), { status: 200, body: { ...first.body, name: 'Ana Lima' } });
  assert.deepEqual(await api('/me', ana), { status: 200, body: { ...first.body, name: 'Ana Lima' } });
  const longest = 'x'.repeat(LIMITS.name);
  assert.equal((await api('/me', ana, 'PATCH', { name: longest })).body.name, longest);
  // anything else: a 400 that says why, and the name kept
  for (const name of ['x'.repeat(LIMITS.name + 1), 42, true, {}, ['Ana'], 'Ana\u0007', undefined]) {
    const r = await api('/me', ana, 'PATCH', { name });
    assert.equal(r.status, 400, JSON.stringify(name));
    assert.match(r.body.error, /^name: /);
  }
  assert.equal((await api('/me', ana)).body.name, longest);
  // null, '' (or nothing but spaces) clears it
  for (const name of [null, '', '   ']) {
    await api('/me', ana, 'PATCH', { name: 'Ana' });
    assert.deepEqual(await api('/me', ana, 'PATCH', { name }), { status: 200, body: first.body }, JSON.stringify(name));
  }
  // another user's is their own, and no one's without a token
  await api('/me', ana, 'PATCH', { name: 'Ana' });
  assert.deepEqual([(await api('/me', bob)).body.id, (await api('/me', bob)).body.name], ['bob', null]);
  assert.equal((await api('/me', undefined, 'PATCH', { name: 'Eve' })).status, 401);
  assert.equal((await api('/me', ana)).body.name, 'Ana');
});

test('/api/me answers 404 for a user this server set up lately whose row has gone since', async () => {
  const gil = await token('gil');
  assert.equal((await api('/me', gil)).status, 200);
  // (taken away by hand, or by another server: this one remembers gil, so it does not make the row again)
  await db.run('DELETE FROM users WHERE id = $1', ['gil']);
  assert.deepEqual(await api('/me', gil), { status: 404, body: { error: 'No such user.' } });
  assert.deepEqual(await api('/me', gil, 'PATCH', { name: 'Gil' }), { status: 404, body: { error: 'No such user.' } });
});

test('an organization is renamed by its owners and admins; a member is refused, and anyone else does not see it', async () => {
  const [dana, erin, finn, gus] = await Promise.all(['dana', 'erin', 'finn', 'gus'].map((sub) => token(sub)));
  const org = await workspace.createOrg('dana', 'Shared');
  await workspace.setMember('dana', org.id, 'erin', 'admin');
  await workspace.setMember('dana', org.id, 'finn', 'member');
  const path = `/orgs/${org.id}`;
  const names = async (bearer) => (await api('/orgs', bearer)).body.map((o) => o.name);
  assert.deepEqual(await api(path, dana, 'PATCH', { name: ' Shared Ltd ' }), { status: 200, body: { id: org.id, name: 'Shared Ltd', role: 'owner' } });
  assert.deepEqual(await api(path, erin, 'PATCH', { name: 'Shared Inc' }), { status: 200, body: { id: org.id, name: 'Shared Inc', role: 'admin' } });
  assert.deepEqual(await api(path, finn, 'PATCH', { name: 'Mine' }), { status: 403, body: { error: 'Only an owner or an admin renames an organization.' } });
  assert.deepEqual(await api(path, gus, 'PATCH', { name: 'Mine' }), { status: 404, body: { error: 'No such organization.' } });
  // a non-member learns nothing from a bad name either
  assert.equal((await api(path, gus, 'PATCH', { name: '' })).status, 404);
  assert.equal((await api('/orgs/no-such-org', dana, 'PATCH', { name: 'Other' })).status, 404);
  assert.equal((await api(path, undefined, 'PATCH', { name: 'Other' })).status, 401);
  // a project's name rules
  for (const name of ['', '   ', 'x'.repeat(LIMITS.name + 1), null, 7, 'Shared\u0000']) {
    const r = await api(path, dana, 'PATCH', { name });
    assert.equal(r.status, 400, JSON.stringify(name));
    assert.match(r.body.error, /^name: /);
  }
  for (const bearer of [dana, erin, finn]) assert.ok((await names(bearer)).includes('Shared Inc'));
  assert.ok(!(await names(gus)).includes('Shared Inc'));
});

test('simultaneous first requests to two hosted apps create one Personal organization and first project', async (t) => {
  const other = await listenHosted(createWorkspace(db));
  t.after(() => { other.close(); });
  const charlie = await token('charlie'), apps = [api, apiAt(baseOf(other))];
  const [first, ...rest] = await Promise.all(Array.from({ length: 3 }).flatMap(() =>
    apps.map((get) => get('/orgs', charlie))));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.map((o) => o.name), ['Personal']);
  for (const r of rest) assert.deepEqual(r, first);

  const [org] = first.body;
  const projects = await Promise.all(apps.map((get) => get(`/projects?org=${org.id}`, charlie)));
  for (const r of projects) {
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.map((p) => [p.name, p.org]), [['First project', org.id]]);
  }
  assert.deepEqual(projects[0], projects[1]);
  assert.deepEqual(await Promise.all(apps.map((get) => get('/orgs', charlie))), [first, first]);
});

test('the screen inputs for all three pages are private to their caller', async () => {
  const cases = [
    ['', 'current_design', { base: { L: 135 } }, (d) => d.base.L, 135, 'Thermal'],
    ['/beam', 'evaluate_beam', { L: 3000 }, (d) => d.L, 3000, 'Beam'],
    ['/joint', 'evaluate_joint', { kind: 'pin' }, (d) => d.kind, 'pin', 'Fasteners'],
  ];
  for (const [suffix, tool, design, pick, expected, page] of cases) {
    const put = await api(`/screen${suffix}`, alice, 'PUT', { design });
    assert.deepEqual(put, { status: 200, body: { ok: true } });
    assert.equal(pick((await call(tool, {}, alice)).value.design), expected);
    assert.match((await call(tool, {}, bob)).error, new RegExp(`No ${page} page`));
  }
  await api('/screen', bob, 'PUT', { design: { base: { L: 105 } } });
  assert.equal((await call('current_design', {}, bob)).value.design.base.L, 105);
  assert.equal((await call('current_design', {}, alice)).value.design.base.L, 135);
});

test('hosted routes and MCP tools exclude page interaction, background work and agent writes', async () => {
  for (const [path, method] of [['/events', 'GET'], ['/proposals/p', 'POST'], ['/cfd/latest', 'GET'], ['/fea/parts', 'GET'], ['/fea/jobs', 'POST'],
    ['/optimize', 'POST'], ['/screen', 'GET'], ['/elsewhere', 'GET']]) {
    assert.deepEqual(await api(path, alice, method), { status: 404, body: { error: 'Not part of the hosted service yet.' } });
  }
  const { result: { tools } } = await (await rpc('tools/list', {}, alice)).json();
  const hidden = [
    'propose_design', 'check_proposal', 'show_user', 'optimize_design', 'pareto_front', 'check_optimization',
    'cancel_optimization', 'run_cfd_check', 'check_cfd', 'describe_fea', 'describe_part', 'run_fea', 'check_fea', 'cancel_fea', 'save_design', 'delete_design',
  ];
  for (const name of hidden) {
    assert.ok(!tools.some((t) => t.name === name));
    const response = await (await rpc('tools/call', { name, arguments: {} }, alice)).json();
    assert.match(response.error?.message ?? response.result.content[0].text, /not found/i, name);
  }
});
