// Deleting an account on the hosted service (DELETE /api/me: server/me.js, workspace.js's removeAccount and purge,
// hosted.js's refusal of a deleted account, server/cognito.js), over HTTP on two servers sharing an in-memory
// database, with a stand-in for Cognito: a stray call refused; the only owner of a shared organization refused; what
// is marked and what is left; the sign-in deleted; every later call refused on /api and /mcp, on either server, with
// nothing made again; a sign-in that cannot be deleted; the purge 30 days on, which keeps the user's row bare and
// refused for good; and the signed request Cognito would get.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth } from '../server/auth.js';
import { ADMIN_DELETE_USER, adminDeleteUserRequest, cognitoPool, cognitoSignIn } from '../server/cognito.js';
import { mountHosted } from '../server/hosted.js';
import { openDb } from '../server/pg.js';
import { createStore } from '../server/store.js';
import { createTokens } from '../server/tokens.js';
import { LIMITS, createWorkspace } from '../server/workspace.js';

const issuer = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE', resource = 'https://designer.example/mcp';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] });
// an access token as Cognito issues one: the user's sub, and their username (Cognito's own name for them)
const token = (sub) => new SignJWT({ sub, username: `cognito-${sub}`, token_use: 'access' })
  .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(issuer).setAudience(resource).setExpirationTime('5m').sign(privateKey);
const db = await openDb(), workspace = createWorkspace(db);
const auth = hostedAuth(authConfig({ AUTH_ISSUER: issuer, MCP_URL: resource }), keys);
// the sign-in service's side: whose sign-in was deleted, and whether it fails
const signIns = { deleted: [], fails: false };
const deleteSignIn = async (username) => {
  signIns.deleted.push(username);
  if (signIns.fails) throw new Error('Cognito is not reachable.');
};
const listen = async () => {
  const app = express();
  await mountHosted(app, db, createWorkspace(db), auth, { deleteSignIn });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
};
// two servers, each with its own memory of the users it has seen
const servers = [await listen(), await listen()];
after(async () => { for (const s of servers) s.close(); await db.close(); });
const baseOf = (server) => `http://127.0.0.1:${server.address().port}`;
const apiOn = (server) => async (path, bearer, method = 'GET', body) => {
  const res = await fetch(`${baseOf(server)}/api${path}`, { method, headers: {
    ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json(), challenge: res.headers.get('www-authenticate') };
};
const [api, otherApi] = servers.map(apiOn);
const mcp = async (bearer) => {
  const res = await fetch(`${baseOf(servers[0])}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${bearer}` } });
  return { status: res.status, body: await res.json(), challenge: res.headers.get('www-authenticate') };
};
const remove = (bearer, body = { confirm: 'delete' }) => api('/me', bearer, 'DELETE', body);
const marked = async (user) => (await db.query('SELECT deleted_at FROM users WHERE id = $1', [user]))[0]?.deleted_at ?? null;
const one = async (sql, params) => (await db.query(sql, params))[0];

