// The hosted page's sign-in (src/lib/auth.js) and its calls to the server (src/lib/api.js), without a browser: the
// page's address, its storage and fetch stand in for the browser's, and the sign-in service and the server are
// answers to fetch. PKCE against RFC 7636's own example; the sign-in page's state checked on the way back; the
// token on every hosted call, none on a local one, and one refresh on a 401 before the page counts as signed out;
// a user's state on this device forgotten on sign-out, when another user signs in and when the account is deleted,
// the device's preferences kept; another tab's sign-out followed; a server that gives no answer is not taken for the
// local one.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const storage = () => {
  const items = new Map();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k), clear: () => items.clear(),
    key: (i) => [...items.keys()][i] ?? null, get length() { return items.size; }, keys: () => [...items.keys()].sort() };
};
for (const area of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, area, { value: storage(), configurable: true, writable: true });
// the page's address: assign() is a trip to another site, replaceState a change of address in place (refused: throws),
// reload() counted; the window's listeners, by event
const at = (path) => { const u = new URL(path, page.origin); Object.assign(page, { pathname: u.pathname, search: u.search, hash: u.hash }); };
const page = { origin: 'http://localhost:3102', pathname: '/', search: '', hash: '', left: null, reloads: 0, assign(url) { this.left = url; }, reload() { this.reloads++; } };
globalThis.location = page;
let refused = () => false;
const listeners = {};
globalThis.window = {
  location: page,
  history: { replaceState: (state, title, path) => { if (refused(path)) throw new DOMException('Refused', 'SecurityError'); page.replaced = path; at(path); } },
  addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
};

const { challengeOf, randomVerifier, resetPassword, signIn, signOut, startAuth, accessToken } = await import('../src/lib/auth.js');
const { api } = await import('../src/lib/api.js');
const { useAuth } = await import('../src/state/auth.js');
const { SIGN_IN_KEPT, deleteAccount, useProfile } = await import('../src/state/profile.js');

const DOMAIN = 'https://sign-in.example.com', MCP = 'http://localhost:3102/mcp', SCOPE = `${MCP}/tools`, CLIENT = 'page-client';
const HOSTED = { mode: 'hosted', domain: DOMAIN, clientId: CLIENT, resource: MCP, scope: SCOPE };
const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (email, sub) => `${part({ alg: 'none' })}.${part({ email, sub, token_use: 'id' })}.`;

// fetch, answered by path: a value is sent as JSON with 200, a number is a bare status, a Response as it is, a
// function is called with the request (and may wait, or throw). calls: every request made, as { url, init, form }.
let routes, calls;
globalThis.fetch = async (url, init = {}) => {
  const call = { url: String(url), init, form: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null };
  calls.push(call);
  const route = Object.keys(routes).find((path) => call.url === path || call.url.startsWith(`${path}?`));
  if (!route) throw new TypeError(`Failed to fetch ${call.url}`);
  let answer = routes[route];
  if (typeof answer === 'function') answer = await answer(call);
  if (answer instanceof Response) return answer;
  return typeof answer === 'number' ? new Response(null, { status: answer }) : Response.json(answer);
};
const to = (path) => calls.filter((c) => c.url.startsWith(path));
const bearer = (call) => new Headers(call.init.headers).get('Authorization');

beforeEach(() => {
  routes = {}; calls = [];
  localStorage.clear(); sessionStorage.clear();
  at('/'); page.left = null; page.reloads = 0; refused = () => false;
});

