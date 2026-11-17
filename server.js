// Express server for the heat sink designer.
// Development (default): Vite runs as middleware on the same port, with hot reload for the React app.
// Production (--production, which `npm start` passes): serves the Vite build in dist/ (run `npm run build` first).
// The solvers run in the browser (src/engine, in a web worker) and here, for agents: /mcp (server/mcp.js) runs the
// same engine on a pool of threads. /api links the open page and the server (server/screen.js); /api/designs is the
// saved designs; /api/cfd runs the OpenFOAM check (server/cfd, Docker). What outlives a restart is in one SQLite file
// (server/db.js) in DATA_DIR (default ./data).
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './server/db.js';
import { designsRouter } from './server/designs.js';
import { createScreen } from './server/screen.js';
import { mcpRouter } from './server/mcp.js';
import { createCfdJobs } from './server/cfd/jobs.js';
import { localOnly } from './server/local.js';
import { authConfig, hostedAuth } from './server/auth.js';
import { openLibrary, openTable } from './server/library.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3100;
// this machine only, unless HOST says otherwise
const HOST = process.env.HOST || '127.0.0.1';
if (process.argv.includes('--production')) process.env.NODE_ENV = 'production';
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);

const store = openStore(path.join(process.env.DATA_DIR || path.join(root, 'data'), 'analysis.db'));
const cut = store.interruptJobs();
if (cut) console.log(`${cut} job(s) the last server didn't finish are marked failed.`);
// Hosted (AUTH_ISSUER set: server/auth.js): /mcp takes signed-in callers and offers the stateless tools; the page's
// own routes under /api, which hold one user's state, and the CFD check, which needs this machine's Docker, are off.
const auth = hostedAuth(authConfig());
const screen = createScreen(store), cfd = auth ? null : createCfdJobs(root, store);
app.get('/api/health', (req, res) => res.json({ ok: true }));
if (auth) {
  app.use(auth.metadata);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not part of the hosted service yet.' }));
} else {
  app.use('/api', ...localOnly());
  app.use('/api/designs', designsRouter(store));
  app.use('/api', screen.router);
  app.use('/api/cfd', cfd.router);
}
// hosted with TABLE_NAME: each signed-in user's saved designs (server/library.js)
const libraries = auth && process.env.TABLE_NAME ? openLibrary(await openTable(process.env.TABLE_NAME)) : null;
app.use('/mcp', mcpRouter(screen, cfd, auth, libraries));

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
  console.log(`Heat sink designer (${isProd ? 'production' : 'dev'}${auth ? `, hosted: tokens from ${auth.config.issuer} for ${auth.config.resource}, ${libraries ? `saved designs in ${process.env.TABLE_NAME}` : 'no saved designs'}` : ''}) at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    screen.events.emit('shutdown'); // ends the event streams
    server.close(() => { store.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