test('a stray call deletes nothing: without { confirm: "delete" } it is a 400, and without a token a 401', async () => {
  signIns.deleted = [];
  const sam = await token('sam');
  assert.equal((await api('/me', sam)).status, 200);
  for (const body of [undefined, {}, { confirm: 'yes' }, { confirm: true }, { confirm: 'Delete' }, { confirm: ['delete'] }, ['delete'], 'delete']) {
    const r = await api('/me', sam, 'DELETE', body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.deepEqual((await remove(sam, {})).body, { error: 'confirm: "delete".' });
  assert.equal((await remove(undefined)).status, 401);
  assert.equal(await marked('sam'), null);
  assert.deepEqual(signIns.deleted, []);
  assert.equal((await api('/orgs', sam)).status, 200);
});

test('the only owner of an organization others are in is refused, naming it, until another owner is made', async () => {
  signIns.deleted = [];
  const olga = await token('olga');
  await api('/orgs', olga);
  const acme = await workspace.createOrg('olga', 'Acme'), lab = await workspace.createOrg('olga', 'Lab'), pair = await workspace.createOrg('olga', 'Pair');
  await workspace.setMember('olga', acme.id, 'pete', 'member');
  await workspace.setMember('olga', lab.id, 'pete', 'admin');
  // (Pair has another owner: it is not held)
  await workspace.setMember('olga', pair.id, 'pete', 'owner');
  const refused = await remove(olga);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /^Make another owner first: (Acme, Lab|Lab, Acme)\.$/);
  assert.deepEqual(refused.body.orgs.sort((a, b) => a.name.localeCompare(b.name)), [{ id: acme.id, name: 'Acme' }, { id: lab.id, name: 'Lab' }]);
  // nothing changed
  assert.equal(await marked('olga'), null);
  assert.deepEqual(signIns.deleted, []);
  assert.deepEqual((await workspace.orgs('olga')).map((o) => o.name).sort(), ['Acme', 'Lab', 'Pair', 'Personal']);
  assert.equal(await one('SELECT deleted_at FROM orgs WHERE id = $1', [acme.id]).then((o) => o.deleted_at), null);
  assert.equal((await api('/orgs', olga)).status, 200);
  // handed over: then it goes, and Pete keeps all three
  await workspace.setMember('olga', acme.id, 'pete', 'owner');
  await workspace.setMember('olga', lab.id, 'pete', 'owner');
  assert.deepEqual((await remove(olga)).body, { deleted: true, signIn: true });
  assert.deepEqual((await workspace.orgs('pete')).map((o) => [o.name, o.role]).sort(), [['Acme', 'owner'], ['Lab', 'owner'], ['Pair', 'owner']]);
});

test('deleted: their own organizations marked with their projects, the others left, the user marked, the sign-in deleted; every later call refused, and nothing made again', async () => {
  signIns.deleted = [];
  const [dora, tess] = await Promise.all([token('dora'), token('tess')]);
  const [personal] = (await api('/orgs', dora)).body;
  const [first] = (await api(`/projects?org=${personal.id}`, dora)).body;
  const calc = (await api(`/projects/${first.id}/calculations`, dora, 'POST', { kind: 'beam', name: 'Arm', inputs: { L: 1 } })).body;
  const side = await workspace.createOrg('dora', 'Side');
  const bracket = await workspace.createProject('dora', side.id, { name: 'Bracket' });
  const old = await workspace.createProject('dora', side.id, { name: 'Old' });
  await workspace.removeProject('dora', old.id);
  const oldDeleted = (await one('SELECT deleted_at FROM projects WHERE id = $1', [old.id])).deleted_at;
  // Tess's organizations: Dora an admin of one, an owner beside Tess of the other, with work of hers in it
  const [tessOrg] = (await api('/orgs', tess)).body;
  const team = await workspace.createOrg('tess', 'Team'), pair = await workspace.createOrg('tess', 'Pair');
  await workspace.setMember('tess', team.id, 'dora', 'admin');
  await workspace.setMember('tess', pair.id, 'dora', 'owner');
  const shared = await workspace.createProject('dora', team.id, { name: 'Shared' });

  const before = Date.now(), r = await remove(dora);
  assert.deepEqual([r.status, r.body], [200, { deleted: true, signIn: true }]);
  assert.deepEqual(signIns.deleted, ['cognito-dora']);
  const at = await marked('dora');
  assert.ok(at && at.getTime() >= before - 1 && at.getTime() <= Date.now());

  // marked at that moment: the organizations no one else is in, and their live projects (by her, their names kept for
  // a restore), whose calculations they hide; a project deleted before keeps its own date
  for (const org of [personal, side]) assert.deepEqual(await one('SELECT deleted_at FROM orgs WHERE id = $1', [org.id]), { deleted_at: at });
  for (const [p, key] of [[first, 'first project'], [bracket, 'bracket']]) {
    assert.deepEqual(await one('SELECT deleted_at, deleted_by, name_key FROM projects WHERE id = $1', [p.id]), { deleted_at: at, deleted_by: 'dora', name_key: key });
  }
  assert.deepEqual(await one('SELECT deleted_at FROM projects WHERE id = $1', [old.id]), { deleted_at: oldDeleted });
  assert.deepEqual(await one('SELECT deleted_at FROM calculations WHERE id = $1', [calc.id]), { deleted_at: null });
  // she is still a member of her own (for a restore, restoreAccount), and has left Tess's
  const memberships = await db.query('SELECT org_id, role FROM members WHERE user_id = $1', ['dora']);
  assert.deepEqual(memberships.map((m) => [m.org_id, m.role]).sort(), [[personal.id, 'owner'], [side.id, 'owner']].sort());
  // Tess's are as they were, and keep what Dora made in them
  for (const org of [tessOrg, team, pair]) assert.deepEqual(await one('SELECT deleted_at FROM orgs WHERE id = $1', [org.id]), { deleted_at: null });
  assert.deepEqual((await workspace.members('tess', team.id)).map((m) => [m.user, m.role]), [['tess', 'owner']]);
  assert.deepEqual((await api(`/projects?org=${team.id}`, tess)).body.map((p) => p.id), [shared.id]);
  assert.equal((await api(`/projects?org=${tessOrg.id}`, tess)).status, 200);

  // every later call with her token, still good for minutes: refused on /api and /mcp, on this server and another
  for (const call of [api, otherApi]) {
    for (const [path, method, body] of [['/orgs'], ['/me'], ['/me', 'PATCH', { name: 'Dora' }], ['/me/', 'DELETE', { confirm: 'delete' }],
      [`/projects?org=${personal.id}`], [`/calculations/${calc.id}`], ['/screen', 'PUT', { design: {} }], ['/elsewhere']]) {
      const refused = await call(path, dora, method, body);
      assert.deepEqual([refused.status, refused.body], [401, { error: 'Account deleted' }], `${method ?? 'GET'} ${path}`);
      assert.match(refused.challenge, /^Bearer error="invalid_token", error_description="Account deleted", resource_metadata="https:\/\/designer\.example\//);
    }
  }
  const viaMcp = await mcp(dora);
  assert.deepEqual([viaMcp.status, viaMcp.body], [401, { error: 'Account deleted' }]);
  assert.match(viaMcp.challenge, /error_description="Account deleted"/);
  // but deleting it again, on either server: done, and the sign-in asked to go again; still nothing but a stray call's 400
  assert.deepEqual(await otherApi('/me', dora, 'DELETE', {}).then((r) => r.status), 400);
  for (const call of [api, otherApi]) assert.deepEqual(await call('/me', dora, 'DELETE', { confirm: 'delete' }).then((r) => [r.status, r.body]), [200, { deleted: true, signIn: true }]);
  assert.deepEqual(signIns.deleted, Array(3).fill('cognito-dora'));
  assert.deepEqual(await marked('dora'), at);
  // nothing made again (no new Personal organization)
  assert.deepEqual((await db.query('SELECT org_id FROM members WHERE user_id = $1', ['dora'])).map((m) => m.org_id).sort(), memberships.map((m) => m.org_id).sort());
  assert.equal((await one(`SELECT COUNT(*)::int AS n FROM orgs o JOIN members m ON m.org_id = o.id WHERE m.user_id = 'dora' AND o.deleted_at IS NULL`)).n, 0);
  // and anyone else carries on
  assert.equal((await otherApi('/orgs', tess)).status, 200);
});

test('a sign-in that cannot be deleted leaves the account deleted: 200 with signIn false, logged, refused from then on, and deleted by deleting the account again', async (t) => {
  signIns.deleted = [];
  signIns.fails = true;
  t.after(() => { signIns.fails = false; });
  const logged = t.mock.method(console, 'error', () => {});
  const finn = await token('finn');
  await api('/orgs', finn);
  assert.deepEqual(await remove(finn).then((r) => [r.status, r.body]), [200, { deleted: true, signIn: false }]);
  assert.deepEqual(signIns.deleted, ['cognito-finn']);
  assert.ok(await marked('finn'));
  assert.match(logged.mock.calls.map((c) => c.arguments.join(' ')).join('\n'), /account finn deleted, but not its signIn: Cognito is not reachable\./);
  assert.equal((await api('/orgs', finn)).status, 401);
  assert.equal((await otherApi('/me', finn)).status, 401);
  assert.equal((await mcp(finn)).status, 401);
  // again, still failing, then through: the account as it was marked, the sign-in gone at last
  const first = await marked('finn');
  assert.deepEqual(await remove(finn).then((r) => [r.status, r.body]), [200, { deleted: true, signIn: false }]);
  signIns.fails = false;
  assert.deepEqual(await remove(finn).then((r) => [r.status, r.body]), [200, { deleted: true, signIn: true }]);
  assert.deepEqual(signIns.deleted, Array(3).fill('cognito-finn'));
  assert.deepEqual(await marked('finn'), first);
  assert.equal((await api('/orgs', finn)).status, 401);
});

// every table a user's or an organization's rows are in
const TABLES = ['orgs', 'members', 'projects', 'calculations', 'runs', 'screens', 'proposals', 'jobs', 'token_ledger', 'token_balances', 'users'];

test('purged 30 days on: everything of the account\'s own organizations and the user\'s own rows, the user\'s row kept bare and refused for good, and nothing of anyone else\'s', async (t) => {
  const pdb = await openDb(), ws = createWorkspace(pdb), store = createStore(pdb), tokens = createTokens(pdb);
  t.after(() => pdb.close());
  const start = Date.parse('2026-11-01T00:00:00Z'), day = 864e5;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const enroll = async (user) => {
    await pdb.run('INSERT INTO users (id, created_at, name) VALUES ($1, $2, $3)', [user, new Date().toISOString(), `${user} Lund`]);
    return (await ws.enter(user))[0];
  };
  const work = async (user, org, name) => {
    const p = await ws.createProject(user, org, { name });
    const c = await ws.createCalculation(user, p.id, { kind: 'cfd', name, inputs: {} });
    await ws.putRun(user, c.id, { id: `run-${name}`, kind: 'cfd', status: 'done', files: `/runs/${name}`, bytes: 1, finished: new Date().toISOString() });
    return c;
  };
  const state = async (user, org) => {
    const s = store.of(user, org);
    await s.putScreen({ base: { L: 1 } });
    await s.putProposal({ id: `proposal-${user}`, status: 'pending', at: new Date().toISOString() });
    await s.putJob({ id: `job-${user}`, kind: 'optimize', status: 'done', request: {}, finished: new Date().toISOString() });
    await tokens.add(org, 10, { ref: `grant-${user}`, user });
    await tokens.spend(org, 3, { ref: `spend-${user}`, user });
  };
  // Pia: her own organization with work, a calculation deleted, her state and tokens; and a member of Quinn's, with
  // work in it. Quinn and Rex: their own. Rex's account is deleted a day after Pia's.
  const [pia, quinn, rex] = [await enroll('pia'), await enroll('quinn'), await enroll('rex')];
  await work('pia', pia.id, 'Pia');
  await ws.removeCalculation('pia', (await work('pia', pia.id, 'Scrap')).id);
  await state('pia', pia.id);
  for (const [user, org] of [['quinn', quinn], ['rex', rex]]) { await work(user, org.id, user); await state(user, org.id); }
  await ws.setMember('quinn', quinn.id, 'pia', 'member');
  await work('pia', quinn.id, 'Together');
  await ws.removeAccount('pia');
  t.mock.timers.tick(day);
  await ws.removeAccount('rex');

  const dump = async () => Object.fromEntries(await Promise.all(TABLES.map(async (name) => [name, await pdb.query(`SELECT * FROM ${name}`)])));
  const text = (tables) => Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.map((r) => JSON.stringify(r)).sort()]));
  const all = await dump();
  // what is Pia's: her organization and all it holds, and her own rows
  const projects = new Set(all.projects.filter((p) => p.org_id === pia.id).map((p) => p.id));
  const calculations = new Set(all.calculations.filter((c) => projects.has(c.project_id)).map((c) => c.id));
  const hers = {
    orgs: (r) => r.id === pia.id, members: (r) => r.org_id === pia.id, projects: (r) => projects.has(r.id),
    calculations: (r) => calculations.has(r.id), runs: (r) => calculations.has(r.calculation_id),
    screens: (r) => r.user_id === 'pia', proposals: (r) => r.user_id === 'pia', jobs: (r) => r.user_id === 'pia',
    token_ledger: (r) => r.org_id === pia.id, token_balances: (r) => r.org_id === pia.id,
  };
  for (const name of Object.keys(hers)) assert.ok(all[name].some(hers[name]), `something of Pia's in ${name}`);
  assert.equal(all.users.find((u) => u.id === 'pia').name, 'pia Lund');
  // a purged user's row: its id and dates, and nothing else
  const bare = (u) => ({ ...u, name: null });
  const filled = (row) => Object.keys(row).filter((k) => row[k] !== null).sort();

  // to the millisecond 30 days on, nothing yet
  const days = (n, ms = 0) => new Date(start + n * day + ms).toISOString();
  assert.deepEqual(await ws.purgeDeleted(days(LIMITS.days)), []);
  assert.deepEqual(text(await dump()), text(all));
  // a millisecond later, Pia's, and nothing else: Quinn's organization keeps what she made in it, Rex waits his day
  assert.deepEqual((await ws.purgeDeleted(days(LIMITS.days, 1))).sort(), ['/runs/Pia', '/runs/Scrap']);
  const left = Object.fromEntries(TABLES.map((name) => [name, name === 'users'
    ? all.users.map((u) => (u.id === 'pia' ? bare(u) : u)) : all[name].filter((r) => !hers[name](r))]));
  const after = await dump();
  assert.deepEqual(text(after), text(left));
  assert.deepEqual(filled(after.users.find((u) => u.id === 'pia')), ['created_at', 'deleted_at', 'id']);
  assert.ok(left.projects.some((p) => p.org_id === quinn.id && p.name === 'Together'));
  assert.deepEqual(await ws.purgeDeleted(days(LIMITS.days, 1)), []);
  // and Rex's, his 30 days on
  assert.deepEqual(await ws.purgeDeleted(days(LIMITS.days + 1, 1)), ['/runs/rex']);
  const users = await pdb.query('SELECT * FROM users ORDER BY id');
  assert.deepEqual(users.map((u) => [u.id, filled(u)]), [['pia', ['created_at', 'deleted_at', 'id']],
    ['quinn', ['created_at', 'id', 'name']], ['rex', ['created_at', 'deleted_at', 'id']]]);
  assert.deepEqual((await pdb.query('SELECT id FROM orgs')).map((o) => o.id), [quinn.id]);
  const purged = text(await dump());
  assert.deepEqual(await ws.purgeDeleted(days(LIMITS.days * 3)), []);
  assert.deepEqual(text(await dump()), purged);

  // their subs, whose sign-ins could still work, are refused for good, and nothing is made for them again
  t.mock.timers.reset();
  const app = express();
  await mountHosted(app, pdb, ws, auth, { deleteSignIn });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const call = apiOn(server);
  for (const sub of ['pia', 'rex']) {
    const bearer = await token(sub);
    assert.deepEqual(await call('/orgs', bearer).then((r) => [r.status, r.body]), [401, { error: 'Account deleted' }], sub);
    // (deleting it again only asks for the sign-in to go, in case it outlived the account)
    assert.deepEqual(await call('/me', bearer, 'DELETE', { confirm: 'delete' }).then((r) => [r.status, r.body]), [200, { deleted: true, signIn: true }]);
  }
  assert.deepEqual(await pdb.query("SELECT user_id FROM members WHERE user_id IN ('pia', 'rex')"), []);
  assert.deepEqual(text(await dump()), purged);
  assert.equal((await call('/orgs', await token('quinn'))).status, 200);
});

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };

