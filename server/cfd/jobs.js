// CFD checks as background jobs, one OpenFOAM run at a time (each uses the machine's cores). The page (POST
// /api/cfd/jobs) and the agents (MCP run_cfd_check) share the queue. Each job and its result are kept in the store
// (server/store.js), so a finished check outlives a restart; its case files on disk are kept for the last few checks only
// (CFD_KEEP, default 5), since the result holds everything the page and the agents read.
//   POST /api/cfd/jobs        { design, mesh?, calculation? } → the job (calculation: the saved calculation it is a
//                             run of, server/workspace.js: the run is then recorded under it as well)
//   GET  /api/cfd/jobs/:id    the job: status queued | running | done | failed, progress, result (with the fields
//                             for the page's pictures: server/cfd/channelFields.js)
//   GET  /api/cfd/latest      the last check that finished: { job, forDesign (the design as the page sent it) }
//   POST /api/cfd/find        { design } → the newest finished check of that design, or else (an open sink's, for its
//                             streamlines) of the same flow: { job, forDesign } (forDesign: the design asked about when
//                             it matched exactly, so the page's comparison holds), or null
// A finished check's result carries its effect on the design (cfdEffect): the hottest source and the pressure drop as
// the solver has them for the design as it is, and as the CFD would make them.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { cfdChannel, cfdUnsupported, compareRows, evenlyHeated, runDir, tier1Channel, tier1Solve } from './compare.js';
import { channelVisual } from './channelFields.js';
import { cfdDuct, ductRows, solverFlow } from './ductCheck.js';
import { ductCase } from './duct.js';
import { ductResult } from './ductFields.js';
import { withCfdLock } from './lock.js';
import { completeDesign } from '../../src/lib/thermal/settings.js';
import { designErrors } from '../../src/lib/thermal/design.js';
import { quickSolve } from '../../src/engine/thermal/index.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const KEEP = Math.max(1, Number(process.env.CFD_KEEP) || 5);

