// The projects, for the page (server/workspace.js holds them). `userOf(req)` names who is asking: the local user
// on this machine, or the caller whose token was checked by the hosted server.
//   GET    /api/orgs                           [{ id, name, role }]
//   PATCH  /api/orgs/:id                       { name } → { id, name, role }: an owner or an admin renames it
//   GET    /api/tokens?org=&entries=           an organization's balance, holds and newest ledger entries (entries:
//                                              how many, 50 by default, 200 at most; 0 for the balance alone)
//   GET    /api/projects?org=                  an organization's projects (the user's first, with no org)
//   POST   /api/projects                       { org?, name, note? } → the project
//   GET    /api/projects/:id                   the project with its calculations
//   PATCH  /api/projects/:id                   { name?, note? }
//   DELETE /api/projects/:id                   hides the project and all it holds
//   POST   /api/projects/:id/restore           the restored project
//   POST   /api/projects/:id/calculations      { kind, name, inputs, results? } → the calculation
//   GET    /api/calculations/:id               the calculation: its inputs, results and runs
//   PUT    /api/calculations/:id               { name?, inputs?, results?, version? } → the calculation as saved
//   DELETE /api/calculations/:id               hides the calculation
//   POST   /api/calculations/:id/restore       the restored calculation's summary
//   GET    /api/deleted?org=                   the organization's deleted projects and calculations
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCAL_USER = 'local';
const localUser = () => LOCAL_USER;

// Only the local server keeps CFD cases, and only this server's case folders may be removed.
export function removeCaseFolders(dirs) {
  const cases = fileURLToPath(new URL('../cfd/runs/', import.meta.url));
  for (const dir of dirs) {
    if (dir.startsWith(cases) && path.resolve(dir).startsWith(cases)) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// An /api router's last handler: an error meant for the caller (expose, as workspace.js makes them) as its status and
// message, anything else as a 500, logged under where.
// (four arguments: Express's sign of an error handler)
// eslint-disable-next-line no-unused-vars
export const sendErrors = (where) => (e, req, res, next) => {
  if (e.expose) return res.status(e.status || 400).json({ error: e.message });
  console.error(where, e);
  res.status(500).json({ error: 'The server could not do that.' });
};

// orgs(user): the user's organizations, the first the default; listOrgs(user): GET /orgs's list, if not that one (the
// hosted server's, with each one's plan: server/billing.js).
export function projectsRouter(workspace, userOf = localUser,
  { before = [], orgs = (user) => workspace.enter(user, 'Local'), listOrgs = orgs, tokens } = {}) {
  const r = express.Router(), body = express.json({ limit: '1mb' });
  const route = (method, path, ...handlers) => r[method](path, ...before, ...handlers);
  // the organization asked for, or the user's first
  const orgOf = async (user, org) => (typeof org === 'string' && org ? org : (await orgs(user))[0].id);
  route('get', '/orgs', async (req, res) => res.json(await listOrgs(userOf(req))));
  route('patch', '/orgs/:id', body, async (req, res) => res.json(await workspace.renameOrg(userOf(req), req.params.id, (req.body || {}).name)));
  if (tokens) route('get', '/tokens', async (req, res) => {
    const u = userOf(req), org = await orgOf(u, req.query.org);
    const limit = req.query.entries === undefined ? undefined : Number(req.query.entries);
    const [balance, entries] = await Promise.all([tokens.balance(u, org), limit === 0 ? [] : tokens.entries(u, org, { limit })]);
    res.json({ ...balance, entries });
  });
  route('get', '/projects', async (req, res) => { const u = userOf(req); res.json(await workspace.projects(u, await orgOf(u, req.query.org))); });
  route('post', '/projects', body, async (req, res) => { const u = userOf(req), b = req.body || {}; res.json(await workspace.createProject(u, await orgOf(u, b.org), b)); });
  route('get', '/projects/:id', async (req, res) => res.json(await workspace.project(userOf(req), req.params.id)));
  route('patch', '/projects/:id', body, async (req, res) => res.json(await workspace.updateProject(userOf(req), req.params.id, req.body || {})));
  route('delete', '/projects/:id', async (req, res) => { await workspace.removeProject(userOf(req), req.params.id); res.json({ ok: true }); });
  route('post', '/projects/:id/restore', async (req, res) => res.json(await workspace.restoreProject(userOf(req), req.params.id)));
  // (the hosted server has no stress page to open a study, and one that is saved would break the project's list)
  route('post', '/projects/:id/calculations', body, async (req, res) => {
    if (req.body?.kind === 'fea' && userOf !== localUser) throw Object.assign(Error('Stress studies cannot be saved on this server.'), { expose: true, status: 400 });
    res.json(await workspace.createCalculation(userOf(req), req.params.id, req.body || {}));
  });
  route('get', '/calculations/:id', async (req, res) => res.json(await workspace.calculation(userOf(req), req.params.id)));
  route('put', '/calculations/:id', body, async (req, res) => res.json(await workspace.saveCalculation(userOf(req), req.params.id, req.body || {})));
  route('delete', '/calculations/:id', async (req, res) => { await workspace.removeCalculation(userOf(req), req.params.id); res.json({ ok: true }); });
  route('post', '/calculations/:id/restore', async (req, res) => res.json(await workspace.restoreCalculation(userOf(req), req.params.id)));
  route('get', '/deleted', async (req, res) => {
    const u = userOf(req);
    res.json(await workspace.deleted(u, await orgOf(u, req.query.org), userOf === localUser ? removeCaseFolders : undefined));
  });
  r.use(sendErrors('projects'));
  return r;
}
