// The hosted routes share a database. The OAuth subject binds each call to its own projects and screens.
import express from 'express';
import { pageAuthRouter } from './auth.js';
import { savedDesigns } from './library.js';
import { meRouter } from './me.js';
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
// requests ask nothing.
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

export async function mountHosted(app, db, workspace, auth) {
  const ensureUser = enrollment(db), store = createStore(db);
  const enter = async (req, res, next) => { await ensureUser(userOf(req)); next(); };
  const api = express.Router();
  api.get('/health', (req, res) => res.json({ ok: true }));
  // (before the guard: the page reads it to sign in)
  api.use(pageAuthRouter(auth.config));
  api.use(auth.guard);
  api.use(projectsRouter(workspace, userOf, { before: [enter], orgs: workspace.orgs, tokens: createTokens(db) }));
  api.use(meRouter(db, userOf, { before: [enter] }));
  api.use(hostedScreenRouter((req) => store.of(userOf(req)), enter));
  api.use((req, res) => res.status(404).json({ error: 'Not part of the hosted service yet.' }));
  app.use(auth.metadata);
  app.use('/api', api);
  app.use('/mcp', hostedMcpRouter(auth, async (req) => {
    const user = userOf(req);
    await ensureUser(user);
    return screenState(store.of(user), savedDesigns(workspace, user));
  }));
}
