// Import CAD parts and keep their checked surfaces and viewer meshes for the CFD setup and jobs.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { DEFAULT_DESIGN } from '../../src/lib/thermal/design.js';
import { finCenters } from '../../src/lib/thermal/geometry.js';
import { caseMount } from './run.js';
import { prt1, readStl, stlMesh, writeStl } from './stlMesh.js';

const exec = promisify(execFile), image = 'analysis/openfoam-gmsh';
const uploadId = /^[0-9a-f]{8}$/;
const validId = (id) => typeof id === 'string' && (id === 'sample' || uploadId.test(id));
const units = new Map([['mm', 1], ['in', 25.4], ['m', 1000]]);
const problem = (message, status = 400) => Object.assign(new Error(message), { status });

function stepGeo(ext) {
  return `SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
imported() = ShapeFromFile("source.${ext}");
v() = Volume{:};
Printf("SOLIDS %g", #v());
If (#v() > 1)
  u() = BooleanUnion{ Volume{v(0)}; Delete; }{ Volume{v({1:#v()-1})}; Delete; };
EndIf
s() = Surface{:};
If (#s() > 0)
  bb() = BoundingBox Surface{s()};
  diagonal = Sqrt((bb(3)-bb(0))^2 + (bb(4)-bb(1))^2 + (bb(5)-bb(2))^2);
  Mesh.MeshSizeMax = diagonal / 40;
  Mesh.MeshSizeMin = diagonal / 2000;
  Mesh.MeshSizeFromCurvature = 16;
  Mesh.MeshSizeExtendFromBoundary = 0;
  Mesh.MeshSizeFromPoints = 0;
  Mesh.Algorithm = 6;
  Mesh.StlOneSolidPerSurface = 0;
  Mesh.Binary = 1;
  Mesh 2;
  Save "converted.stl";
EndIf
`;
}

async function gmsh(dir, ext) {
  const at = caseMount(dir), geo = path.join(dir, 'step2stl.geo'), file = path.join(dir, 'converted.stl');
  const container = `cfd-gmsh-${randomUUID()}`;
  await fsp.writeFile(geo, stepGeo(ext));
  let log;
  try {
    const { stdout, stderr } = await exec('docker', ['run', '--rm', '--pull=never', '--name', container,
      '--cpus=1', '--network=none', ...at.args, '-w', at.cwd, image,
      'timeout', '-k', '2s', '298s', 'gmsh', '-nt', '1', '-nopopup', '-v', '3', '-parse_and_exit', 'step2stl.geo'],
    { timeout: 300_000 });
    log = stdout + stderr;
  } catch (e) {
    if (e.killed || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      await exec('docker', ['rm', '-f', container], { timeout: 5_000 }).catch(() => {});
    }
    if (e.killed || e.code === 124 || e.code === 137) throw problem('STEP import took more than 5 minutes');
    if (/no such image|unable to find image/i.test(e.stderr ?? '')) {
      throw problem('STEP import needs the gmsh image: run cfd/openfoam/gmsh/build.sh', 503);
    }
    if (e.code === 'ENOENT' || /docker daemon|docker\.sock/i.test(e.stderr ?? '')) {
      throw problem('Start Docker to import STEP', 503);
    }
    throw problem('Could not mesh STEP. Export a solid STEP file');
  }
  const solids = /^SOLIDS (\d+)\s*$/m.exec(log)?.[1];
  if (solids === undefined || /(?:^|\n)Error\s*:/i.test(log) || !fs.existsSync(file)) {
    throw problem('Could not mesh STEP. Export a solid STEP file');
  }
  const mesh = await readStl(file);
  await fsp.unlink(geo); await fsp.unlink(file);
  return { mesh, solids: Number(solids) };
}

// Serialize STEP imports even when requests arrive together.
let stepQueue = Promise.resolve();
function convertStep(dir, ext) {
  const conversion = stepQueue.then(() => gmsh(dir, ext));
  stepQueue = conversion.catch(() => {});
  return conversion;
}

// The sample: a small plate-fin sink with thick fins and wide gaps, so its draft run takes minutes, not an hour
// (the heat sink page's default, 20 fins 1.2 mm thick, needs over a million cells to hold its fins).
export const SAMPLE_DESIGN = { ...DEFAULT_DESIGN, base: { L: 60, W: 48, t: 5 }, fin: { type: 'plate', H: 25, t: 2, N: 6 } };

function sampleMesh() {
  const { base, fin } = SAMPLE_DESIGN, { L, W, t } = base, top = t + fin.H, vertices = [];
  const bands = [0, ...finCenters(SAMPLE_DESIGN).flatMap((y) => [y - fin.t / 2, y + fin.t / 2]), W];
  const quad = (a, b, c, d) => vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
  const ends = (a, b, lo, hi) => {
    quad([0, a, lo], [0, a, hi], [0, b, hi], [0, b, lo]);
    quad([L, a, lo], [L, b, lo], [L, b, hi], [L, a, hi]);
  };
  for (let i = 1; i < bands.length; i++) {
    const a = bands[i - 1], b = bands[i], h = i % 2 ? t : top;
    quad([0, a, 0], [0, b, 0], [L, b, 0], [L, a, 0]);
    quad([0, a, h], [L, a, h], [L, b, h], [0, b, h]);
    // Split the ends at the fin roots so the base and fin share whole edges.
    ends(a, b, 0, t);
    if (h === top) {
      ends(a, b, t, top);
      quad([0, a, t], [L, a, t], [L, a, top], [0, a, top]);
      quad([0, b, t], [0, b, top], [L, b, top], [L, b, t]);
    }
  }
  quad([0, 0, 0], [L, 0, 0], [L, 0, t], [0, 0, t]);
  quad([0, W, 0], [0, W, t], [L, W, t], [L, W, 0]);
  return stlMesh(Float32Array.from(vertices));
}

