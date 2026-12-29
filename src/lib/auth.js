// The hosted page's sign-in (server/auth.js checks the tokens). The server says how (GET /api/auth/config): the local
// server has none; a hosted one names its sign-in domain, the page's app client (public, no secret), the resource
// the tokens are issued for (its MCP URL, RFC 8707) and the scope they carry. Signing in is the authorization code
// flow with PKCE (S256, RFC 7636) and a random state, done with Web Crypto: the page goes to <domain>/oauth2/authorize
// and comes back to /auth/callback, which startAuth handles before the page renders, exchanging the code at
// <domain>/oauth2/token and then putting back the address the user left from.
//
// Where the tokens are kept, a deliberate choice: the access and ID tokens in memory only, so they go with the tab;
// the refresh token in localStorage, so a reload or another tab is signed in again without a trip to the sign-in
// page. The cost is that a script running in the page could read the refresh token. The email is read from the ID
// token's claims, unchecked, for display only; the server checks the access token on every call.
//
// The page keeps a user's state on this device (the analysis-* keys: the calculators' designs, the CFD set-up and its
// uploaded part, the projects picked and the calculations open). It is forgotten on sign-out, and when the user signed
// in is not the last one on this device (the ID token's sub). The device's own preferences stay. A first sign-in keeps
// what was done signed out: it was the same person, signing in to save it.
import { useAuth } from '../state/auth.js';
import { DEMO } from './demo.js';
import { replace } from './route.js';

export const CALLBACK = '/auth/callback';
const REFRESH = 'analysis-auth-refresh', PENDING = 'analysis-auth-pending', LAST_USER = 'analysis-auth-user';
// the device's preferences, which outlast its users: the colour theme (hooks/useTheme.js), the beam's units (state/beam.js)
const DEVICE = new Set(['analysis-theme', 'analysis-beam-units']);
const FAILED = 'Sign-in failed';
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

// the server's sign-in settings, when it offers the page one; the tokens of the user signed in
let config = null, tokens = { access: null, id: null };

// (storage can be missing or blocked: a sign-in then lasts as long as the tab)
const read = (area, key) => { try { return globalThis[area]?.getItem(key) ?? null; } catch { return null; } };
const write = (area, key, value) => {
  try { if (value == null) globalThis[area]?.removeItem(key); else globalThis[area]?.setItem(key, value); } catch { /* blocked */ }
};
const timeout = (ms) => globalThis.AbortSignal?.timeout?.(ms);

// Every analysis-* key in both storage areas but the device's preferences (and the refresh token, if keepRefresh:
// the one just issued to the new user).
export function forgetUser({ keepRefresh = false } = {}) {
  for (const area of ['localStorage', 'sessionStorage']) {
    try {
      const store = globalThis[area];
      if (!store) continue;
      const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
      for (const key of keys) if (key?.startsWith('analysis-') && !DEVICE.has(key) && !(keepRefresh && key === REFRESH)) store.removeItem(key);
    } catch { /* blocked */ }
  }
}

// The stores read this device's state when the page loaded, before the sign-in said who it is: after another user's
// is forgotten, the page loads again from the storage left (startAuth then does not render).
let reloading = false;
const startOver = () => { reloading = true; globalThis.location.reload(); };