test('PKCE: RFC 7636\'s example verifier gives its S256 challenge, and a new verifier is 43 random URL-safe characters', async () => {
  assert.equal(await challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const [a, b] = [randomVerifier(), randomVerifier()];
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
});

test('the server says which mode: local where the route is missing or with the local one, hosted with or without a sign-in', async () => {
  routes = { '/api/auth/config': 404 };
  await startAuth();
  assert.deepEqual([useAuth.getState().mode, useAuth.getState().status], ['local', 'signed-out']);
  routes = { '/api/auth/config': { mode: 'local' } };
  await startAuth();
  assert.equal(useAuth.getState().mode, 'local');
  routes = { '/api/auth/config': { mode: 'hosted' } };
  await startAuth();
  assert.deepEqual([useAuth.getState().mode, useAuth.getState().status, useAuth.getState().canSignIn], ['hosted', 'signed-out', false]);
  routes = { '/api/auth/config': HOSTED };
  await startAuth();
  assert.deepEqual([useAuth.getState().mode, useAuth.getState().status, useAuth.getState().canSignIn], ['hosted', 'signed-out', true]);
  // nothing but the configuration was asked for: no refresh token, no trip to the sign-in service
  assert.deepEqual(calls.map((c) => c.url), Array(4).fill('/api/auth/config'));
});

test('sign-in sends the code challenge, a state and the resource, and the way back checks the state before the code is exchanged', async () => {
  let n = 0;
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: () => ({ access_token: `access-${++n}`, id_token: idToken('ada@example.com'), refresh_token: 'refresh-1' }) };
  at('/beam?x=1#loads');
  await startAuth();
  await signIn();
  const sent = new URL(page.left), q = sent.searchParams, pending = JSON.parse(sessionStorage.getItem('analysis-auth-pending'));
  assert.equal(sent.origin + sent.pathname, `${DOMAIN}/oauth2/authorize`);
  assert.deepEqual(Object.fromEntries(q), {
    response_type: 'code', client_id: CLIENT, redirect_uri: 'http://localhost:3102/auth/callback', scope: `openid email ${SCOPE}`,
    state: pending.state, code_challenge: await challengeOf(pending.verifier), code_challenge_method: 'S256', resource: MCP,
  });
  assert.equal(pending.back, '/beam?x=1#loads');

  // another state: no exchange, a short status, and the page the user left
  at(`/auth/callback?code=stolen&state=${q.get('state')}x`);
  await startAuth();
  assert.equal(to(DOMAIN).length, 0);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().error], ['signed-out', 'Sign-in failed']);
  assert.equal(page.pathname + page.search + page.hash, '/beam?x=1#loads');
  assert.equal(sessionStorage.getItem('analysis-auth-pending'), null);

  // its own state: the code exchanged with the verifier, for this server
  await signIn();
  const state = new URL(page.left).searchParams.get('state'), { verifier } = JSON.parse(sessionStorage.getItem('analysis-auth-pending'));
  at(`/auth/callback?code=c1&state=${state}`);
  await startAuth();
  assert.deepEqual(to(DOMAIN).map((c) => c.form), [{
    client_id: CLIENT, resource: MCP, grant_type: 'authorization_code', code: 'c1', redirect_uri: 'http://localhost:3102/auth/callback', code_verifier: verifier,
  }]);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().email, useAuth.getState().error], ['signed-in', 'ada@example.com', null]);
  assert.equal(accessToken(), 'access-1');
  assert.equal(localStorage.getItem('analysis-auth-refresh'), 'refresh-1');
  assert.equal(page.pathname + page.search + page.hash, '/beam?x=1#loads');

  // the same way back again (a reload of the callback): its state is spent, so the code is not sent again; the
  // refresh token kept from it signs the page in
  at(`/auth/callback?code=c1&state=${state}`);
  await startAuth();
  assert.deepEqual(to(DOMAIN).map((c) => c.form.grant_type), ['authorization_code', 'refresh_token']);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().error], ['signed-in', null]);
});

test('a way back that fails: signed in still where a refresh token is kept (back from Reset password), Sign-in failed where none is', async () => {
  const grants = (call) => (call.form.grant_type === 'refresh_token' && call.form.refresh_token === 'refresh-ada'
    ? { access_token: 'access-kept', id_token: idToken('ada@example.com', 'ada') } : 400);
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: grants };
  localStorage.setItem('analysis-auth-refresh', 'refresh-ada');
  at('/profile');
  await startAuth();
  assert.equal(useAuth.getState().status, 'signed-in');
  await resetPassword();
  // the code refused at the exchange
  at(`/auth/callback?code=bad&state=${new URL(page.left).searchParams.get('state')}`);
  await startAuth();
  assert.deepEqual(to(DOMAIN).map((c) => c.form.grant_type), ['refresh_token', 'authorization_code', 'refresh_token']);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().email, useAuth.getState().error], ['signed-in', 'ada@example.com', null]);
  assert.equal(accessToken(), 'access-kept');
  assert.equal(page.pathname, '/profile');

  // no refresh token kept: the failure is said
  localStorage.removeItem('analysis-auth-refresh');
  await signIn();
  at(`/auth/callback?code=bad&state=${new URL(page.left).searchParams.get('state')}`);
  await startAuth();
  assert.deepEqual([useAuth.getState().status, useAuth.getState().error], ['signed-out', 'Sign-in failed']);
  assert.equal(page.pathname, '/profile');
});

