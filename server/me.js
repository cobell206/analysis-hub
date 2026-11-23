// The signed-in user's own record (the users table, server/pg.js), for the profile page. Hosted only: the local
// server has one user and no accounts. `userOf(req)` names the caller; `before` runs first (hosted.js sets the user up).
//   GET    /api/me        { id, name, created }
//   PATCH  /api/me        { name } → the same: a name (trimmed, 1 to LIMITS.name characters), or null or '' to clear it
import express from 'express';
import { sendErrors } from './projects.js';
import { personName } from './workspace.js';

// (reachable though `before` makes a user's row: hosted.js skips the check for a user it saw lately, so a row taken
// away since, by hand or by another server, is not made again here; the caller then gets a 404, not a 500)
const gone = () => Object.assign(new Error('No such user.'), { expose: true, status: 404 });
const view = (u) => ({ id: u.id, name: u.name ?? null, created: new Date(u.created_at).toISOString() });

export function meRouter(db, userOf, { before = [] } = {}) {
  const r = express.Router(), body = express.json({ limit: '1mb' });
  const read = async (user) => {
    const [u] = await db.query('SELECT id, name, created_at FROM users WHERE id = $1', [user]);
    if (!u) throw gone();
    return view(u);
  };
  r.get('/me', ...before, async (req, res) => res.json(await read(userOf(req))));
  r.patch('/me', ...before, body, async (req, res) => {
    const user = userOf(req), name = personName((req.body || {}).name);
    if (!await db.run('UPDATE users SET name = $2 WHERE id = $1', [user, name])) throw gone();
    res.json(await read(user));
  });
  r.use(sendErrors('me'));
  return r;
}
