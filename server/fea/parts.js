// Import STEP parts for the FEA page and tools, and keep each one's face table and drawing surface.
//   POST /api/fea/parts               a raw STEP body, ?name= → the part
//   GET  /api/fea/parts               the parts kept, the newest first, without their faces
//   GET  /api/fea/parts/:id           the part: { id, name, at, bytes, size, bounds, volume, area, solids, problems, mesh, faces }
//   GET  /api/fea/parts/:id/surface   its drawing surface (src/lib/fea/surface.js)
//   GET  /api/fea/parts/:id/picture   ?view=&faces=1,2 → the part as a PNG, its faces numbered
// The files are in cfd/runs/fea, where the app's container and the solver's share a volume (server/cfd/run.js).
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { packSurface, readSurface } from '../../src/lib/fea/surface.js';
import { describePart } from './faces.js';
import { drawSurface } from './picture.js';
import { bad, meshLimits } from './setup.js';

export const MAX_BYTES = 150 * 1024 * 1024;
const KEEP = 30, LABELS = 60;
const validId = /^[0-9a-f]{8}$/;
export const VIEWS = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'];
export const feaDir = (root) => path.resolve(root, 'cfd', 'runs', 'fea');

// An importer's error as one plain sentence, with what to do about it.
function importError(e) {
  if (e?.expose) return e;
  const text = e?.message ?? '';
  if (/Start Docker/.test(text)) return bad('Docker is not running. Start Docker Desktop and try again.', 503);
  if (/needs the Gmsh image/.test(text)) return bad('The STEP importer is missing. Build it with: sh cfd/openfoam/gmsh/build.sh', 503);
  if (/too many faces/.test(text)) return bad('The part has too many faces to import.');
  if (/more than 5 minutes/.test(text)) return bad('The import took more than 5 minutes. Simplify the part and try again.');
  if (/time or memory/.test(text)) return bad('The import ran out of time or memory. Simplify the part and try again.');
  if (/STEP/.test(text)) return bad('The file could not be read as a solid part. Export a solid as STEP and try again.');
  return e;
}

// The first bytes of every STEP file (ISO 10303-21), after any byte order mark or blank lines.
export const isStep = (bytes) => /^\s*ISO-10303-21\s*;/.test(bytes.subarray(0, 256).toString('utf8'));

// What the page and the tools see of a part: the CAD tags and the fit's own numbers stay on the server.
export const publicPart = ({ hash, faces, ...part }) => ({ ...part,
  faces: faces.map(({ tags, origin, slope, ...face }) => face) });

// A picture of the part with its faces numbered: those in `ids`, lit, or else the largest.
export function partPicture(part, surface, { ids = [], view = 'iso', theme = 'dark', width = 1200, height = 800 } = {}) {
  const points = surface.positions.length / 3;
  const shown = ids.length ? part.faces.filter((f) => ids.includes(f.id))
    : [...part.faces].sort((a, b) => b.area - a.area).slice(0, LABELS);
  return drawSurface({ ...surface, stress: new Float32Array(points), displacement: new Float32Array(3 * points) }, {
    field: 'faces', view, theme, width, height, highlight: ids, labels: shown.map((f) => ({ faceId: f.id, text: String(f.id) })) });
}

export const pictureView = (view = 'iso') => {
  if (!VIEWS.includes(view)) throw bad(`view: ${VIEWS.join(', ')}.`);
  return view;
};

export const sendPicture = (res, png) => res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' }).send(png);

// Errors for a caller as their status and sentence. Anything else is logged and hidden.
// (four arguments: Express's sign of an error handler)
export const sendFeaErrors = (what) => (e, req, res, next) => {
  if (res.headersSent) return next(e);
  if (e.type === 'entity.too.large') return res.status(413).json({ error: 'Choose a STEP file up to 150 MB.' });
  if (e.expose && !e.type) return res.status(e.status ?? 400).json({ error: e.message });
  if (e.status && e.status < 500) return res.status(e.status).json({ error: 'The request could not be read.' });
  console.error(what, e);
  res.status(500).json({ error: 'The server could not do that.' });
};