test('Reset password goes to the managed login\'s /forgotPassword with what a sign-in sends, and comes back as a sign-in does', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'access-r', id_token: idToken('ada@example.com', 'ada'), refresh_token: 'refresh-r' } };
  at('/profile');
  await startAuth();
  await resetPassword();
  const sent = new URL(page.left), q = sent.searchParams, pending = JSON.parse(sessionStorage.getItem('analysis-auth-pending'));
  assert.equal(sent.origin + sent.pathname, `${DOMAIN}/forgotPassword`);
  assert.deepEqual([q.get('client_id'), q.get('response_type'), q.get('redirect_uri')], [CLIENT, 'code', 'http://localhost:3102/auth/callback']);
  assert.deepEqual([q.get('state'), q.get('code_challenge'), q.get('code_challenge_method'), q.get('resource')], [pending.state, await challengeOf(pending.verifier), 'S256', MCP]);
  assert.equal(pending.back, '/profile');
  // the password reset, the service signs the user in and sends them back with a code
  at(`/auth/callback?code=r1&state=${q.get('state')}`);
  await startAuth();
  assert.deepEqual(to(DOMAIN).map((c) => [c.form.grant_type, c.form.code, c.form.code_verifier]), [['authorization_code', 'r1', pending.verifier]]);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().email], ['signed-in', 'ada@example.com']);
  assert.equal(page.pathname, '/profile');
});

test('api: a local call goes as it is, with no token', async () => {
  routes = { '/api/auth/config': { mode: 'local' }, '/api/orgs': [] };
  await startAuth();
  const init = { headers: { 'Content-Type': 'application/json' } };
  assert.equal((await api('/api/orgs', init)).status, 200);
  assert.equal(to('/api/orgs')[0].init, init);
  assert.equal(bearer(to('/api/orgs')[0]), null);
});

test('api: hosted, every call carries the token; a 401 refreshes it once and sends the call again', async () => {
  let n = 0, refused = true;
  routes = {
    '/api/auth/config': HOSTED,
    [`${DOMAIN}/oauth2/token`]: () => ({ access_token: `access-${++n}`, id_token: idToken('ada@example.com') }),
    '/api/orgs': (call) => (bearer(call) === 'Bearer access-1' && refused ? 401 : [{ id: 'o1' }]),
  };
  localStorage.setItem('analysis-auth-refresh', 'refresh-1');
  await startAuth();
  // signed in from the refresh token kept on this device, for this server
  assert.deepEqual(to(DOMAIN).map((c) => c.form), [{ client_id: CLIENT, resource: MCP, grant_type: 'refresh_token', refresh_token: 'refresh-1' }]);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().email], ['signed-in', 'ada@example.com']);

  const res = await api('/api/orgs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 200);
  assert.deepEqual(to('/api/orgs').map(bearer), ['Bearer access-1', 'Bearer access-2']);
  assert.equal(new Headers(to('/api/orgs')[1].init.headers).get('Content-Type'), 'application/json');
  assert.equal(to('/api/orgs')[1].init.body, '{}');
  assert.equal(to(DOMAIN).length, 2);
  refused = false;
  await api('/api/orgs');
  assert.equal(bearer(to('/api/orgs').at(-1)), 'Bearer access-2');
  assert.equal(to(DOMAIN).length, 2);
});

test('api: a second 401 after the refresh signs the page out, and then nothing is sent', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'wrong-audience' }, '/api/orgs': 401 };
  localStorage.setItem('analysis-auth-refresh', 'refresh-1');
  await startAuth();
  assert.equal(useAuth.getState().status, 'signed-in');
  assert.equal((await api('/api/orgs')).status, 401);
  assert.equal(to('/api/orgs').length, 2);
  assert.equal(to(DOMAIN).length, 2);
  assert.deepEqual([useAuth.getState().status, useAuth.getState().email], ['signed-out', null]);
  assert.equal(localStorage.getItem('analysis-auth-refresh'), null);
  await assert.rejects(api('/api/orgs'), { status: 401 });
  assert.equal(to('/api/orgs').length, 2);
});

