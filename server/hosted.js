// The hosted routes share a database. The OAuth subject binds each call to its own projects and screens.
import express from 'express';
import { pageAuthRouter } from './auth.js';
import { cognitoSignIn } from './cognito.js';
import { savedDesigns } from './library.js';
import { deletionSteps, meRouter } from './me.js';
import { hostedMcpRouter } from './mcp.js';
import { projectsRouter } from './projects.js';
import { hostedScreenRouter, screenState } from './screen.js';
import { createStore } from './store.js';
import { createTokens } from './tokens.js';
import { createWorkspace } from './workspace.js';

const RECENT_USERS = 256;
const userOf = (req) => req.auth.extra.sub;

// Makes a new user's own organization, once. The users row (server/pg.js) is the claim: it commits together with
// the organization and its first project, so of several servers that see a user's first request at the same moment
// one makes them and the others find the row. A server remembers the users it has seen lately, so their later
// requests ask nothing. A deleted account keeps its row for good (a tombstone once purged), so nothing is made for it
// again.
function enrollment(db) {
  const recent = new Map();
  return (user) => {
    let ready = recent.get(user);
    if (!ready) {
      ready = (async () => {
        if ((await db.query('SELECT 1 FROM users WHERE id = $1', [user])).length) return;
        await db.tx(async (q) => {
          const made = await q.run('INSERT INTO users (id, created_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [user, new Date().toISOString()]);
          if (made) await createWorkspace({ ...q, tx: (fn) => fn(q) }).enter(user, 'Personal');
        });
      })().catch((e) => {
        if (recent.get(user) === ready) recent.delete(user);
        throw e;
      });
    }
    recent.delete(user);
    recent.set(user, ready);
    if (recent.size > RECENT_USERS) recent.delete(recent.keys().next().value);
    return ready;
  };
}

// A deleted account (DELETE /api/me) is refused on every call, as soon as the token is checked, for good: its access
// token can outlive its sign-in by up to an hour, and a sign-in Cognito failed to delete can outlive the account. One read of the user's row by its key per call, not the enrollment's memory,
// since a deletion made on one server must hold at once on all the others. The answer is the guard's own 401 (an
// invalid token, for an MCP client), saying why. `allowed(req)`: a call let through all the same (deleting the account
// again, to finish it: server/me.js).
function refuseDeleted(db, auth, allowed = () => false) {
  const challenge = ['Bearer error="invalid_token"', 'error_description="Account deleted"',
    ...(auth.config.scope ? [`scope="${auth.config.scope}"`] : []), `resource_metadata="${auth.metadataUrl}"`].join(', ');
  return async (req, res, next) => {
    if (allowed(req)) return next();
    let deleted;
    try {
      deleted = (await db.query('SELECT deleted_at FROM users WHERE id = $1', [userOf(req)]))[0]?.deleted_at;
    } catch (e) {
      console.error('account check', e);
      return res.status(500).json({ error: 'The server could not do that.' });
    }
    if (!deleted) return next();
    res.set('WWW-Authenticate', challenge).status(401).json({ error: 'Account deleted' });
  };
}

// deleteSignIn(username): deletes the person's sign-in when their account is deleted; by default from the Cognito user
// pool that issues the tokens (server/cognito.js).
export async function mountHosted(app, db, workspace, auth, { deleteSignIn = cognitoSignIn(auth.config.issuer) } = {}) {
  const ensureUser = enrollment(db), store = createStore(db);
  const live = refuseDeleted(db, auth), liveOrDeleting = refuseDeleted(db, auth, (req) => req.method === 'DELETE' && req.path === '/me');
  const enter = async (req, res, next) => { await ensureUser(userOf(req)); next(); };
  const api = express.Router();
  api.get('/health', (req, res) => res.json({ ok: true }));
  // (before the guard: the page reads it to sign in)
  api.use(pageAuthRouter(auth.config));
  api.use(auth.guard, liveOrDeleting);
  api.use(projectsRouter(workspace, userOf, { before: [enter], orgs: workspace.orgs, tokens: createTokens(db) }));
  api.use(meRouter(db, userOf, { before: [enter], workspace, steps: deletionSteps({ deleteSignIn }) }));
  api.use(hostedScreenRouter((req) => store.of(userOf(req)), enter));
  api.use((req, res) => res.status(404).json({ error: 'Not part of the hosted service yet.' }));
  app.use(auth.metadata);
  app.use('/api', api);
  app.use('/mcp', hostedMcpRouter(auth, async (req) => {
    const user = userOf(req);
    await ensureUser(user);
    return screenState(store.of(user), savedDesigns(workspace, user));
  }, [live]));
}