test('the request Cognito would get: AdminDeleteUser for the issuer\'s pool, in its region, signed with Signature Version 4', async () => {
  assert.deepEqual(cognitoPool(issuer), { region: 'us-east-1', poolId: 'us-east-1_EXAMPLE' });
  for (const other of ['https://issuer.example', 'https://cognito-idp.us-east-1.amazonaws.com/', 'http://cognito-idp.us-east-1.amazonaws.com/p_1',
    'https://cognito-idp.us-east-1.amazonaws.com/p_1/x', 'https://cognito-idp.us-east-1.amazonaws.com.evil.example/p_1', undefined]) {
    assert.equal(cognitoPool(other), null, other);
  }
  const pool = cognitoPool('https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_AbC123');
  const req = await adminDeleteUserRequest(pool, 'cognito-ada', { credentials, date: new Date('2026-11-22T12:34:56Z') }), h = req.headers;
  assert.deepEqual([req.url, req.method], ['https://cognito-idp.eu-west-2.amazonaws.com/', 'POST']);
  assert.deepEqual(JSON.parse(req.body), { UserPoolId: 'eu-west-2_AbC123', Username: 'cognito-ada' });
  assert.deepEqual([h.host, h['content-type'], h['x-amz-target'], h['x-amz-date']],
    ['cognito-idp.eu-west-2.amazonaws.com', 'application/x-amz-json-1.1', ADMIN_DELETE_USER, '20261122T123456Z']);
  const auth = /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261122\/eu-west-2\/cognito-idp\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(h.authorization);
  assert.ok(auth, h.authorization);
  const signed = auth[1].split(';');
  assert.deepEqual(signed, ['content-type', 'host', 'x-amz-content-sha256', 'x-amz-date', 'x-amz-target']);
  // the signature worked out here, step by step as AWS documents it
  const sha = (s) => createHash('sha256').update(s).digest('hex'), hmac = (key, s) => createHmac('sha256', key).update(s).digest();
  assert.equal(h['x-amz-content-sha256'], sha(req.body));
  const canonical = ['POST', '/', '', ...signed.map((k) => `${k}:${h[k]}`), '', signed.join(';'), sha(req.body)].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', '20261122T123456Z', '20261122/eu-west-2/cognito-idp/aws4_request', sha(canonical)].join('\n');
  const key = ['20261122', 'eu-west-2', 'cognito-idp', 'aws4_request'].reduce(hmac, `AWS4${credentials.secretAccessKey}`);
  assert.equal(auth[2], hmac(key, toSign).toString('hex'));
  // a role's temporary credentials carry their session token, signed with the rest
  const session = await adminDeleteUserRequest(pool, 'cognito-ada', { credentials: { ...credentials, sessionToken: 'session-1' }, date: new Date() });
  assert.equal(session.headers['x-amz-security-token'], 'session-1');
  assert.match(session.headers.authorization, /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token;x-amz-target,/);
});