test('api: a refresh token the sign-in service refuses is dropped, and the page starts signed out', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: 400 };
  localStorage.setItem('analysis-auth-refresh', 'expired');
  await startAuth();
  assert.equal(useAuth.getState().status, 'signed-out');
  assert.equal(localStorage.getItem('analysis-auth-refresh'), null);
  await assert.rejects(api('/api/screen', { method: 'PUT' }), { status: 401 });
  assert.equal(to('/api/screen').length, 0);
});

// What a user leaves on this device, and the device's own preferences.
const USER_STATE = { 'analysis-projects-v1': '{"org":"o1","open":{"beam":{"id":"c1"}}}', 'analysis-cfd-setup': '{"part":"p1"}',
  'analysis-heatsink-v1': '{}', 'analysis-beam-v1': '{}', 'analysis-joint-v1': '{}' };
const DEVICE = { 'analysis-theme': 'light', 'analysis-beam-units': '"us"' };
const keep = (items) => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); };

test('sign-out forgets the user on this device, their state and their sign-in, and keeps the device\'s preferences', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'a', id_token: idToken('ada@example.com', 'ada') }, [`${DOMAIN}/oauth2/revoke`]: {} };
  keep({ ...USER_STATE, ...DEVICE, 'analysis-auth-refresh': 'refresh-ada', 'analysis-auth-user': 'ada' });
  sessionStorage.setItem('analysis-auth-pending', '{}');
  assert.equal(await startAuth(), true);
  assert.equal(page.reloads, 0);
  await signOut();
  assert.deepEqual(to(`${DOMAIN}/oauth2/revoke`).map((c) => c.form), [{ token: 'refresh-ada', client_id: CLIENT }]);
  assert.deepEqual(localStorage.keys(), Object.keys(DEVICE).sort());
  assert.deepEqual(sessionStorage.keys(), []);
  assert.equal(new URL(page.left).pathname, '/logout');
});

test('deleting the account: the confirmed call, then the user forgotten here and the sign-in service\'s session ended with no revoke; a refusal changes nothing, and a sign-in not removed leaves the way to ask again', async () => {
  let reply;
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'a', id_token: idToken('ada@example.com', 'ada') },
    [`${DOMAIN}/oauth2/revoke`]: {}, '/api/me': () => reply() };
  keep({ ...USER_STATE, ...DEVICE, 'analysis-auth-refresh': 'refresh-ada', 'analysis-auth-user': 'ada' });
  assert.equal(await startAuth(), true);
  // refused: the server's message, and the user still here
  reply = () => Response.json({ error: 'Make another owner first: Acme.' }, { status: 409 });
  assert.equal(await deleteAccount(), false);
  assert.deepEqual([useProfile.getState().deleting, useProfile.getState().deleteError], [false, 'Make another owner first: Acme.']);
  assert.deepEqual([page.left, localStorage.getItem('analysis-auth-refresh'), useAuth.getState().status], [null, 'refresh-ada', 'signed-in']);
  // deleted, but its sign-in not: said so, and the user kept signed in here, so the same button can ask again
  reply = () => Response.json({ deleted: true, signIn: false });
  assert.equal(await deleteAccount(), false);
  assert.deepEqual([useProfile.getState().deleting, useProfile.getState().deleteError], [false, SIGN_IN_KEPT]);
  assert.deepEqual([page.left, localStorage.getItem('analysis-auth-refresh'), useAuth.getState().status], [null, 'refresh-ada', 'signed-in']);
  // deleted: forgotten, signed out, and off to end the sign-in service's session, which comes back to the home page
  reply = () => Response.json({ deleted: true, signIn: true });
  assert.equal(await deleteAccount(), true);
  assert.deepEqual(to('/api/me').map((c) => [c.init.method, JSON.parse(c.init.body), bearer(c)]), Array(3).fill(['DELETE', { confirm: 'delete' }, 'Bearer a']));
  assert.deepEqual([useProfile.getState().deleting, useProfile.getState().deleteError], [false, null]);
  assert.deepEqual(to(`${DOMAIN}/oauth2/revoke`), []);
  assert.deepEqual(localStorage.keys(), Object.keys(DEVICE).sort());
  assert.equal(useAuth.getState().status, 'signed-out');
  const logout = new URL(page.left);
  assert.deepEqual([logout.origin + logout.pathname, logout.searchParams.get('client_id'), logout.searchParams.get('logout_uri')], [`${DOMAIN}/logout`, CLIENT, `${page.origin}/`]);
});

