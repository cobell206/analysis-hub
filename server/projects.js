// The projects, for the page (server/workspace.js holds them). `userOf(req)` names who is asking: on this machine
// always the one local user, whose organization is made the first time they ask.
//   GET    /api/orgs                           [{ id, name, role }]
//   GET    /api/projects?org=                  an organization's projects (the user's first, with no org)
//   POST   /api/projects                       { org?, name, note? } → the project
//   GET    /api/projects/:id                   the project with its calculations
//   PATCH  /api/projects/:id                   { name?, note? }
//   DELETE /api/projects/:id                   the project and all it holds
//   POST   /api/projects/:id/calculations      { kind, name, inputs, results? } → the calculation
//   GET    /api/calculations/:id               the calculation: its inputs, results and runs
//   PUT    /api/calculations/:id               { name?, inputs?, results?, version? } → the calculation as saved
//   DELETE /api/calculations/:id
import express from 'express';

export const LOCAL_USER = 'local';

export function projectsRouter(workspace, userOf = () => LOCAL_USER) {
  const r = express.Router(), body = express.json({ limit: '1mb' });
  // the organization asked for, or the user's first
  const orgOf = async (user, org) => (typeof org === 'string' && org ? org : (await workspace.enter(user, 'Local'))[0].id);
  r.get('/orgs', async (req, res) => res.json(await workspace.enter(userOf(req), 'Local')));
  r.get('/projects', async (req, res) => { const u = userOf(req); res.json(await workspace.projects(u, await orgOf(u, req.query.org))); });
  r.post('/projects', body, async (req, res) => { const u = userOf(req), b = req.body || {}; res.json(await workspace.createProject(u, await orgOf(u, b.org), b)); });
  r.get('/projects/:id', async (req, res) => res.json(await workspace.project(userOf(req), req.params.id)));
  r.patch('/projects/:id', body, async (req, res) => res.json(await workspace.updateProject(userOf(req), req.params.id, req.body || {})));
  r.delete('/projects/:id', async (req, res) => { await workspace.removeProject(userOf(req), req.params.id); res.json({ ok: true }); });
  r.post('/projects/:id/calculations', body, async (req, res) => res.json(await workspace.createCalculation(userOf(req), req.params.id, req.body || {})));
  r.get('/calculations/:id', async (req, res) => res.json(await workspace.calculation(userOf(req), req.params.id)));
  r.put('/calculations/:id', body, async (req, res) => res.json(await workspace.saveCalculation(userOf(req), req.params.id, req.body || {})));
  r.delete('/calculations/:id', async (req, res) => { await workspace.removeCalculation(userOf(req), req.params.id); res.json({ ok: true }); });
  // (four arguments: Express's sign of an error handler)
  // eslint-disable-next-line no-unused-vars
  r.use((e, req, res, next) => {
    if (e.expose) return res.status(e.status || 400).json({ error: e.message });
    console.error('projects', e);
    res.status(500).json({ error: 'The server could not do that.' });
  });
  return r;
}