test('deleting the sign-in sends that request once; a user already gone counts as deleted; any other answer fails, and nothing goes without a pool and a name', async () => {
  const sent = [];
  let answer;
  const fetch = async (url, init) => { sent.push({ url, init }); return answer(); };
  const deleteUser = cognitoSignIn(issuer, { credentials, fetch, sleep: async () => {} });
  answer = () => Response.json({});
  await deleteUser('cognito-ada');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.deepEqual([url, init.method], ['https://cognito-idp.us-east-1.amazonaws.com/', 'POST']);
  assert.deepEqual(JSON.parse(init.body), { UserPoolId: 'us-east-1_EXAMPLE', Username: 'cognito-ada' });
  assert.equal(init.headers['x-amz-target'], ADMIN_DELETE_USER);
  assert.match(init.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/cognito-idp\/aws4_request, /);
  // (fetch sends the host from the URL)
  assert.ok(!('host' in init.headers));
  answer = () => Response.json({ __type: 'UserNotFoundException', message: 'User does not exist.' }, { status: 400 });
  await deleteUser('cognito-ada');
  answer = () => Response.json({ __type: 'NotAuthorizedException', message: 'Not allowed.' }, { status: 400 });
  await assert.rejects(deleteUser('cognito-ada'), /^Error: Cognito answered 400: NotAuthorizedException Not allowed\.$/);
  answer = () => new Response('', { status: 503 });
  await assert.rejects(deleteUser('cognito-ada'), /Cognito answered 503/);
  assert.equal(sent.length, 6);
  sent.length = 0;
  await assert.rejects(deleteUser(null), /names no Cognito user/);
  await assert.rejects(cognitoSignIn('https://issuer.example', { credentials, fetch })('cognito-ada'), /not a Cognito user pool/);
  assert.equal(sent.length, 0);
});

