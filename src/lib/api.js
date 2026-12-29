// Every call from the page to the server's /api: fetch's arguments, fetch's answer. Hosted, the call carries the
// signed-in user's access token (lib/auth.js); a 401 (the token expired, or the server would not take it) gets one
// refresh of the token and the call once more, and a second 401 signs the page out. Hosted and signed out, nothing is
// sent: the call fails at once, as the server would have refused it. A call whose token was replaced while it was out
// (another call's refresh) is sent again with the new one, without a refresh of its own. The local server takes the
// call as it is.
import { needsSignIn, useAuth } from '../state/auth.js';
import { accessToken, refresh, signedOut } from './auth.js';
import { DEMO } from './demo.js';

export async function api(path, init = {}) {
  if (DEMO) throw new Error('The demo has no server.');
  const auth = useAuth.getState();
  if (auth.mode !== 'hosted') return fetch(path, init);
  if (needsSignIn(auth)) throw Object.assign(new Error('Sign in to do that.'), { status: 401 });
  const send = (token) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(path, { ...init, headers });
  };
  const token = accessToken(), first = await send(token);
  if (first.status !== 401) return first;
  // (signed out by another call meanwhile)
  if (needsSignIn(useAuth.getState())) return first;
  // (a refresh token the sign-in service did not answer for is kept, for the next page load)
  if (accessToken() === token && !await refresh()) { signedOut({ keep: true }); return first; }
  const again = await send(accessToken());
  if (again.status === 401) signedOut();
  return again;
}

// A call with a JSON body, if any, and a JSON answer: → the answer, or throws the server's error (its message and
// status).
export async function apiJSON(path, method = 'GET', body) {
  const res = await api(path, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }), data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'The server could not do that.'), { status: res.status });
  return data;
}
