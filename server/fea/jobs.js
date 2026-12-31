// The FEA queue: one study solving at a time, never beside a CFD run (server/cfd/lock.js), the rest waiting in order.
//   POST /api/fea/jobs { setup, calculation? }     → the job (calculation: the saved calculation it is a run of)
//   GET  /api/fea/jobs/latest                      the last job sent, or null
//   GET  /api/fea/jobs/:id                         the job
//   POST /api/fea/jobs/:id/cancel                  → the job, once its solver has stopped
//   POST /api/fea/jobs/:id/calculation { calculation }   records a job under a calculation saved after it
//   GET  /api/fea/jobs/:id/surface?case=           a case's solved surface (src/lib/fea/surface.js)
//   GET  /api/fea/jobs/:id/picture?case=&view=&field=&deform=&theme=   the same as a PNG
// The store keeps each job with its numbers. The surfaces are files in cfd/runs/fea/jobs, kept for the newest jobs only.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { packSurface, readSurface } from '../../src/lib/fea/surface.js';
import { withCfdLock } from '../cfd/lock.js';
import { feaDir, pictureView, sendFeaErrors, sendPicture } from './parts.js';
import { drawSurface } from './picture.js';
import { studyResult } from './result.js';
import { bad, checkSetup, FINER, solverRequest } from './setup.js';
import { defaultLimitSeconds, removeContainers, solvePart, solverIdle } from './solve.js';

const KEEP = 20, INTERRUPTED = 'The server stopped before it finished.';
const validId = /^[0-9a-f]{8}$/;
const active = (j) => j.status === 'queued' || j.status === 'running';
const now = () => new Date().toISOString();

// A solver's error as one plain sentence, with what to do about it.
export function solveError(e) {
  const text = e?.message ?? '';
  if (text === 'solver unavailable') return 'Docker is not running. Start Docker Desktop and try again.';
  if (text === 'missing solver image') return 'The FEA solver is missing. Build it with: sh fea/calculix/build.sh';
  if (text === 'container left behind') return 'An earlier solver container could not be removed, so this study did not start. Try again, or stop it in Docker Desktop.';
  if (text === 'out of memory') return 'The solve ran out of memory. Use a larger mesh size.';
  if (/time limit/.test(text)) return `The solve passed its limit of ${defaultLimitSeconds / 60} minutes. Use a larger mesh size.`;
  if (/free to move/.test(text)) return 'The part is free to move: the held faces do not stop it sliding or turning. Hold another face.';
  if (text === 'no solid') return 'The file holds no solid. Export a solid as STEP and try again.';
  if (/meshing failed|incomplete mesh|invalid load surface/.test(text)) return 'The part could not be meshed at this size. Try another mesh size, or remove very small or nearly touching faces.';
  if (text === 'surface not found') return 'The mesh is missing a chosen face. Try a smaller mesh size.';
  if (/do not balance/.test(text)) return 'The supports\' reactions did not balance the loads, twice, so the result was thrown away. Try another mesh size.';
  if (e?.expose) return text;
  return 'The solve could not finish. Try another mesh size.';
}

// The corner view that best faces a point of the surface, as { azimuth, elevation } (server/fea/picture.js): the usual
// view can have the stress it is drawn for on its far side.
function viewOf({ positions, triangles }, at) {
  const corner = (i) => [0, 1, 2].map((k) => positions[3 * triangles[i] + k]), normal = [0, 0, 0];
  let near = Infinity;
  for (let i = 0; i < triangles.length; i++) near = Math.min(near, Math.hypot(...corner(i).map((v, k) => v - at[k])));
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
    if (![a, b, c].some((p) => Math.hypot(...p.map((v, k) => v - at[k])) <= near * 1.001 + 1e-9)) continue;
    const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]);
    for (let k = 0; k < 3; k++) normal[k] += u[(k + 1) % 3] * w[(k + 2) % 3] - u[(k + 2) % 3] * w[(k + 1) % 3];
  }
  let best = -Infinity, view = 'iso';
  for (const azimuth of [-35, 35, 145, -145]) for (const elevation of [27.4, -27.4]) {
    const a = azimuth * Math.PI / 180, e = elevation * Math.PI / 180;
    const facing = normal[0] * Math.sin(a) * Math.cos(e) - normal[1] * Math.cos(a) * Math.cos(e) + normal[2] * Math.sin(e);
    if (facing > best * (best > 0 ? 1.001 : 1)) { best = facing; view = { azimuth, elevation }; }
  }
  return view;
}