// keep(): the ids of parts that saved work or a waiting job still names (async). They outlive the newest-30 rule.
export function createFeaParts(root, { keep, describe = describePart } = {}) {
  const home = path.join(feaDir(root), 'parts'), dirOf = (id) => path.join(home, id);
  const get = (id) => {
    if (!validId.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'part.json'), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const known = (id) => {
    const part = get(id);
    if (!part) throw bad('No such part.', 404);
    return part;
  };
  // Every finished import, the newest first. A folder without its part.json is still being imported, or never was.
  const all = () => (fs.existsSync(home) ? fs.readdirSync(home) : []).map(get).filter(Boolean)
    .sort((a, b) => b.at.localeCompare(a.at));
  const list = () => all().map((part) => { const { faces, ...rest } = publicPart(part); return { ...rest, faceCount: faces.length }; });
  const surface = async (id) => {
    const bytes = await fsp.readFile(path.join(dirOf(known(id).id), 'surface.bin'));
    return readSurface(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  };
  const write = (part) => {
    const file = path.join(dirOf(part.id), 'part.json');
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(part));
    fs.renameSync(`${file}.tmp`, file);
    return part;
  };

  async function prune() {
    const named = new Set(await keep?.());
    for (const { id } of all().slice(KEEP)) if (!named.has(id)) await fsp.rm(dirOf(id), { recursive: true, force: true });
  }

  // An import in progress is shared: a caller that stopped waiting can ask again and pick it up.
  const importing = new Map();
  async function add(name, bytes) {
    name = path.posix.basename(String(name ?? '').replaceAll('\\', '/')).trim().slice(0, 120);
    if (!/\.(step|stp)$/i.test(name)) throw bad('Choose a STEP file (.step or .stp).');
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw bad('The file is empty.');
    if (bytes.length > MAX_BYTES) throw bad('Choose a STEP file up to 150 MB.', 413);
    if (!isStep(bytes)) throw bad('That is not a STEP file.');
    // The same file sent again is the part already kept: its import can take a minute, and its face ids stay the same.
    const hash = createHash('sha256').update(bytes).digest('hex'), at = new Date().toISOString();
    const same = all().find((part) => part.hash === hash && part.name === name);
    if (same) return write({ ...same, at });
    const key = `${hash} ${name}`;
    if (!importing.has(key)) importing.set(key, store(name, bytes, hash, at).finally(() => importing.delete(key)));
    return importing.get(key);
  }

  async function store(name, bytes, hash, at) {
    fs.mkdirSync(home, { recursive: true });
    let id;
    do id = randomUUID().slice(0, 8); while (fs.existsSync(dirOf(id)));
    const dir = dirOf(id);
    fs.mkdirSync(dir);
    let part;
    try {
      await fsp.writeFile(path.join(dir, 'source.step'), bytes);
      const { surface: drawing, ...found } = await describe(dir, 'step');
      if (!found.solids) throw bad('The file holds no solid. Export a solid as STEP and try again.');
      await fsp.writeFile(path.join(dir, 'surface.bin'), packSurface(drawing));
      const area = found.faces.reduce((sum, f) => sum + f.area, 0);
      part = write({ id, name, at, bytes: bytes.length, hash, ...found, area, mesh: meshLimits({ ...found, area }) });
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });
      throw importError(e);
    }
    try { await prune(); } catch (e) { console.error('pruning FEA parts', e.message); }
    return part;
  }

  const router = express.Router();
  router.post('/', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    res.json(publicPart(await add(req.query.name, req.body)));
  });
  router.get('/', (req, res) => res.json(list()));
  router.get('/:id', (req, res) => res.json(publicPart(known(req.params.id))));
  router.get('/:id/surface', (req, res) => {
    res.type('application/octet-stream').sendFile(path.join(dirOf(known(req.params.id).id), 'surface.bin'));
  });
  router.get('/:id/picture', async (req, res) => {
    const part = known(req.params.id), view = pictureView(req.query.view);
    const ids = String(req.query.faces ?? '').split(',').filter(Boolean).map(Number);
    sendPicture(res, partPicture(part, await surface(part.id), { ids, view, theme: req.query.theme === 'light' ? 'light' : 'dark' }));
  });
  router.use(sendFeaErrors('handling an FEA part'));
  return { router, add, get, list, surface, source: (id) => path.join(dirOf(known(id).id), 'source.step') };
}
