// The saved designs (the library, server/db.js), for the page's Settings, Designs:
//   GET    /api/designs        [{ id, name, design, metrics, note, savedAt }], newest first
//   POST   /api/designs        { name, design, metrics?, note? } → the saved design (a name already there is replaced)
//   DELETE /api/designs/:id
import express from 'express';

export const NAME_MAX = 48;

export function designsRouter(store) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));
  r.get('/', (req, res) => res.json(store.designs()));
  r.post('/', (req, res) => {
    const { name, design, metrics, note } = req.body || {};
    const nm = typeof name === 'string' ? name.trim() : '';
    if (!nm || nm.length > NAME_MAX) return res.status(400).json({ error: `name: 1–${NAME_MAX} characters.` });
    if (!design || typeof design !== 'object' || Array.isArray(design)) return res.status(400).json({ error: 'design: the design object.' });
    if (metrics != null && (typeof metrics !== 'object' || Array.isArray(metrics))) return res.status(400).json({ error: 'metrics: an object.' });
    res.json(store.saveDesign({ name: nm, design, metrics, note: typeof note === 'string' ? note.slice(0, 1000) : '' }));
  });
  r.delete('/:id', (req, res) => (store.removeDesign(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'No such design.' })));
  return r;
}