test('another user signing in on this device: the last one\'s state is forgotten and the page loads again', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'a', id_token: idToken('bo@example.com', 'bo'), refresh_token: 'refresh-bo' } };
  keep({ ...USER_STATE, ...DEVICE, 'analysis-auth-user': 'ada' });
  at('/beam');
  await startAuth();
  await signIn();
  at(`/auth/callback?code=c1&state=${new URL(page.left).searchParams.get('state')}`);
  // (not rendered: it loads again, from the storage left)
  assert.equal(await startAuth(), false);
  assert.equal(page.reloads, 1);
  assert.equal(page.pathname, '/beam');
  assert.deepEqual(localStorage.keys(), [...Object.keys(DEVICE), 'analysis-auth-refresh', 'analysis-auth-user'].sort());
  assert.deepEqual([localStorage.getItem('analysis-auth-refresh'), localStorage.getItem('analysis-auth-user')], ['refresh-bo', 'bo']);

  // loaded again: the same user, nothing more forgotten
  keep({ 'analysis-beam-v1': '{"span":3}' });
  assert.equal(await startAuth(), true);
  assert.equal(page.reloads, 1);
  assert.equal(localStorage.getItem('analysis-beam-v1'), '{"span":3}');
});

test('the same user, or a first sign-in on this device, keeps what the page holds', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'a', id_token: idToken('ada@example.com', 'ada'), refresh_token: 'refresh-ada' } };
  // first: work done signed out, then Sign in (from Save) to keep it
  keep({ ...USER_STATE, ...DEVICE });
  await startAuth();
  await signIn();
  at(`/auth/callback?code=c1&state=${new URL(page.left).searchParams.get('state')}`);
  assert.equal(await startAuth(), true);
  assert.equal(page.reloads, 0);
  for (const key of Object.keys(USER_STATE)) assert.equal(localStorage.getItem(key), USER_STATE[key], key);
  assert.equal(localStorage.getItem('analysis-auth-user'), 'ada');
  // again, as the same user
  await signIn();
  at(`/auth/callback?code=c2&state=${new URL(page.left).searchParams.get('state')}`);
  assert.equal(await startAuth(), true);
  assert.equal(page.reloads, 0);
  for (const key of Object.keys(USER_STATE)) assert.equal(localStorage.getItem(key), USER_STATE[key], key);
});

test('a server that gives no answer is asked once more, then taken as hosted with no sign-in, never as the local one', async () => {
  const hosted = () => [useAuth.getState().mode, useAuth.getState().status, useAuth.getState().canSignIn];
  for (const failure of [503, () => { throw new TypeError('Failed to fetch'); }, () => { throw new DOMException('Timed out', 'TimeoutError'); }]) {
    calls = [];
    routes = { '/api/auth/config': failure };
    assert.equal(await startAuth(), true);
    assert.deepEqual(hosted(), ['hosted', 'signed-out', false]);
    assert.equal(to('/api/auth/config').length, 2);
    // and nothing goes out without a token
    await assert.rejects(api('/api/screen', { method: 'PUT' }), { status: 401 });
    assert.equal(to('/api/screen').length, 0);
  }
  // a cold start: the second answer is the server's
  let tries = 0;
  routes = { '/api/auth/config': () => (++tries === 1 ? 502 : HOSTED) };
  await startAuth();
  assert.deepEqual(hosted(), ['hosted', 'signed-out', true]);
  // the route missing: a 404, or a page in place of JSON (a static build, Vite's preview): the local page, asked once
  for (const missing of [404, () => new Response('<!DOCTYPE html><html></html>', { headers: { 'Content-Type': 'text/html' } })]) {
    calls = [];
    routes = { '/api/auth/config': missing };
    await startAuth();
    assert.equal(useAuth.getState().mode, 'local');
    assert.equal(to('/api/auth/config').length, 1);
  }
});

test('another tab signing out or in as someone else: this tab loads again; other keys and a cleared session store do not', async () => {
  routes = { '/api/auth/config': HOSTED };
  await startAuth();
  await startAuth();
  // (one listener, however often the page starts)
  assert.equal(listeners.storage.length, 1);
  const [onStorage] = listeners.storage;
  onStorage({ key: 'analysis-beam-v1', storageArea: localStorage });
  onStorage({ key: null, storageArea: sessionStorage });
  assert.equal(page.reloads, 0);
  onStorage({ key: 'analysis-auth-user', storageArea: localStorage });
  onStorage({ key: null, storageArea: localStorage });
  assert.equal(page.reloads, 2);
});

