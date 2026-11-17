// Hosted mode's sign-in (server/auth.js) over HTTP, against a signing key made here: what an MCP client meets with no
// token (the 401 challenge and the metadata that says where to sign in), which tokens get in, and what a signed-in
// caller is then offered (the stateless tools only).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth } from '../server/auth.js';
import { mcpRouter } from '../server/mcp.js';
import { createScreen } from '../server/screen.js';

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
const screen = createScreen();
screen.store.putScreen({ secret: 'another user\'s design' });
const app = express();
app.use(auth.metadata);
app.use('/mcp', mcpRouter(screen, null, auth));
const server = app.listen(0, '127.0.0.1');
after(() => server.close());
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const rpc = (method, params, bearer) => fetch(`${base}/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const call = async (name, args, bearer) => { const r = (await (await rpc('tools/call', { name, arguments: args }, bearer)).json()).result; return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) }; };

test('the configuration: off without an issuer, and strict about its URLs', () => {
  assert.equal(authConfig({}), null); assert.equal(hostedAuth(null), null);
  assert.deepEqual(cfg, { issuer: ISSUER, resource: MCP, jwksUri: `${ISSUER}/.well-known/jwks.json`, scope: SCOPE });
  assert.throws(() => authConfig({ AUTH_ISSUER: ISSUER }), /MCP_URL/);
  assert.throws(() => authConfig({ AUTH_ISSUER: 'http://issuer.example', MCP_URL: MCP }), /https/);
  assert.throws(() => authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: 'not a url' }), /MCP_URL/);
  assert.equal(authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: 'http://localhost:3100/mcp' }).resource, 'http://localhost:3100/mcp');
});

test('no token: a 401 that says where the metadata is, and the metadata names the authorization server', async () => {
  const r = await rpc('tools/list');
  assert.equal(r.status, 401);
  const challenge = r.headers.get('www-authenticate');
  assert.match(challenge, /^Bearer /); assert.match(challenge, /resource_metadata="https:\/\/app\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/); assert.ok(challenge.includes(`scope="${SCOPE}"`));
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    const doc = await (await fetch(base + path)).json();
    // resource is the MCP URL exactly as a user enters it; the first authorization server is the one used
    assert.deepEqual(doc, { resource: MCP, authorization_servers: [ISSUER], bearer_methods_supported: ['header'], scopes_supported: [SCOPE], resource_name: 'Heat sink designer' });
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

test('a signed-in caller gets the stateless tools, and no one else\'s state', async () => {
  const t = await token();
  const { tools } = (await (await rpc('tools/list', undefined, t)).json()).result;
  assert.deepEqual(tools.map((x) => x.name).sort(), ['compare_fin_types', 'describe_model', 'evaluate_design', 'evaluate_designs', 'sensitivity', 'sweep_setting']);
  const init = (await (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, t)).json()).result;
  assert.match(init.instructions, /^This is the hosted service/);
  // no design given: the default, not the design on some page
  const r = await call('evaluate_design', {}, t);
  assert.equal(r.error, null); assert.ok(r.value.metrics.Rth > 0);
  // neither the page's design nor a saved one (this server was given no library: test/library.test.js has one)
  assert.match((await call('evaluate_design', { design: 'current' }, t)).error, /no link to your page/);
  assert.match((await call('evaluate_design', { design: 'saved:mine' }, t)).error, /keeps no saved designs/);
  assert.equal((await call('evaluate_design', { design: { base: { L: 120 } } }, t)).error, null);
  // a tool that is not offered can't be called by name
  const hidden = (await (await rpc('tools/call', { name: 'current_design', arguments: {} }, t)).json());
  assert.ok(hidden.error || hidden.result.isError);
  assert.ok(!JSON.stringify(hidden).includes('another user'));
});

test('the local server is unchanged: no token asked, every tool offered', async () => {
  const local = express();
  local.use('/mcp', mcpRouter(createScreen(), null));
  const s = local.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).result.tools.length, 15);
  } finally { s.close(); }
});
