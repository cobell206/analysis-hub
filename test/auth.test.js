// Hosted mode's sign-in (server/auth.js) over HTTP, against a signing key made here: what an MCP client meets with no
// token (the 401 challenge and the metadata that says where to sign in), which tokens get in, and what a signed-in
// caller can read and solve through MCP.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth, pageAuthRouter } from '../server/auth.js';
import { localOnly } from '../server/local.js';
import { mountHosted } from '../server/hosted.js';
import { mcpRouter } from '../server/mcp.js';
import { openDb } from '../server/pg.js';
import { createScreen } from '../server/screen.js';
import { createStore } from '../server/store.js';
import { createWorkspace } from '../server/workspace.js';

const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE', MCP = 'https://app.example.com/mcp', SCOPE = `${MCP}/tools`;
const { publicKey, privateKey } = await generateKeyPair('RS256'), other = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
// an access token as the user pool issues one, with any claim changed or left out (undefined)
const token = (over = {}, key = privateKey, alg = 'RS256') => {
  const claims = { iss: ISSUER, aud: MCP, sub: 'user-1', token_use: 'access', scope: `openid ${SCOPE}`, client_id: 'dcr_1example', ...over };
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
  const jwt = new SignJWT(claims).setProtectedHeader({ alg, kid: 'k1' }).setIssuedAt();
  return (over.exp ? jwt : jwt.setExpirationTime('5m')).sign(key);
};

const cfg = authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: MCP, AUTH_SCOPE: SCOPE }), auth = hostedAuth(cfg, keys);
const db = await openDb();
await createStore(db).of('local').putScreen({ base: { L: 150 } });
const app = express();
await mountHosted(app, db, createWorkspace(db), auth);
const server = app.listen(0, '127.0.0.1');
after(async () => { server.close(); await db.close(); });
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const rpc = (method, params, bearer) => fetch(`${base}/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const call = async (name, args, bearer) => { const r = (await (await rpc('tools/call', { name, arguments: args }, bearer)).json()).result; return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) }; };

test('the configuration: off without an issuer, and strict about its URLs', () => {
  assert.equal(authConfig({}), null); assert.equal(hostedAuth(null), null);
  assert.deepEqual(cfg, { issuer: ISSUER, resource: MCP, jwksUri: `${ISSUER}/.well-known/jwks.json`, scope: SCOPE, page: null });
  assert.throws(() => authConfig({ AUTH_ISSUER: ISSUER }), /MCP_URL/);
  assert.throws(() => authConfig({ AUTH_ISSUER: 'http://issuer.example', MCP_URL: MCP }), /https/);
  assert.throws(() => authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: 'not a url' }), /MCP_URL/);
  assert.equal(authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: 'http://localhost:3100/mcp' }).resource, 'http://localhost:3100/mcp');
});

const PAGE_CLIENT = { AUTH_CLIENT_ID: 'page-client', AUTH_DOMAIN: 'https://sign-in.example.com/' };
test('the page\'s client: its id and sign-in domain go together, and the domain is https (http only on localhost)', () => {
  const env = { AUTH_ISSUER: ISSUER, MCP_URL: MCP, AUTH_SCOPE: SCOPE };
  assert.deepEqual(authConfig({ ...env, ...PAGE_CLIENT }).page, { clientId: 'page-client', domain: 'https://sign-in.example.com' });
  assert.throws(() => authConfig({ ...env, AUTH_CLIENT_ID: 'page-client' }), /AUTH_DOMAIN/);
  assert.throws(() => authConfig({ ...env, AUTH_DOMAIN: PAGE_CLIENT.AUTH_DOMAIN }), /AUTH_CLIENT_ID/);
  assert.throws(() => authConfig({ ...env, ...PAGE_CLIENT, AUTH_DOMAIN: 'http://sign-in.example.com' }), /AUTH_DOMAIN must be an https URL/);
  assert.equal(authConfig({ ...env, ...PAGE_CLIENT, AUTH_DOMAIN: 'http://localhost:9229' }).page.domain, 'http://localhost:9229');
});

test('the page reads how to sign in without a token: hosted with its client, hosted without one, and local', async () => {
  const config = async (base) => { const r = await fetch(`${base}/api/auth/config`); return { status: r.status, body: await r.json() }; };
  const listen = async (app) => { const s = app.listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r)); return s; };
  // hosted without a page client (the server above): no sign-in for the page
  assert.deepEqual(await config(base), { status: 200, body: { mode: 'hosted' } });
  const hosted = express();
  await mountHosted(hosted, db, createWorkspace(db), hostedAuth(authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: MCP, AUTH_SCOPE: SCOPE, ...PAGE_CLIENT }), keys));
  // local, as server.js mounts it: behind the local-only guard
  const local = express();
  local.use('/api', ...localOnly(), pageAuthRouter(null));
  const [h, l] = await Promise.all([listen(hosted), listen(local)]);
  try {
    const at = (s) => `http://127.0.0.1:${s.address().port}`;
    assert.deepEqual(await config(at(h)), { status: 200, body: { mode: 'hosted', domain: 'https://sign-in.example.com', clientId: 'page-client', resource: MCP, scope: SCOPE } });
    // the rest of /api still asks for a token
    const orgs = await fetch(`${at(h)}/api/orgs`);
    assert.equal(orgs.status, 401);
    await orgs.text();
    assert.deepEqual(await config(at(l)), { status: 200, body: { mode: 'local' } });
  } finally { for (const s of [h, l]) { s.close(); s.closeAllConnections(); } }
});

