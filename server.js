// Express server for Analysis Hub.
// Development (default): Vite runs as middleware on the same port, with hot reload for the React app.
// Production (--production, which `npm start` passes): serves the Vite build in dist/ (run `npm run build` first).
// The solvers run in the browser (src/engine, in a web worker) and here, for agents: /mcp (server/mcp.js) runs the
// same engine on a pool of threads. /api links the open page and the server (server/screen.js); /api/projects and
// /api/calculations are what the user keeps (server/projects.js); /api/cfd runs the OpenFOAM check and /api/fea the
// stress solves (server/cfd, server/fea, both in Docker, local only); hosted, /api/billing and /api/stripe/webhook are the paid plans, through Stripe (server/billing.js).
// Postgres holds projects and working state. Local uses PGlite in DATA_DIR/projects (default ./data/projects);
// hosted uses the configured database, with PGlite as a fallback for trying the signed-in service on a laptop.
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScreen } from './server/screen.js';
import { mcpRouter } from './server/mcp.js';
import { optimizeRouter, studyHandlers } from './server/study.js';
import { authConfig, hostedAuth, pageAuthRouter } from './server/auth.js';
import { billingConfig } from './server/billing.js';
import { mountHosted } from './server/hosted.js';
import { localOnly } from './server/local.js';
import { dbConfig, openDb, openPostgres } from './server/pg.js';
import { createStore, moveOldState } from './server/store.js';
import { createTokens } from './server/tokens.js';
import { createWorkspace } from './server/workspace.js';
import { LOCAL_USER, projectsRouter, removeCaseFolders } from './server/projects.js';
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

const auth = hostedAuth(authConfig());
// paid plans through Stripe (server/billing.js): hosted only, and only with all four STRIPE_* set
const billing = auth ? billingConfig() : null;
const database = auth ? dbConfig() : null;
const data = process.env.DATA_DIR || path.join(root, 'data');
const db = database ? await openPostgres(database) : await openDb(path.join(data, 'projects'));
const workspace = createWorkspace(db);
let screen, feaJobs;
if (auth) {
  await mountHosted(app, db, workspace, auth, { billing });
} else {
  const [org] = await workspace.enter(LOCAL_USER, 'Local');
  const store = createStore(db), state = store.of(LOCAL_USER, org.id);
  const legacy = path.join(data, 'analysis.db');
  if (fs.existsSync(legacy)) {
    const { openOldDb } = await import('./server/db.js');
    const old = openOldDb(legacy);
    if (old) {
      try {
        await moveOldState(old, db, LOCAL_USER);
        const moved = await moveOldLibrary(old, workspace, LOCAL_USER, org.id);
        if (moved) console.log(`${moved} saved design(s) moved into the project "Saved designs".`);
      } finally { old.close(); }
    }
  }
  const put = (calculation, run) => workspace.putRun(LOCAL_USER, calculation, run);
  const { createFeaParts } = await import('./server/fea/parts.js');
  const { createFeaJobs } = await import('./server/fea/jobs.js');
  const feaParts = createFeaParts(root, { keep: async () => [...await workspace.feaParts(), ...feaJobs.partsInUse()] });
  feaJobs = createFeaJobs(root, state, { parts: feaParts, runs: { put } });
  // (FEA first: it also marks the runs its unfinished jobs left under saved calculations)
  const cut = await feaJobs.recover() + await store.interruptJobs();
  if (cut) console.log(`${cut} job(s) the last server didn't finish are marked failed.`);
  // CFD cases past their time, including those held by expired projects and calculations
  removeCaseFolders(await workspace.expireFiles());
  removeCaseFolders(await workspace.purgeDeleted());
  screen = createScreen(state, savedDesigns(workspace, LOCAL_USER));
  const { createCfdJobs } = await import('./server/cfd/jobs.js');
  const { createParts } = await import('./server/cfd/parts.js');
  const { createPartJobs } = await import('./server/cfd/partJobs.js');
  const cfd = createCfdJobs(root, state, { put, dropped: (dirs) => workspace.dropFiles(dirs) });
  const parts = createParts(root, { keep: () => workspace.cfdParts() }), partJobs = createPartJobs(root, state, { parts, runs: { put } });
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.use('/api', ...localOnly());
  app.use('/api', pageAuthRouter(null));
  app.use('/api', projectsRouter(workspace, undefined, { tokens: createTokens(db) }));
  app.use('/api', screen.router);
  app.use('/api/cfd/parts', parts.router);
  app.use('/api/cfd', partJobs.router);
  app.use('/api/cfd', cfd.router);
  app.use('/api/fea/parts', feaParts.router);
  app.use('/api/fea/jobs', feaJobs.router);
  // One set of heat sink handlers for agents and the page, so they share the same optimization queue.
  const study = studyHandlers(screen, cfd);
  app.use('/api/optimize', optimizeRouter(study));
  app.use('/mcp', mcpRouter(screen, cfd, study, { parts: feaParts, jobs: feaJobs, page: `http://localhost:${PORT}/fea` }));
}

// Hosted, the page is always the built one: Vite's dev server would serve files from this folder to anyone.
if (isProd || auth) {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, appType: 'spa', server: { middlewareMode: true, hmr: { server } } });
  app.use(vite.middlewares);
}

server.listen(PORT, HOST, () => {
  const address = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`;
  if (auth) {
    const label = database?.endpoint ? 'Aurora DSQL' : database ? 'Postgres' : 'PGlite';
    const publicUrl = (value) => { const url = new URL(value); return url.origin + url.pathname; };
    console.log(`Analysis Hub (hosted) at ${address}, issuer ${publicUrl(auth.config.issuer)}, MCP ${publicUrl(auth.config.resource)}, database ${label}, billing ${billing ? 'Stripe' : 'off'}`);
  } else console.log(`Analysis Hub (${isProd ? 'production' : 'dev'}) at ${address}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    screen?.events.emit('shutdown'); // ends the local event streams
    feaJobs?.close(); // and a running solve, whose container would outlive this process
    server.close(() => { workspace.close().finally(() => process.exit(0)); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
