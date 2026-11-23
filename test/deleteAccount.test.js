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

  // marked at that moment: the organizations no one else is in, and their live projects (by her, their names freed),
  // whose calculations they hide; a project deleted before keeps its own date
  for (const org of [personal, side]) assert.deepEqual(await one('SELECT deleted_at FROM orgs WHERE id = $1', [org.id]), { deleted_at: at });
  for (const p of [first, bracket]) {
    assert.deepEqual(await one('SELECT deleted_at, deleted_by, name_key FROM projects WHERE id = $1', [p.id]), { deleted_at: at, deleted_by: 'dora', name_key: `\x01${p.id}` });
  }
  assert.deepEqual(await one('SELECT deleted_at FROM projects WHERE id = $1', [old.id]), { deleted_at: oldDeleted });
  assert.deepEqual(await one('SELECT deleted_at FROM calculations WHERE id = $1', [calc.id]), { deleted_at: null });
  // she is still a member of her own (support restores it by clearing the marks), and has left Tess's
  const memberships = await db.query('SELECT org_id, role FROM members WHERE user_id = $1', ['dora']);
  assert.deepEqual(memberships.map((m) => [m.org_id, m.role]).sort(), [[personal.id, 'owner'], [side.id, 'owner']].sort());
  // Tess's are as they were, and keep what Dora made in them
  for (const org of [tessOrg, team, pair]) assert.deepEqual(await one('SELECT deleted_at FROM orgs WHERE id = $1', [org.id]), { deleted_at: null });
  assert.deepEqual((await workspace.members('tess', team.id)).map((m) => [m.user, m.role]), [['tess', 'owner']]);
  assert.deepEqual((await api(`/projects?org=${team.id}`, tess)).body.map((p) => p.id), [shared.id]);
  assert.equal((await api(`/projects?org=${tessOrg.id}`, tess)).status, 200);

  // every later call with her token, still good for minutes: refused on /api and /mcp, on this server and another
  for (const call of [api, otherApi]) {
    for (const [path, method, body] of [['/orgs'], ['/me'], ['/me', 'PATCH', { name: 'Dora' }], ['/me', 'DELETE', { confirm: 'delete' }],
      [`/projects?org=${personal.id}`], [`/calculations/${calc.id}`], ['/screen', 'PUT', { design: {} }], ['/elsewhere']]) {
      const refused = await call(path, dora, method, body);
      assert.deepEqual([refused.status, refused.body], [401, { error: 'Account deleted' }], `${method ?? 'GET'} ${path}`);
      assert.match(refused.challenge, /^Bearer error="invalid_token", error_description="Account deleted", resource_metadata="https:\/\/designer\.example\//);
    }
  }
  const viaMcp = await mcp(dora);
  assert.deepEqual([viaMcp.status, viaMcp.body], [401, { error: 'Account deleted' }]);
  assert.match(viaMcp.challenge, /error_description="Account deleted"/);
  // nothing made again (no new Personal organization), and the sign-in was asked to go once
  assert.deepEqual((await db.query('SELECT org_id FROM members WHERE user_id = $1', ['dora'])).map((m) => m.org_id).sort(), memberships.map((m) => m.org_id).sort());
  assert.equal((await one(`SELECT COUNT(*)::int AS n FROM orgs o JOIN members m ON m.org_id = o.id WHERE m.user_id = 'dora' AND o.deleted_at IS NULL`)).n, 0);
  assert.deepEqual(signIns.deleted, ['cognito-dora']);
  // and anyone else carries on
  assert.equal((await otherApi('/orgs', tess)).status, 200);
});

test('a sign-in that cannot be deleted leaves the account deleted: 200 with signIn false, logged, and refused from then on', async (t) => {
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
    assert.equal((await call('/me', bearer, 'DELETE', { confirm: 'delete' })).status, 401);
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
  const deleteUser = cognitoSignIn(issuer, { credentials, fetch });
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
  sent.length = 0;
  await assert.rejects(deleteUser(null), /names no Cognito user/);
  await assert.rejects(cognitoSignIn('https://issuer.example', { credentials, fetch })('cognito-ada'), /not a Cognito user pool/);
  assert.equal(sent.length, 0);
});
