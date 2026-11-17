// The link between the open Thermal page and the server: the page sends its design whenever it changes (so an agent
// can read what the user is looking at), and the server sends the page an agent's proposals (which the user loads or
// dismisses; only their click changes the design) and pointers (show_user: a part of the page to look at, which the
// page goes to when the user clicks). The design and the proposals are kept in the store (server/db.js), so an agent
// reads the last design shown with no page open, and a proposal still waiting is shown again after a restart; a
// pointer goes only to the pages open when it is sent.
//   PUT  /api/screen            the page's design
//   PUT  /api/screen/beam       the Beam page's beam (kept in memory: the page sends it again when it opens)
//   PUT  /api/screen/joint      the Fasteners page's joint (likewise)
//   GET  /api/events            server-sent events: proposal, focus (a pointer)
//   POST /api/proposals/:id     the user's answer: { status: 'loaded' | 'dismissed' }
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { openStore } from './db.js';

// library: the saved heat sink designs agents read (server/library.js), if the server has projects
export function createScreen(store = openStore(), library = null) {
  const events = new EventEmitter();
  events.setMaxListeners(50);
  const state = { pages: 0, beam: null, joint: null };

  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  router.put('/screen', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !req.body.design) return res.status(400).json({ error: 'Send { design }.' });
    store.putScreen(req.body.design);
    res.json({ ok: true });
  });
  router.put('/screen/beam', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !req.body.design) return res.status(400).json({ error: 'Send { design }.' });
    state.beam = { design: req.body.design, at: new Date().toISOString() };
    res.json({ ok: true });
  });
  router.put('/screen/joint', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !req.body.design) return res.status(400).json({ error: 'Send { design }.' });
    state.joint = { design: req.body.design, at: new Date().toISOString() };
    res.json({ ok: true });
  });
  router.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    state.pages++;
    const send = (p) => res.write(`event: proposal\ndata: ${JSON.stringify(p)}\n\n`);
    const point = (p) => res.write(`event: focus\ndata: ${JSON.stringify(p)}\n\n`);
    // a proposal still waiting when the page opens
    for (const p of store.pendingProposals()) send(p);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    events.on('proposal', send);
    events.on('focus', point);
    const end = () => { clearInterval(ping); events.off('proposal', send); events.off('focus', point); state.pages--; };
    req.on('close', end);
    events.once('shutdown', () => res.end());
  });
  router.post('/proposals/:id', (req, res) => {
    const p = store.proposal(req.params.id);
    if (!p) return res.status(404).json({ error: 'No such proposal.' });
    if (!['loaded', 'dismissed'].includes(req.body?.status)) return res.status(400).json({ error: 'status: loaded | dismissed' });
    store.putProposal({ ...p, status: req.body.status, answeredAt: new Date().toISOString() });
    res.json({ ok: true });
  });

  return {
    router, events, store, library,
    current: () => store.screen(),
    // the beam on the Beam page, as last sent: { design, at } or null
    currentBeam: () => state.beam,
    putBeam: (design) => { state.beam = { design, at: new Date().toISOString() }; },
    // the joint on the Fasteners page, likewise
    currentJoint: () => state.joint,
    putJoint: (design) => { state.joint = { design, at: new Date().toISOString() }; },
    pagesOpen: () => state.pages,
    propose(p) {
      // pending until the user answers, whatever p holds
      const proposal = { ...p, id: randomUUID().slice(0, 8), status: 'pending', at: new Date().toISOString() };
      store.putProposal(proposal);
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