async function save(dir, fields, { vertices, shells, ...metrics }, solids = shells) {
  const stl = path.join(dir, 'part.stl');
  await writeStl(stl, vertices);
  await fsp.writeFile(path.join(dir, 'mesh.bin'), prt1(vertices));
  if (fields.id === 'sample') await fsp.copyFile(stl, path.join(dir, 'source.stl'));
  const part = { ...fields, ...metrics, solids, created: new Date().toISOString() };
  const metadata = path.join(dir, 'part.json');
  fs.writeFileSync(`${metadata}.tmp`, JSON.stringify(part));
  fs.renameSync(`${metadata}.tmp`, metadata);
  return part;
}

// keep(): the ids of uploads that saved work still names (async); they outlive the newest-30 rule.
export function createParts(root, { keep } = {}) {
  const parts = path.resolve(root, 'cfd', 'runs', 'parts'), dirOf = (id) => path.join(parts, id);
  const get = (id) => {
    if (!validId(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'part.json'), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const stlPath = (id) => {
    if (!validId(id)) throw problem('No such part', 404);
    return path.join(dirOf(id), 'part.stl');
  };

  function reserve() {
    fs.mkdirSync(parts, { recursive: true });
    for (;;) {
      const id = randomUUID().slice(0, 8), dir = dirOf(id);
      try { fs.mkdirSync(dir); return { id, dir }; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
  }

  async function prune() {
    const named = new Set(await keep?.()), uploaded = [];
    for (const entry of fs.readdirSync(parts, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uploadId.test(entry.name)) continue;
      const part = get(entry.name), time = Date.parse(part?.created);
      if (part?.id !== entry.name || !Number.isFinite(time)) continue;
      const dir = dirOf(entry.name), metadata = fs.statSync(path.join(dir, 'part.json'), { throwIfNoEntry: false });
      if (metadata?.isFile()) uploaded.push({ dir, time, mtime: metadata.mtimeMs });
    }
    uploaded.sort((a, b) => b.time - a.time || b.mtime - a.mtime);
    for (const { dir } of uploaded.slice(30)) if (!named.has(path.basename(dir))) fs.rmSync(dir, { recursive: true, force: true });
  }

  async function upload(name, unit, bytes) {
    name = typeof name === 'string' ? path.posix.basename(name.replaceAll('\\', '/')) : '';
    const ext = path.extname(name).slice(1).toLowerCase(), scale = units.get(unit);
    if (!['stl', 'step', 'stp'].includes(ext)) throw problem('Choose an STL or STEP file');
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw problem('The file is empty');
    if (!scale) throw problem('Use mm, in or m for STL units');
    const { id, dir } = reserve(), source = path.join(dir, `source.${ext}`), format = ext === 'stl' ? 'stl' : 'step';
    let part;
    try {
      await fsp.writeFile(source, bytes);
      const { mesh, solids } = format === 'step' ? await convertStep(dir, ext) : { mesh: await readStl(source, scale) };
      part = await save(dir, { id, name, format }, mesh, solids);
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });
      throw e;
    }
    try { await prune(); } catch (e) { console.error('pruning CFD parts', e.message); }
    return part;
  }

  async function buildSample() {
    fs.mkdirSync(parts, { recursive: true });
    const dir = await fsp.mkdtemp(path.join(parts, '.sample-'));
    try {
      const part = await save(dir, { id: 'sample', name: 'Sample heat sink', format: 'stl' }, sampleMesh());
      await fsp.rename(dir, dirOf('sample'));
      return part;
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });
      const existing = get('sample');
      if (existing) return existing;
      throw e;
    }
  }

  let sample;
  const router = express.Router();
  router.post('/', express.raw({ type: () => true, limit: '150mb' }), async (req, res) => {
    res.json(await upload(req.query.name, req.query.unit ?? 'mm', req.body));
  });
  router.post('/sample', async (req, res) => {
    const part = get('sample') ?? await (sample ??= buildSample().finally(() => { sample = undefined; }));
    res.json(part);
  });
  router.get('/:id', (req, res) => {
    const part = get(req.params.id);
    if (!part) throw problem('No such part', 404);
    res.json(part);
  });
  router.get('/:id/mesh', (req, res) => {
    const part = get(req.params.id);
    if (!part) throw problem('No such part', 404);
    res.type('application/octet-stream').sendFile(path.join(dirOf(part.id), 'mesh.bin'));
  });
  router.use((e, req, res, next) => {
    if (res.headersSent) return next(e);
    if (e.type === 'entity.too.large') return res.status(413).json({ error: 'Choose a file up to 150 MB' });
    if (e.status && !e.type) return res.status(e.status).json({ error: e.message });
    if (e.status && e.status < 500) return res.status(e.status).json({ error: 'Could not read the upload' });
    console.error('handling a CFD part', e);
    res.status(500).json({ error: 'Could not read or save the part' });
  });
  return { router, get, stlPath };
}