// a workspace on its own database, with users enrolled as the hosted server enrolls them
const fresh = async (t) => {
  const own = await openDb(), ws = createWorkspace(own);
  t.after(() => own.close());
  const enroll = async (user) => {
    await own.run('INSERT INTO users (id, created_at) VALUES ($1, $2)', [user, new Date().toISOString()]);
    return (await ws.enter(user))[0];
  };
  return { own, ws, enroll };
};

test('a marked organization is out of everyone\'s reach: nothing is written into it, and the user lists none', async (t) => {
  const { ws, enroll } = await fresh(t);
  const org = await enroll('wes'), frame = await ws.createProject('wes', org.id, { name: 'Frame' });
  const old = await ws.createProject('wes', org.id, { name: 'Old' });
  const calc = await ws.createCalculation('wes', frame.id, { kind: 'beam', name: 'Arm', inputs: {} });
  await ws.removeProject('wes', old.id);
  await ws.removeAccount('wes');
  // as a request already past the account check would try, each refused as if the organization were not there
  for (const write of [() => ws.createProject('wes', org.id, { name: 'Late' }), () => ws.renameOrg('wes', org.id, 'Mine'),
    () => ws.setMember('wes', org.id, 'xan', 'member'), () => ws.restoreProject('wes', old.id),
    () => ws.createCalculation('wes', frame.id, { kind: 'beam', name: 'Late', inputs: {} }),
    () => ws.saveCalculation('wes', calc.id, { name: 'Late' }), () => ws.restoreCalculation('wes', calc.id),
    () => ws.putRun('wes', calc.id, { id: 'late', kind: 'cfd', status: 'done' }), () => ws.projects('wes', org.id)]) {
    await assert.rejects(write(), (e) => e.status === 404, String(write));
  }
  assert.deepEqual(await ws.orgs('wes'), []);
  assert.deepEqual((await ws.members('wes', org.id).catch((e) => e.status)), 404);
});