test('no token: a 401 that says where the metadata is, and the metadata names the authorization server', async () => {
  const r = await rpc('tools/list');
  assert.equal(r.status, 401);
  const challenge = r.headers.get('www-authenticate');
  assert.match(challenge, /^Bearer /); assert.match(challenge, /resource_metadata="https:\/\/app\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/); assert.ok(challenge.includes(`scope="${SCOPE}"`));
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    const doc = await (await fetch(base + path)).json();
    // resource is the MCP URL exactly as a user enters it; the first authorization server is the one used
    assert.deepEqual(doc, { resource: MCP, authorization_servers: [ISSUER], bearer_methods_supported: ['header'], scopes_supported: [SCOPE], resource_name: 'Analysis Hub' });
  }
});

test('which tokens get in', async () => {
  const status = async (t) => (await rpc('tools/list', undefined, await t)).status;
  assert.equal(await status(token()), 200);
  // another API's token, another issuer's, an expired one, an ID token, one without the audience
  assert.equal(await status(token({ aud: 'https://other.example.com/api' })), 401);
  assert.equal(await status(token({ iss: 'https://evil.example' })), 401);
  assert.equal(await status(token({ exp: Math.floor(Date.now() / 1000) - 60 })), 401);
  assert.equal(await status(token({ token_use: 'id' })), 401);
  assert.equal(await status(token({ aud: undefined })), 401);
  assert.equal(await status(token({ sub: undefined })), 401);
  assert.equal(await status(token({ sub: '' })), 401);
  assert.equal(await status(token({ sub: 1 })), 401);
  assert.equal(await status(token({ sub: 'local' })), 401);
  // signed by someone else's key, signed with a shared secret, not signed at all, not a token
  assert.equal(await status(token({}, other.privateKey)), 401);
  assert.equal(await status(new SignJWT({ iss: ISSUER, aud: MCP, sub: 'x', scope: SCOPE }).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setExpirationTime('5m').sign(new TextEncoder().encode('a-shared-secret-of-at-least-32-bytes!!'))), 401);
  const [h, p] = (await token()).split('.');
  assert.equal(await status(`${Buffer.from(JSON.stringify({ alg: 'none', kid: 'k1' })).toString('base64url')}.${p}.`), 401);
  assert.equal(await status(`${h}.${p}.AAAA`), 401);
  assert.equal(await status('nonsense'), 401);
  // the right server but without the scope: 403, naming the scope
  const short = await rpc('tools/list', undefined, await token({ scope: 'openid' }));
  assert.equal(short.status, 403); assert.match(short.headers.get('www-authenticate'), /insufficient_scope/);
  // the refusal says nothing of the token
  const body = await (await rpc('tools/list', undefined, await token({ aud: 'https://other.example.com/api' }))).text();
  assert.match(body, /invalid_token/); assert.ok(!body.includes('other.example.com'));
});

test('a signed-in caller gets calculation and read tools, and no one else\'s state', async () => {
  const t = await token();
  const { tools } = (await (await rpc('tools/list', undefined, t)).json()).result;
  assert.deepEqual(tools.map((x) => x.name).sort(), [
    'compare_fin_types', 'current_design', 'describe_beam', 'describe_joint', 'describe_model', 'evaluate_beam',
    'evaluate_design', 'evaluate_designs', 'evaluate_joint', 'list_designs', 'optimize_beam', 'sensitivity',
    'sweep_beam', 'sweep_joint', 'sweep_setting',
  ]);
  const init = (await (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, t)).json()).result;
  assert.match(init.instructions, /^This is the hosted service/);
  assert.equal(init.serverInfo.name, 'analysis-hub');
  const r = await call('evaluate_design', { design: 'default' }, t);
  assert.equal(r.error, null); assert.ok(r.value.metrics.Rth > 0);
  assert.match((await call('current_design', {}, t)).error, /No Thermal page has sent its design/);
  assert.match((await call('evaluate_design', { design: 'current' }, t)).error, /No Thermal page has sent its design/);
  assert.match((await call('evaluate_design', { design: 'saved:mine' }, t)).error, /No saved design named/);
  assert.equal((await call('evaluate_design', { design: { base: { L: 120 } } }, t)).error, null);
  // a tool that is not offered can't be called by name
  const hidden = (await (await rpc('tools/call', { name: 'propose_design', arguments: {} }, t)).json());
  assert.ok(hidden.error || hidden.result.isError);
});

test('the local server is unchanged: no token asked, every tool offered', async () => {
  const local = express();
  local.use('/mcp', mcpRouter(createScreen(), null));
  const s = local.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).result.tools.map((x) => x.name).sort(), [
      'cancel_optimization', 'check_optimization', 'check_proposal', 'compare_fin_types', 'current_design',
      'describe_beam', 'describe_joint', 'describe_model', 'evaluate_beam', 'evaluate_design', 'evaluate_designs',
      'evaluate_joint', 'list_designs', 'optimize_beam', 'optimize_design', 'pareto_front', 'propose_design',
      'sensitivity', 'show_user', 'sweep_beam', 'sweep_joint', 'sweep_setting',
    ]);
  } finally { s.close(); }
});