// Another tab signed out, or signed in as someone else (the last user changed, or its storage was cleared): this tab
// loads again, so it neither writes the last user's state back nor saves it into the next user's account.
let listening = false;
function followOtherTabs() {
  if (listening || !globalThis.window?.addEventListener) return;
  listening = true;
  window.addEventListener('storage', (e) => {
    if (e.storageArea && e.storageArea !== globalThis.localStorage) return;
    if (e.key === LAST_USER || e.key === null) startOver();
  });
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// PKCE: a verifier of 32 random bytes (43 characters), and its S256 challenge
export const randomVerifier = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const challengeOf = async (verifier) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

// a JWT's claims, unchecked
function claims(jwt) {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch { return {}; }
}

// an address on this site to come back to; anything else is the home page (a browser reads /\host as //host)
const ownPath = (path) => typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') && !path.startsWith(CALLBACK) ? path : '/';
const here = () => { const { pathname, search, hash } = globalThis.location; return pathname + search + hash; };
const redirectUri = () => globalThis.location.origin + CALLBACK;

export const accessToken = () => tokens.access;

async function tokenRequest(params) {
  const res = await fetch(`${config.domain}/oauth2/token`, {
    method: 'POST', headers: FORM, signal: timeout(15000),
    body: new URLSearchParams({ client_id: config.clientId, resource: config.resource, ...params }),
  });
  const body = await res.json().catch(() => ({}));
  // refused (the code or refresh token is no good), as against not reached
  if (!res.ok || !body.access_token) throw Object.assign(new Error(body.error || `The sign-in service answered ${res.status}.`), { refused: true });
  return body;
}

// → whether this is another user than the last one on this device, whose state is then forgotten
function signedIn(body) {
  tokens = { access: body.access_token, id: body.id_token ?? tokens.id };
  if (body.refresh_token) write('localStorage', REFRESH, body.refresh_token);
  const user = claims(tokens.id).sub ?? claims(tokens.access).sub ?? null, last = read('localStorage', LAST_USER);
  const other = !!user && !!last && user !== last;
  if (other) forgetUser({ keepRefresh: true });
  if (user && user !== last) write('localStorage', LAST_USER, user);
  useAuth.setState({ status: 'signed-in', email: claims(tokens.id).email ?? null, error: null });
  return other;
}

// The page signed out where it stands: the tokens dropped, and the refresh token too unless keep (one that gets
// tokens the server refuses is no use; one the sign-in service could not be asked about may still be).
export function signedOut({ keep = false } = {}) {
  tokens = { access: null, id: null };
  if (!keep) write('localStorage', REFRESH, null);
  useAuth.setState({ status: 'signed-out', email: null });
}

// A new access token from the refresh token (the resource named again, so it is issued for this server), one request
// at a time: → whether the page is signed in. A refresh token that is refused is dropped; one that could not be
// sent (the sign-in service not reached) is kept for the next try.
let refreshing = null;
export function refresh() {
  refreshing ??= (async () => {
    const token = read('localStorage', REFRESH);
    if (!config || !token) return false;
    try {
      if (signedIn(await tokenRequest({ grant_type: 'refresh_token', refresh_token: token }))) startOver();
      return true;
    } catch (e) {
      if (e.refused) write('localStorage', REFRESH, null);
      return false;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// To a page of the sign-in service's that ends in a sign-in, to come back to back.
async function toSignIn(page, back) {
  if (!config) return;
  const verifier = randomVerifier(), state = randomVerifier();
  write('sessionStorage', PENDING, JSON.stringify({ verifier, state, back: ownPath(back) }));
  useAuth.setState({ error: null });
  const query = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: redirectUri(),
    scope: ['openid', 'email', config.scope].filter(Boolean).join(' '), state,
    code_challenge: await challengeOf(verifier), code_challenge_method: 'S256', resource: config.resource,
  });
  globalThis.location.assign(`${config.domain}${page}?${query}`);
}

// To the sign-in page, to come back to back (the address on screen).
export const signIn = (back = here()) => toSignIn('/oauth2/authorize', back);

// To the managed login's page that resets the password by email. It signs the user in at the end, so it is sent
// what a sign-in is (the state and the code challenge as well as the client, the code and the callback), and comes
// back the way a sign-in does, to back.
export const resetPassword = (back = here()) => toSignIn('/forgotPassword', back);

// Back from the sign-in page: the state must be the one this tab sent, then the code is exchanged for the tokens.
// If that fails, a refresh token kept from before (a user signed in already, back from Reset password) still signs
// the page in; only without one is the sign-in said to have failed. The address the user left from is put back
// either way.
async function finishSignIn() {
  const query = new URLSearchParams(globalThis.location.search);
  let pending = null;
  try { pending = JSON.parse(read('sessionStorage', PENDING)); } catch { /* none */ }
  write('sessionStorage', PENDING, null);
  let ok = false, other = false;
  if (pending?.state && query.get('state') === pending.state && query.get('code')) {
    try {
      other = signedIn(await tokenRequest({ grant_type: 'authorization_code', code: query.get('code'), redirect_uri: redirectUri(), code_verifier: pending.verifier }));
      ok = true;
    } catch { /* failed: said below */ }
  }
  if (!ok && !await refresh()) useAuth.setState({ status: 'signed-out', email: null, error: FAILED });
  // (an address the browser will not take leaves the home page, and the page still renders)
  try { replace(ownPath(pending?.back)); } catch { try { replace('/'); } catch { /* the address stays */ } }
  if (other) startOver();
}

// What the server offers the page, asked twice at most: { mode: 'local' } where the route is missing (a 404, or a
// page in place of JSON: a static build, Vite's preview), the server's answer, or null when it gave none (a 5xx,
// a timeout, a cold start, not reached).
async function askServer() {
  for (let tries = 0; tries < 2; tries++) {
    try {
      const res = await fetch('/api/auth/config', { cache: 'no-store', signal: timeout(10000) });
      if (res.status === 404) return { mode: 'local' };
      if (!res.ok) continue;
      const body = await res.json().catch(() => ({ mode: 'local' }));
      if (body?.mode === 'local' || body?.mode === 'hosted') return body;
    } catch { /* not reached, or too slow */ }
  }
  return null;
}

// Before the page renders: what the server offers, then the return from the sign-in page, or a sign-in kept from
// before. A server that gave no answer is taken as hosted, with no sign-in: nothing is sent without a token. Never
// fails. → whether to render the page (not while it loads again for another user).
export async function startAuth() {
  if (DEMO) return true;
  config = null;
  tokens = { access: null, id: null };
  reloading = false;
  const offered = await askServer();
  if (offered?.mode === 'local') {
    useAuth.setState({ mode: 'local', status: 'signed-out', email: null, canSignIn: false, error: null, billing: false });
    return true;
  }
  config = offered?.clientId && offered.domain ? offered : null;
  useAuth.setState({ mode: 'hosted', status: 'loading', email: null, canSignIn: !!config, error: null, billing: !!config?.billing });
  followOtherTabs();
  if (config && globalThis.location.pathname === CALLBACK) await finishSignIn();
  else if (!config || !await refresh()) useAuth.setState({ status: 'signed-out' });
  return !reloading;
}

// Signed out on this device and at the sign-in service: the refresh token revoked there, the user forgotten here
// (their sign-in and their state; the device's other tabs see the last user go, and load again), then the sign-in
// service's own session ended, which comes back to the home page. revoke: false skips the revoke, for an account
// just deleted, whose sign-in is already gone (state/profile.js).
export async function signOut({ revoke = true } = {}) {
  if (!config) return;
  const token = revoke && read('localStorage', REFRESH);
  if (token) {
    await fetch(`${config.domain}/oauth2/revoke`, { method: 'POST', headers: FORM, signal: timeout(5000),
      body: new URLSearchParams({ token, client_id: config.clientId }) }).catch(() => { /* it expires on its own */ });
  }
  forgetUser();
  signedOut();
  const query = new URLSearchParams({ client_id: config.clientId, logout_uri: `${globalThis.location.origin}/` });
  globalThis.location.assign(`${config.domain}/logout?${query}`);
}
