// The link between the open Thermal page and the server: the page sends its design whenever it changes (so an agent
// can read what the user is looking at), and the server sends the page an agent's proposals (which the user loads or
// dismisses; only their click changes the design) and pointers (show_user: a part of the page to look at, which the
// page goes to when the user clicks). Designs and proposals are kept in the store (server/store.js), so an agent
// reads the last design shown with no page open, and a proposal still waiting is shown again after a restart; a
// pointer goes only to the pages open when it is sent.
//   PUT  /api/screen            the page's design
//   PUT  /api/screen/beam       the Beam page's beam
//   PUT  /api/screen/joint      the Fasteners page's joint
//   GET  /api/events            server-sent events: proposal, focus (a pointer)
//   POST /api/proposals/:id     the user's answer: { status: 'loaded' | 'dismissed' }
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { openDb } from './pg.js';
import { LOCAL_USER } from './projects.js';
import { createStore } from './store.js';

function localStore() {
  const db = openDb();
  db.catch((e) => console.error('opening the screen store', e));
  return createStore(db).of(LOCAL_USER);
}

// The last design each page sent, for the user bound to this store.
export function screenState(store, library) {
  return { store, library, current: () => store.screen(), currentBeam: () => store.screen('beam'),
    currentJoint: () => store.screen('joint') };
}

function screenWrites(router, storeOf, ...before) {
  const put = (page) => async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !req.body.design) return res.status(400).json({ error: 'Send { design }.' });
    await storeOf(req).putScreen(req.body.design, page);
    res.json({ ok: true });
  };
  router.put('/screen', ...before, put('heatsink'));
  router.put('/screen/beam', ...before, put('beam'));
  router.put('/screen/joint', ...before, put('joint'));
  return router;
}

export function hostedScreenRouter(storeOf, enter) {
  return screenWrites(express.Router(), storeOf, express.json({ limit: '1mb' }), enter);
}

// library: the saved heat sink designs agents read (server/library.js), if the server has projects
export function createScreen(store = localStore(), library = null) {
  const events = new EventEmitter();
  events.setMaxListeners(50);
  let pages = 0;

  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  screenWrites(router, () => store);
  router.get('/events', async (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    pages++;
    const send = (p) => res.write(`event: proposal\ndata: ${JSON.stringify(p)}\n\n`);
    const point = (p) => res.write(`event: focus\ndata: ${JSON.stringify(p)}\n\n`);
    // Catch proposals sent while reading the ones already waiting, in case the read did not see them.
    let arriving = [];
    const proposal = (p) => { if (arriving) arriving.push(p); else send(p); };
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    const shutdown = () => res.end();
    events.on('proposal', proposal);
    events.on('focus', point);
    events.once('shutdown', shutdown);
    res.once('close', () => {
      clearInterval(ping); events.off('proposal', proposal); events.off('focus', point); events.off('shutdown', shutdown); pages--;
    });
    const pending = await store.pendingProposals();
    if (res.destroyed || res.writableEnded) return;
    for (const p of pending) send(p);
    const seen = new Set(pending.map((p) => p.id));
    for (const p of arriving) if (!seen.has(p.id)) send(p);
    arriving = null;
  });
  router.post('/proposals/:id', async (req, res) => {
    const p = await store.proposal(req.params.id);
    if (!p) return res.status(404).json({ error: 'No such proposal.' });
    if (!['loaded', 'dismissed'].includes(req.body?.status)) return res.status(400).json({ error: 'status: loaded | dismissed' });
    await store.putProposal({ ...p, status: req.body.status, answeredAt: new Date().toISOString() });
    res.json({ ok: true });
  });

  return {
    router, events, ...screenState(store, library),
    putBeam: (design) => store.putScreen(design, 'beam'),
    putJoint: (design) => store.putScreen(design, 'joint'),
    pagesOpen: () => pages,
    async propose(p) {
      // pending until the user answers, whatever p holds
      const proposal = { ...p, id: randomUUID().slice(0, 8), status: 'pending', at: new Date().toISOString() };
      await store.putProposal(proposal);
      events.emit('proposal', proposal);
      return proposal;
    },
    proposal: (id) => store.proposal(id),
    // a part of the page for the user to look at (show_user), to the pages open now
    point(p) {
      const pointer = { ...p, id: randomUUID().slice(0, 8), at: new Date().toISOString() };
      events.emit('focus', pointer);
      return pointer;
    },
  };
}