test('support gives a deleted account\'s work to the person\'s new account: the organizations and the projects the deletion marked, names and all; nothing else', async (t) => {
  const { own, ws, enroll } = await fresh(t);
  const personal = await enroll('uma'), side = await ws.createOrg('uma', 'Side');
  const frame = await ws.createProject('uma', personal.id, { name: 'Frame' });
  const arm = await ws.createCalculation('uma', frame.id, { kind: 'beam', name: 'Arm', inputs: { L: 2 } });
  const old = await ws.createProject('uma', personal.id, { name: 'Old' }), bracket = await ws.createProject('uma', side.id, { name: 'Bracket' });
  await ws.removeProject('uma', old.id);
  const team = (await enroll('vic')).id;
  await ws.setMember('vic', team, 'uma', 'member');
  await ws.removeAccount('uma');
  // the person signs up again: a new sub, with an organization of their own
  const mine = await enroll('uma-2');
  // refused: the wrong way round, the same sub twice, no such account, a new one never signed in, after the 30 days
  for (const [from, to, status] of [['uma-2', 'uma', 404], ['uma', 'uma', 400], ['nobody', 'uma-2', 404], ['uma', 'ghost', 404], ['uma', '', 400]]) {
    await assert.rejects(ws.restoreAccount(from, to), (e) => e.status === status, `${from} → ${to}`);
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (LIMITS.days + 1) * 864e5 });
  await assert.rejects(ws.restoreAccount('uma', 'uma-2'), (e) => e.status === 404);
  t.mock.timers.reset();

  assert.deepEqual((await ws.restoreAccount('uma', 'uma-2')).orgs.sort(), [personal.id, side.id].sort());
  assert.deepEqual((await ws.orgs('uma-2')).map((o) => [o.id, o.role]).sort(), [[mine.id, 'owner'], [personal.id, 'owner'], [side.id, 'owner']].sort());
  // the projects the deletion marked are back, under their names; one deleted before is still deleted, restorable as ever
  assert.deepEqual((await ws.projects('uma-2', personal.id)).map((p) => p.name).sort(), ['First project', 'Frame']);
  assert.deepEqual((await ws.projects('uma-2', side.id)).map((p) => p.name), ['Bracket']);
  assert.deepEqual((await ws.deleted('uma-2', personal.id)).projects.map((p) => p.id), [old.id]);
  // names resolve again: by name, as an agent asks; taken, as a new project finds
  assert.deepEqual((await ws.named('uma-2', 'beam', 'arm', 'frame')).map((c) => c.id), [arm.id]);
  await assert.rejects(ws.createProject('uma-2', personal.id, { name: 'FRAME' }), (e) => e.status === 409);
  assert.equal((await ws.updateProject('uma-2', bracket.id, { name: 'Bracket B' })).name, 'Bracket B');
  assert.equal((await ws.restoreProject('uma-2', old.id)).name, 'Old');
  // what she had left stays left, and the old sub is in nothing, still deleted
  assert.deepEqual((await ws.members('vic', team)).map((m) => m.user), ['vic']);
  assert.deepEqual(await own.query("SELECT org_id FROM members WHERE user_id = 'uma'"), []);
  assert.ok((await own.query("SELECT deleted_at FROM users WHERE id = 'uma'"))[0].deleted_at);
  assert.deepEqual(await ws.restoreAccount('uma', 'uma-2'), { orgs: [] });
  // and the purge, in time, takes only the old sub's own rows
  await ws.purgeDeleted(new Date(Date.now() + (LIMITS.days + 1) * 864e5).toISOString());
  assert.deepEqual((await ws.projects('uma-2', personal.id)).map((p) => p.name).sort(), ['First project', 'Frame', 'Old']);
  assert.deepEqual((await own.query('SELECT COUNT(*)::int AS n FROM orgs WHERE id = ANY($1)', [[personal.id, side.id]]))[0].n, 2);
});