test('the way back goes only to an address on this site, and an address the browser refuses still renders the page', async () => {
  routes = { '/api/auth/config': HOSTED, [`${DOMAIN}/oauth2/token`]: { access_token: 'a', id_token: idToken('ada@example.com', 'ada') } };
  for (const [back, landed] of [['/\\evil.example', '/'], ['//evil.example', '/'], ['/beam', '/beam']]) {
    sessionStorage.setItem('analysis-auth-pending', JSON.stringify({ verifier: 'v', state: 's', back }));
    at('/auth/callback?code=c&state=s');
    assert.equal(await startAuth(), true);
    // (as given to the browser, which reads /\ as //)
    assert.equal(page.replaced, landed, back);
  }
  refused = (path) => path !== '/';
  sessionStorage.setItem('analysis-auth-pending', JSON.stringify({ verifier: 'v', state: 's', back: '/beam' }));
  at('/auth/callback?code=c&state=s');
  assert.equal(await startAuth(), true);
  assert.equal(page.pathname, '/');
  assert.equal(useAuth.getState().status, 'signed-in');
});

test('api: two calls refused together refresh once; the second is sent again with the first one\'s new token', async () => {
  let n = 0, release;
  const held = new Promise((r) => { release = r; });
  routes = {
    '/api/auth/config': HOSTED,
    [`${DOMAIN}/oauth2/token`]: () => ({ access_token: `access-${++n}`, id_token: idToken('ada@example.com', 'ada') }),
    '/api/a': (call) => (bearer(call) === 'Bearer access-1' ? 401 : {}),
    // b's 401 arrives after a's refresh is done
    '/api/b': async (call) => { if (bearer(call) !== 'Bearer access-1') return {}; await held; return 401; },
  };
  localStorage.setItem('analysis-auth-refresh', 'refresh-1');
  await startAuth();
  const a = api('/api/a'), b = api('/api/b');
  assert.equal((await a).status, 200);
  release();
  assert.equal((await b).status, 200);
  assert.equal(to(DOMAIN).length, 2);
  assert.deepEqual(to('/api/b').map(bearer), ['Bearer access-1', 'Bearer access-2']);
});

test('api: the sign-in service not reached on a 401: signed out, and the refresh token kept for the next load', async () => {
  let tries = 0;
  routes = {
    '/api/auth/config': HOSTED,
    [`${DOMAIN}/oauth2/token`]: () => { if (++tries > 1) throw new TypeError('Failed to fetch'); return { access_token: 'a1', id_token: idToken('ada@example.com', 'ada') }; },
    '/api/orgs': 401,
  };
  localStorage.setItem('analysis-auth-refresh', 'refresh-1');
  await startAuth();
  assert.equal(useAuth.getState().status, 'signed-in');
  assert.equal((await api('/api/orgs')).status, 401);
  assert.equal(to('/api/orgs').length, 1);
  assert.equal(useAuth.getState().status, 'signed-out');
  assert.equal(localStorage.getItem('analysis-auth-refresh'), 'refresh-1');
});

test('api: a refresh mid-session that comes back as another user forgets the last one\'s state and loads the page again', async () => {
  let n = 0;
  routes = {
    '/api/auth/config': HOSTED,
    [`${DOMAIN}/oauth2/token`]: () => (++n === 1 ? { access_token: 'a1', id_token: idToken('ada@example.com', 'ada') } : { access_token: 'b1', id_token: idToken('bo@example.com', 'bo') }),
    '/api/orgs': (call) => (bearer(call) === 'Bearer a1' ? 401 : []),
  };
  keep({ ...USER_STATE, ...DEVICE, 'analysis-auth-refresh': 'refresh-1', 'analysis-auth-user': 'ada' });
  assert.equal(await startAuth(), true);
  assert.equal(page.reloads, 0);
  await api('/api/orgs');
  assert.equal(page.reloads, 1);
  assert.deepEqual(localStorage.keys(), [...Object.keys(DEVICE), 'analysis-auth-refresh', 'analysis-auth-user'].sort());
  assert.equal(localStorage.getItem('analysis-auth-user'), 'bo');
});
