// The signed-in user's own record (the users table, server/pg.js), for the profile page. Hosted only: the local
// server has one user and no accounts. `userOf(req)` names the caller; `before` runs first (hosted.js sets the user up).
//   GET    /api/me        { id, name, created }
//   PATCH  /api/me        { name } → the same: a name (trimmed, 1 to LIMITS.name characters), or null or '' to clear it
//   DELETE /api/me        { confirm: 'delete' } → { deleted: true, <step>: whether it was done, for each step (signIn;
//                         billing, with billing on) }
//                         Anything else is a 400, so a stray call deletes nothing. 409 with { error, orgs } while the
//                         user is the only owner of an organization others are in (workspace.removeAccount). The one
//                         call a deleted account may still make (hosted.js): a repeat finishes what the first left and
//                         runs every step again, so a sign-in that was not deleted can be.
import express from 'express';
import { sendErrors } from './projects.js';
import { personName } from './workspace.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });
// (reachable though `before` makes a user's row: hosted.js skips the check for a user it saw lately, so a row taken
// away since, by hand or by another server, is not made again here; the caller then gets a 404, not a 500)
const gone = () => bad('No such user.', 404);
const view = (u) => ({ id: u.id, name: u.name ?? null, created: new Date(u.created_at).toISOString() });

// What else deleting an account undoes, once its rows are marked: steps run in order, each { name, run(account) },
// account { user, username, deletedAt (when the account was marked), orgs (the organizations this call marked), left
// (those it left) }. A step that fails is logged and answered as false; the account stays deleted, and hosted.js
// refuses it from then on but for DELETE /api/me, which runs every step again: each must be safe to repeat, and must
// not rely on orgs, which a repeat finds empty. With billing on (server/billing.js), cancelBilling(account) cancels
// the subscriptions of the organizations the deletion marked.
export const deletionSteps = ({ deleteSignIn, cancelBilling }) => [
  { name: 'signIn', run: ({ username }) => deleteSignIn(username) },
  ...(cancelBilling ? [{ name: 'billing', run: (account) => cancelBilling(account) }] : []),
];

export function meRouter(db, userOf, { before = [], workspace, steps = [] } = {}) {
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
  if (workspace) r.delete('/me', ...before, body, async (req, res) => {
    if ((req.body || {}).confirm !== 'delete') throw bad('confirm: "delete".');
    const account = { user: userOf(req), username: req.auth?.extra?.username ?? null };
    Object.assign(account, await workspace.removeAccount(account.user));
    const done = {};
    for (const step of steps) {
      try {
        await step.run(account);
        done[step.name] = true;
      } catch (e) {
        done[step.name] = false;
        console.error(`account ${account.user} deleted, but not its ${step.name}:`, e?.message ?? e);
      }
    }
    res.json({ deleted: true, ...done });
  });
  r.use((e, req, res, next) => (e.expose && e.orgs ? res.status(e.status).json({ error: e.message, orgs: e.orgs }) : next(e)));
  r.use(sendErrors('me'));
  return r;
}