// Deletes the case folders of all but the newest `keep` checks (job-*; the validation runs beside them are left
// alone). Returns the folders deleted.
export function pruneCases(runs, keep = KEEP) {
  let dirs;
  try { dirs = fs.readdirSync(runs, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('job-')).map((e) => path.join(runs, e.name)); } catch { return []; }
  const old = dirs.map((d) => [d, fs.statSync(d).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(keep).map(([d]) => d);
  for (const d of old) fs.rmSync(d, { recursive: true, force: true });
  return old;
}

// the size of a folder's files, bytes (0 if it isn't there)
export function folderBytes(dir) {
  let n = 0;
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += fs.statSync(path.join(e.parentPath, e.name)).size; } catch { return 0; }
  return n;
}

// What the check changes for the design as it is (sources, interface and all): { Tpeak, dp } each { solver, cfd }.
// An open sink's: the solver again with the CFD's split of the air (its share through the fins), and the CFD's drop
// once the streams have mixed (else the solver's with the CFD's difference across the sink). A ducted sink's: the CFD
// ran one channel heated evenly, so its differences from the solver on that same channel carry over: the base's mean
// rise to the hottest source, the channel's drop to the sink's.
export function cfdEffect(design, result) {
  const now = quickSolve(design), c = result.cfd, t1 = result.tier1;
  if (result.kind === 'duct') {
    const withCfd = quickSolve(design, { share: c.share });
    return { Tpeak: { solver: now.Tpeak, cfd: withCfd.Tpeak }, dp: { solver: now.dp, cfd: Number.isFinite(c.dpMixed) ? c.dpMixed : now.dp + (c.dp - t1.dpExit) } };
  }
  return { Tpeak: { solver: now.Tpeak, cfd: now.Tpeak + (c.Tbottom - t1.Tbottom) }, dp: { solver: now.dp, cfd: now.dp + (c.dp - t1.dp) } };
}

// runs: where a calculation's runs are recorded, if the server has projects: { put(calculation, run) (as
// server/workspace.js putRun's run), dropped(folders) (case folders deleted here) }, both async.
// A finished or failed job as its calculation's run (server/workspace.js putRun): the comparison and its effect,
// without the fields for the pictures (the job in the store has those), and its case folder while that is kept.
export function jobRun(root, j) {
  const dir = runDir(root, `job-${j.id}`), r = j.result, kept = j.status === 'done' && fs.existsSync(dir);
  return { id: j.id, kind: 'cfd', status: j.status, request: { design: j.sent, mesh: j.mesh }, result: r ? { kind: r.kind, rows: r.rows, effect: r.effect } : null,
    error: j.error || null, files: kept ? dir : null, bytes: kept ? folderBytes(dir) : 0, submitted: j.submitted, finished: j.finished || null };
}

export function createCfdJobs(root, store, runs = null) {
  const jobs = new Map(), queue = [];
  let running = null;

  const view = (j) => j && ({ id: j.id, status: j.status, mesh: j.mesh, submitted: j.submitted, finished: j.finished || null, progress: j.progress, error: j.error || null, result: j.result || null, design: j.design });
  // a job from the store (a finished one, or one a restart cut short), as view gives it
  // (a check finished before results carried their effect gets it here, once)
  const effects = new Map();
  // (and an open sink's split over the tips and past the sides, read from its case files while they are kept)
  const splits = new Map();
  const splitOf = (r, design) => {
    if (!splits.has(r.id)) {
      let v = null;
      try {
        const dir = runDir(root, `job-${r.id}`);
        if (fs.existsSync(path.join(dir, 'DONE'))) { const x = ductResult(dir, ductCase(design, r.request.mesh || 'base').meta); v = { tipShare: x.tipShare, sideShare: x.sideShare }; }
      } catch { v = null; }
      splits.set(r.id, v);
    }
    return splits.get(r.id);
  };
  const withEffect = (r, design) => {
    if (!r.result || r.status !== 'done') return r.result;
    let out = r.result;
    if (!out.effect) {
      if (!effects.has(r.id)) { try { effects.set(r.id, cfdEffect(design, out)); } catch { effects.set(r.id, null); } }
      out = { ...out, effect: effects.get(r.id) };
    }
    if (out.kind === 'duct' && !Number.isFinite(out.cfd?.tipShare)) { const sp = splitOf(r, design); if (sp) out = { ...out, cfd: { ...out.cfd, ...sp } }; }
    return out;
  };
  const stored = (r) => { if (!r) return r; const design = completeDesign(r.request.design); return { id: r.id, status: r.status, mesh: r.request.mesh, submitted: r.submitted, finished: r.finished, progress: null, error: r.error, result: withEffect(r, design), design }; };
  const save = async (j) => {
    await store?.putJob({ id: j.id, kind: 'cfd', status: j.status, request: { design: j.sent, mesh: j.mesh },
      result: j.result || null, error: j.error || null, submitted: j.submitted, finished: j.finished || null });
    if (j.calculation && runs) {
      try { await runs.put(j.calculation, jobRun(root, j)); } catch (e) { console.error('recording the CFD run', e.message); }
    }
  };

  async function check(j) {
    const dir = runDir(root, `job-${j.id}`), progress = (p) => { j.progress = p; };
    if (j.design.coolant.duct === 'open' && j.design.coolant.fluid === 'air') {
      // an open sink: the flow around it, in its duct (server/cfd/ductCheck.js)
      const t1 = solverFlow(j.design), { cfd, visual, visualError } = await cfdDuct(j.design, j.mesh, dir, progress);
      return { kind: 'duct', tier1: t1, cfd, rows: ductRows(t1, cfd), visual, visualError };
    }
    const res = tier1Solve(j.design), t1 = tier1Channel(j.design, res), cfd = await cfdChannel(j.design, j.mesh, dir, progress);
    // the fields for the page's pictures; the comparison stands without them
    let visual = null, visualError = null;
    // (a pin cell's O-grids aren't on one grid: its section pictures aren't drawn yet)
    if (j.design.fin.type.startsWith('pin')) visualError = 'Pictures of a pin cell aren\'t drawn yet.';
    else try { visual = channelVisual(evenlyHeated(j.design), res, dir); } catch (e) { visualError = e.message; }
    return { kind: 'channel', tier1: { ...t1, ms: Math.round(t1.ms) }, cfd, rows: compareRows(t1, cfd), visual, visualError };
  }

  async function pump() {
    if (running || !queue.length) return;
    const j = (running = queue.shift());
    try { await j.saved; } catch {
      jobs.delete(j.id); running = null; pump(); return;
    }
    j.status = 'running'; j.progress = { stage: 'starting', iteration: 0, of: 0 };
    let result, error, status;
    try {
      result = await withCfdLock(() => check(j));
      result.effect = cfdEffect(j.design, result);
      status = 'done';
    } catch (e) {
      status = 'failed'; error = /docker|daemon|Cannot connect/i.test(e.message) ? 'Docker isn\'t running: start Docker Desktop.' : e.message;
    }
    const end = { status, result, error, finished: new Date().toISOString() };
    try { await save({ ...j, ...end }); Object.assign(j, end); }
    catch (e) { console.error('saving the CFD job', e); j.writeError = e; }
    try {
      const dropped = pruneCases(path.join(root, 'cfd', 'runs'));
      if (dropped.length) await runs?.dropped(dropped);
    } catch (e) { console.error('cleaning up old CFD cases', e.message); }
    running = null; pump();
  }

  async function submit(design, mesh = 'base', calculation = null) {
    const d = completeDesign(design), why = cfdUnsupported(d) || designErrors(d)[0];
    if (why) throw bad(why);
    if (!['base', 'fine'].includes(mesh)) throw bad('mesh: base or fine.');
    const j = { id: randomUUID().slice(0, 8), status: 'queued', mesh, design: d, sent: design, calculation: typeof calculation === 'string' && calculation ? calculation : null, submitted: new Date().toISOString(), progress: { stage: 'queued', iteration: 0, of: 0 } };
    j.saved = save(j);
    jobs.set(j.id, j); queue.push(j); pump();
    await j.saved;
    return view(j);
  }
  const get = async (id) => {
    const j = jobs.get(id);
    if (j) {
      await j.saved;
      if (j.writeError) throw j.writeError;
      return view(j);
    }
    const r = await store?.job(id);
    if (r?.kind !== 'cfd') throw bad('No such CFD job.');
    return stored(r);
  };
  const latest = async () => { const r = await store?.latestJob('cfd'); return r ? { job: stored(r), forDesign: r.request.design } : null; };
  // a design's checks: the same design (completed, so key order and defaults don't matter), or the same flow (what an
  // open sink's flow-only check depends on: the base's footprint, the fins, the coolant)
  const find = async (design) => {
    const d = completeDesign(design), key = JSON.stringify(d), flow = (x) => JSON.stringify([x.base.L, x.base.W, x.fin, x.coolant]);
    let flowMatch = null;
    for (const r of await store?.recentJobs('cfd') || []) {
      if (!r.result) continue;
      const rd = completeDesign(r.request.design);
      if (JSON.stringify(rd) === key) return { job: stored(r), forDesign: design };
      if (!flowMatch && r.result.kind === 'duct' && flow(rd) === flow(d)) flowMatch = { job: stored(r), forDesign: r.request.design };
    }
    return flowMatch;
  };

  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  router.post('/jobs', async (req, res) => { try { res.json(await submit(req.body?.design, req.body?.mesh, req.body?.calculation)); } catch (e) { res.status(e.expose ? 400 : 500).json({ error: e.message }); } });
  router.get('/jobs/:id', async (req, res) => { try { res.json(await get(req.params.id)); } catch (e) { res.status(e.expose ? 404 : 500).json({ error: e.message }); } });
  router.get('/latest', async (req, res) => res.json(await latest()));
  router.post('/find', async (req, res) => { try { res.json(await find(req.body?.design)); } catch (e) { res.status(400).json({ error: e.message }); } });

  return { router, submit, get, latest, find };
}