test('the purge keeps an organization that holds a live project or another member all the same, and its user, until it holds neither', async (t) => {
  const { own, ws, enroll } = await fresh(t);
  const [kim, lou] = [await enroll('kim'), await enroll('lou')];
  const keep = await ws.createProject('kim', kim.id, { name: 'Keep' });
  await own.run("UPDATE users SET name = 'Kim' WHERE id = 'kim'");
  await own.run("UPDATE users SET name = 'Lou' WHERE id = 'lou'");
  await ws.removeAccount('kim');
  await ws.removeAccount('lou');
  // half a restore by hand: Kim's project live again, a member put in Lou's
  await own.run('UPDATE projects SET deleted_at = NULL WHERE id = $1', [keep.id]);
  await own.run("INSERT INTO members (org_id, user_id, role, joined_at) VALUES ($1, 'mo', 'member', $2)", [lou.id, new Date().toISOString()]);
  const later = (days) => new Date(Date.now() + days * 864e5).toISOString();
  await ws.purgeDeleted(later(LIMITS.days + 1));
  const state = async () => ({
    orgs: (await own.query('SELECT id FROM orgs ORDER BY id')).map((o) => o.id),
    users: (await own.query('SELECT id, name FROM users ORDER BY id')).map((u) => [u.id, u.name]),
  });
  assert.deepEqual(await state(), { orgs: [kim.id, lou.id].sort(), users: [['kim', 'Kim'], ['lou', 'Lou']] });
  // put right: the next run takes both
  await own.run('UPDATE projects SET deleted_at = (SELECT deleted_at FROM users WHERE id = $2) WHERE id = $1', [keep.id, 'kim']);
  await own.run("DELETE FROM members WHERE user_id = 'mo'");
  await ws.purgeDeleted(later(LIMITS.days + 1));
  assert.deepEqual(await state(), { orgs: [], users: [['kim', null], ['lou', null]] });
});