export function createFeaJobs(root, store, { parts, runs, solve = solvePart, image = process.env.FEA_IMAGE || undefined, remove } = {}) {
  const home = path.join(feaDir(root), 'jobs'), dirOf = (id) => path.join(home, id);
  const jobs = new Map();
  let last = null, closing = false;
  const label = feaDir(root), containers = { image, label };
  // Anything the last server left solving goes before this one starts. (No Docker, nothing left.)
  const sweep = remove ?? (solve === solvePart ? removeContainers : async () => 0);
  const cleared = sweep(label).catch(() => {});
  // Before each job too: a container a failed removal left behind (at the last server's end, or after a cancel) would
  // still be solving. A job starts only once none is left, or fails saying so.
  const clearOrphans = () => sweep(label).catch((e) => {
    const down = e?.code === 'ENOENT' || /cannot connect|docker\.sock|daemon/i.test(`${e?.stderr ?? ''}${e?.message ?? ''}`);
    throw Object.assign(Error(down ? 'solver unavailable' : 'container left behind'), { expose: true });
  });

  const surfaceFile = (id, index) => path.join(dirOf(id), `case-${index}.bin`);
  const waiting = () => [...jobs.values()].filter((j) => j.status === 'queued');
  const stage = (j) => {
    if (j.status !== 'queued') return j.status === 'running' ? j.stage : '';
    const running = [...jobs.values()].some((other) => other.status === 'running'), ahead = waiting().indexOf(j) + (running ? 1 : 0);
    if (j.turn) return 'Starting';
    return ahead ? `Waiting for ${ahead === 1 ? 'the job' : `${ahead} jobs`} ahead` : 'Waiting for a CFD run to finish';
  };
  const elapsed = (j) => (j.started ? ((j.ended ?? Date.now()) - j.started) / 1000 : null);
  const show = (j) => ({ id: j.id, setup: j.setup, part: j.part, status: j.status, stage: stage(j),
    position: j.status === 'queued' ? waiting().indexOf(j) + 1 : null, seconds: elapsed(j),
    submitted: j.submitted, finished: j.finished, error: j.error, result: j.result,
    surface: j.status === 'done' && fs.existsSync(surfaceFile(j.id, 0)) });
  const stored = (r) => ({ id: r.id, setup: r.request.setup, part: r.result?.part ?? null, status: r.status, stage: '', position: null,
    seconds: r.result?.seconds ?? null, submitted: r.submitted, finished: r.finished, error: r.error, result: r.result?.result ?? null,
    surface: r.status === 'done' && fs.existsSync(surfaceFile(r.id, 0)) });

  const record = (calculation, { id, status, setup, result, error, submitted, finished }) =>
    runs.put(calculation, { id, kind: 'fea', status, request: setup, result, error, files: null, bytes: 0, submitted, finished });
  const persist = (j) => {
    const { id, status, setup, calculation, part, result, error, submitted, finished } = j;
    return store?.putJob({ id, kind: 'fea', status, request: { setup, calculation }, result: { part, seconds: elapsed(j), result }, error, submitted, finished });
  };
  const save = async (j) => {
    const { status, calculation } = j;
    await persist(j);
    if (!calculation || !runs || status === 'running') return;
    try { await record(calculation, j); } catch (e) { console.error('recording the FEA run', e?.message ?? e); }
  };

  async function prune() {
    const old = fs.readdirSync(home).filter((id) => validId.test(id) && !jobs.has(id))
      .map((id) => [id, fs.statSync(dirOf(id)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(KEEP);
    for (const [id] of old) await fsp.rm(dirOf(id), { recursive: true, force: true });
  }

  async function study(j) {
    const dir = dirOf(j.id), part = parts.get(j.setup.part), { signal } = j.control;
    if (!part) throw bad('The part is no longer on this server. Upload it again.');
    fs.mkdirSync(dir, { recursive: true });
    await fsp.copyFile(parts.source(part.id), path.join(dir, 'source.step'));
    try {
      const total = j.setup.mesh.check ? 2 : 1, cases = j.setup.cases.length, solves = [];
      let missing = null;
      for (let i = 0; i < total; i++) {
        const mesh = total > 1 ? `, mesh ${i + 1} of ${total}` : '';
        const onProgress = (line) => {
          const step = /^\s*step\s+(\d+)/i.exec(line)?.[1];
          if (step) j.stage = `Solving${cases > 1 ? ` load case ${step} of ${cases}` : ''}${mesh}`;
          else if (line === 'Meshing' || line === 'Solving') j.stage = line + mesh;
        };
        try {
          const out = await solve(dir, solverRequest(j.setup, part, i ? FINER : 1), { ...containers, signal, onProgress });
          if (solves[0]) solves[0].surface = null;
          solves.push(out);
        } catch (e) {
          // The first mesh's numbers still stand when the second doesn't finish. They are only not confirmed.
          if (!i || signal.aborted) throw e;
          missing = solveError(e);
        }
      }
      signal.throwIfAborted();
      j.stage = 'Reading the results';
      const { surface, result } = studyResult({ setup: j.setup, part, solves, seconds: elapsed(j), missing });
      await Promise.all(surface.cases.map((fields, i) =>
        fsp.writeFile(surfaceFile(j.id, i), packSurface({ ...surface, ...fields }, true))));
      return result;
    } finally {
      await fsp.rm(path.join(dir, 'source.step'), { force: true });
    }
  }

  async function execute(j) {
    j.turn = true;
    await Promise.all([j.saved, cleared]);
    if (j.status !== 'queued' || closing) return;
    Object.assign(j, { status: 'running', stage: 'Starting', started: Date.now() });
    await save(j);
    let end;
    try {
      j.control.signal.throwIfAborted();
      await clearOrphans();
      end = { status: 'done', result: await study(j) };
    } catch (e) {
      const cancelled = j.control.signal.aborted;
      if (!cancelled && !e?.expose) console.error('solving an FEA job', e);
      end = cancelled ? { status: 'cancelled' } : { status: 'failed', error: solveError(e) };
      await fsp.rm(dirOf(j.id), { recursive: true, force: true }).catch(() => {});
    }
    // The next run may start only once this one's container is gone.
    await solverIdle();
    // A server that is stopping leaves the job as it was, for the next one to mark (recover).
    if (closing) return;
    Object.assign(end, { finished: now(), ended: Date.now(), stage: '' });
    j.ending = true;
    await save({ ...j, ...end });
    Object.assign(j, end);
    if (store) jobs.delete(j.id);
    try { await prune(); } catch (e) { console.error('cleaning up old FEA jobs', e.message); }
  }

  async function submit(setup, calculation = null) {
    const id = setup?.part, part = typeof id === 'string' ? parts.get(id) : null;
    if (!part) throw bad('Choose an uploaded part.');
    const j = { id: randomUUID().slice(0, 8), setup: checkSetup(setup, part), part: { id: part.id, name: part.name },
      calculation: typeof calculation === 'string' && calculation ? calculation : null, status: 'queued', stage: '',
      submitted: now(), finished: null, started: null, ended: null, error: null, result: null, control: new AbortController() };
    jobs.set(j.id, j); last = j;
    j.saved = save(j);
    j.work = withCfdLock(() => execute(j)).catch((e) => { Object.assign(j, { writeError: e, status: 'failed' }); console.error('saving the FEA job', e); });
    try { await j.saved; } catch (e) { jobs.delete(j.id); throw e; }
    return show(j);
  }

  async function get(id) {
    const j = jobs.get(id);
    if (j) {
      await j.saved;
      if (j.writeError) throw j.writeError;
      return show(j);
    }
    const r = validId.test(id) ? await store?.job(id) : null;
    if (r?.kind !== 'fea') throw bad('No such FEA job.', 404);
    return stored(r);
  }

  async function latest() {
    if (last) return get(last.id);
    const rows = await Promise.all(['done', 'failed', 'cancelled'].map((status) => store?.latestJob('fea', status)));
    const r = rows.filter(Boolean).sort((a, b) => b.submitted.localeCompare(a.submitted))[0];
    return r ? stored(r) : null;
  }

  async function cancel(id) {
    const j = jobs.get(id);
    if (!j) return get(id);
    if (j.status === 'queued') {
      Object.assign(j, { status: 'cancelled', finished: now() });
      j.saved = j.saved.then(() => save(j));
      await j.saved;
      if (store) jobs.delete(id);
    } else {
      // (a job already writing its last state keeps it: the cancel came too late)
      if (j.status === 'running' && !j.ending) j.control.abort();
      await j.work;
      if (j.writeError) throw j.writeError;
    }
    return show(j);
  }

  // Waits for a job to finish, at most this many seconds. → the job either way
  async function wait(id, seconds) {
    const j = jobs.get(id);
    if (j && active(j) && seconds > 0) {
      let timer;
      await Promise.race([j.work, new Promise((resolve) => { timer = setTimeout(resolve, 1000 * seconds); })]);
      clearTimeout(timer);
    }
    return get(id);
  }

  // A job run before its set-up was saved becomes the new calculation's run, and stays so as it goes on.
  async function attach(id, calculation) {
    if (!runs || typeof calculation !== 'string' || !calculation) throw bad('Choose a saved calculation.');
    const j = jobs.get(id);
    if (j?.calculation && j.calculation !== calculation) throw bad('That run belongs to another calculation.', 409);
    if (j?.ending) await j.work;
    else if (j) j.calculation = calculation;
    const job = await get(id);
    try {
      // The stored job learns its calculation too, or a restart would leave the run under it unfinished.
      if (j && !j.ending) await (j.saved = j.saved.then(() => persist(j)));
      await record(calculation, job);
    } catch (e) {
      if (j && !j.ending) j.calculation = null;
      throw e;
    }
    return job;
  }

  // At startup: the last server's unfinished jobs failed, in the store and under their calculations.
  async function recover() {
    let cut = 0;
    for (const status of ['queued', 'running']) {
      // A batch at a time (the store gives the newest 200): each one leaves its status, so the next batch is the rest.
      for (let rows = await store?.recentJobs('fea', undefined, status) ?? []; rows.length; rows = await store.recentJobs('fea', undefined, status)) {
        for (const r of rows) {
          const { setup, calculation } = r.request, end = { status: 'failed', error: INTERRUPTED, finished: now() };
          await store.putJob({ ...r, ...end });
          if (calculation && runs) {
            await record(calculation, { ...stored(r), ...end, setup }).catch((e) => console.error('recording the FEA run', e.message));
          }
          await fsp.rm(dirOf(r.id), { recursive: true, force: true });
          cut++;
        }
      }
    }
    return cut;
  }

  // As the server stops: ends the solver's container. The job is marked at the next start.
  function close() {
    closing = true;
    for (const j of jobs.values()) j.control.abort();
  }

  async function surface(id, index) {
    const j = await get(id), i = Number(index ?? 0);
    if (j.status !== 'done') throw bad('That job has no result to show.', 404);
    if (!Number.isInteger(i) || !j.result.cases[i]) throw bad('No such load case.', 404);
    if (!j.surface) throw bad('The pictures of older jobs are removed. Run it again to see them.', 404);
    return { job: j, step: j.result.cases[i], file: surfaceFile(j.id, i) };
  }

  // A case drawn as a PNG, its highest stresses marked. deform: how many times the movement is drawn, or 'auto'.
  // view: 'peak' (the default) turns the part to show the stress the factor uses, or else the highest. Colours run to the highest settled stress where there is one, so that a corner's false peak doesn't wash out the rest.
  async function picture(id, { index = 0, view = 'peak', field = 'stress', deform = 0, theme = 'dark', width = 1200, height = 800 } = {}) {
    if (!['stress', 'displacement'].includes(field)) throw bad('field: stress or displacement.');
    if (view !== 'peak') view = pictureView(view);
    const { job, step, file } = await surface(id, index), bytes = await fsp.readFile(file);
    const drawing = readSurface(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const size = Math.hypot(...[0, 1, 2].map((k) => {
      let low = Infinity, high = -Infinity;
      for (let i = k; i < drawing.positions.length; i += 3) { low = Math.min(low, drawing.positions[i]); high = Math.max(high, drawing.positions[i]); }
      return high - low;
    }));
    const times = deform === 'auto' ? (step.movement > 0 ? Number((0.05 * size / step.movement).toPrecision(2)) : 0) : Number(deform);
    if (!(times >= 0 && times <= 1e9)) throw bad('deform: auto, or a number from 0.');
    if (view === 'peak') view = viewOf(drawing, step.peaks[step.governing ?? 0].at);
    const best = field === 'stress' && step.governing !== null ? step.peaks[step.governing].stress : null;
    // The two highest, the highest in the open and the one the factor would use, each with why it can't be believed.
    const open = step.peaks.findIndex((p) => !p.sharpCorner && !p.nearSupport);
    const marked = field !== 'stress' || times ? [] : [...new Set([0, 1, open, step.governing])].map((i) => step.peaks[i]).filter(Boolean);
    const labels = marked.map((p) => ({ at: p.at, text: `${Number(p.stress.toPrecision(3))} MPa${
      p.sharpCorner ? ', sharp corner' : p.nearSupport ? ', at a support' : p.settled ? '' : ', not settled'}` }));
    return drawSurface(drawing, { view, field, width, height, theme: theme === 'light' ? 'light' : 'dark', deform: times, labels,
      range: best !== null && best < step.peak.stress ? [0, best] : undefined,
      yield: field === 'stress' ? job.setup.material.yield ?? undefined : undefined,
      title: `${step.name}: ${field === 'stress' ? 'von Mises stress, MPa' : 'movement, mm'}${times ? `, movement drawn x${times}` : ''}` });
  }

  const router = express.Router(), json = express.json({ limit: '1mb' });
  router.post('/', json, async (req, res) => res.json(await submit(req.body?.setup, req.body?.calculation)));
  router.get('/latest', async (req, res) => res.json(await latest()));
  router.get('/:id', async (req, res) => res.json(await get(req.params.id)));
  router.post('/:id/cancel', async (req, res) => res.json(await cancel(req.params.id)));
  router.post('/:id/calculation', json, async (req, res) => res.json(await attach(req.params.id, req.body?.calculation)));
  router.get('/:id/surface', async (req, res) => {
    const { file } = await surface(req.params.id, req.query.case);
    res.sendFile(file, { cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600', 'Content-Type': 'application/octet-stream' } });
  });
  router.get('/:id/picture', async (req, res) => {
    const { case: index, view, field, deform, theme } = req.query;
    sendPicture(res, await picture(req.params.id, { index, view, field, deform, theme }));
  });
  router.use(sendFeaErrors('handling an FEA job'));

  // the parts that jobs not yet finished need (createFeaParts' keep)
  const partsInUse = () => [...jobs.values()].filter(active).map((j) => j.setup.part);
  return { router, submit, get, latest, cancel, wait, attach, recover, close, picture, partsInUse };
}
