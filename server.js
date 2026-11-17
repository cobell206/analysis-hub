// Express server for the heat sink designer.
// Development (default): Vite runs as middleware on the same port, with hot reload for the React app.
// Production (--production, which `npm start` passes): serves the Vite build in dist/ (run `npm run build` first).
// The solvers run in the browser (src/engine, in a web worker) and here, for agents: /mcp (server/mcp.js) runs the
// same engine on a pool of threads. /api links the open page and the server (server/screen.js); /api/projects and
// /api/calculations are what the user keeps (server/projects.js); /api/cfd runs the OpenFOAM check (server/cfd,
// Docker). In DATA_DIR (default ./data): the projects' database (server/pg.js, the folder projects) and this machine's
// own state (server/db.js, one SQLite file).
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './server/db.js';
import { createScreen } from './server/screen.js';
import { mcpRouter } from './server/mcp.js';
import { optimizeRouter, studyHandlers } from './server/study.js';
import { createCfdJobs } from './server/cfd/jobs.js';
import { localOnly } from './server/local.js';
import { openDb } from './server/pg.js';
import { createWorkspace } from './server/workspace.js';
import { LOCAL_USER, projectsRouter } from './server/projects.js';
import { moveOldLibrary, savedDesigns } from './server/library.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3100;
// this machine only, unless HOST says otherwise
const HOST = process.env.HOST || '127.0.0.1';
if (process.argv.includes('--production')) process.env.NODE_ENV = 'production';
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);

const data = process.env.DATA_DIR || path.join(root, 'data');
const store = openStore(path.join(data, 'analysis.db'));
const cut = store.interruptJobs();
if (cut) console.log(`${cut} job(s) the last server didn't finish are marked failed.`);
// what the user keeps: on this machine there is one user, in an organization of their own
const workspace = createWorkspace(await openDb(path.join(data, 'projects')));
const [org] = await workspace.enter(LOCAL_USER, 'Local');
const moved = await moveOldLibrary(store, workspace, LOCAL_USER, org.id);
if (moved) console.log(`${moved} saved design(s) moved into the project "Saved designs".`);
// CFD cases past their time (only those under cfd/runs are this server's to delete)
const cases = path.join(root, 'cfd', 'runs') + path.sep;
for (const dir of await workspace.expireFiles()) if (dir.startsWith(cases)) fs.rmSync(dir, { recursive: true, force: true });
const screen = createScreen(store, savedDesigns(workspace, LOCAL_USER));
const cfd = createCfdJobs(root, store, { put: (calculation, run) => workspace.putRun(LOCAL_USER, calculation, run), dropped: (dirs) => workspace.dropFiles(dirs) });
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api', ...localOnly());
app.use('/api', projectsRouter(workspace));
app.use('/api', screen.router);
app.use('/api/cfd', cfd.router);
// the heat sink tools, one set for agents (MCP) and the page (its optimization): one optimizer, one queue
const study = studyHandlers(screen, cfd);
app.use('/api/optimize', optimizeRouter(study));
app.use('/mcp', mcpRouter(screen, cfd, study));

if (isProd) {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, appType: 'spa', server: { middlewareMode: true, hmr: { server } } });
  app.use(vite.middlewares);
}

server.listen(PORT, HOST, () => {
  console.log(`Heat sink designer (${isProd ? 'production' : 'dev'}) at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    screen.events.emit('shutdown'); // ends the event streams
    server.close(() => { store.close(); workspace.close().finally(() => process.exit(0)); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