test('deleting an account with more organizations of its own than one transaction may write goes in batches, each inside 3,000 rows', async (t) => {
  const base = await openDb(), at = new Date().toISOString(), n = 45;
  t.after(() => base.close());
  // the rows each transaction writes
  const writes = [];
  const counted = { ...base, tx: (fn) => base.tx(async (q) => {
    let rows = 0;
    const value = await fn({ ...q, run: async (sql, params) => { const changed = await q.run(sql, params); rows += changed; return changed; } });
    writes.push(rows);
    return value;
  }) };
  await base.run("INSERT INTO users (id, created_at) VALUES ('nia', $1)", [at]);
  await base.run("INSERT INTO orgs (id, name, created_at) SELECT 'org-' || i, 'Org ' || i, $1 FROM generate_series(1, $2::int) AS i", [at, n]);
  await base.run("INSERT INTO members (org_id, user_id, role, joined_at) SELECT 'org-' || i, 'nia', 'owner', $1 FROM generate_series(1, $2::int) AS i", [at, n]);
  await base.run(`INSERT INTO projects (id, org_id, name, name_key, created_by, created_at, updated_at)
    SELECT 'p-' || i || '-' || j, 'org-' || i, 'P ' || j, 'p ' || j, 'nia', $1, $1
    FROM generate_series(1, $2::int) AS i CROSS JOIN generate_series(1, $3::int) AS j`, [at, n, LIMITS.projects]);
  const done = await createWorkspace(counted).removeAccount('nia');
  assert.equal(done.orgs.length, n);
  assert.deepEqual(await base.query('SELECT COUNT(*)::int AS n FROM projects WHERE deleted_at IS NULL'), [{ n: 0 }]);
  assert.deepEqual(await base.query('SELECT COUNT(*)::int AS n FROM orgs WHERE deleted_at = $1', [done.deletedAt]), [{ n }]);
  assert.ok(writes.length >= 4, String(writes));
  assert.ok(Math.max(...writes) <= 3000, String(writes));
});

test('a throttled, failing or unreachable Cognito is asked twice more, each after a longer wait; any other refusal is final', async () => {
  const sent = [], waits = [];
  let answers;
  const fetch = async (url, init) => { sent.push(init); const next = answers.shift(); if (next instanceof Error) throw next; return next(); };
  const deleteUser = cognitoSignIn(issuer, { credentials, fetch, sleep: async (ms) => { waits.push(ms); } });
  const again = () => { sent.length = 0; waits.length = 0; };
  // a failed connection, then Cognito's own failure, then done
  answers = [new TypeError('fetch failed'), () => Response.json({ __type: 'InternalErrorException' }, { status: 500 }), () => Response.json({})];
  await deleteUser('cognito-ada');
  assert.equal(sent.length, 3);
  assert.ok(waits.length === 2 && waits[0] >= 250 && waits[0] < 350 && waits[1] >= 1000 && waits[1] < 1100, String(waits));
  assert.ok(sent.every((init) => init.signal instanceof AbortSignal && /^AWS4-HMAC-SHA256 /.test(init.headers.authorization)));
  // throttled each time, or timed out each time: the last answer is the failure
  again();
  answers = Array.from({ length: 3 }, () => () => Response.json({ __type: 'com.amazonaws#TooManyRequestsException', message: 'Rate exceeded' }, { status: 400 }));
  await assert.rejects(deleteUser('cognito-ada'), /^Error: Cognito answered 400: com\.amazonaws#TooManyRequestsException Rate exceeded$/);
  assert.deepEqual([sent.length, waits.length], [3, 2]);
  again();
  answers = Array.from({ length: 3 }, () => new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  await assert.rejects(deleteUser('cognito-ada'), { name: 'TimeoutError' });
  assert.equal(sent.length, 3);
  // a 429 counts as throttling
  again();
  answers = [() => new Response('', { status: 429 }), () => Response.json({ __type: 'UserNotFoundException' }, { status: 400 })];
  await deleteUser('cognito-ada');
  assert.equal(sent.length, 2);
  // refused outright: no second try
  again();
  answers = [() => Response.json({ __type: 'NotAuthorizedException', message: 'Not allowed.' }, { status: 400 })];
  await assert.rejects(deleteUser('cognito-ada'), /NotAuthorizedException/);
  assert.deepEqual([sent.length, waits.length], [1, 0]);
});
