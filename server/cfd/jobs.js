// CFD checks as background jobs, one OpenFOAM run at a time (each uses the machine's cores). The page (POST
// /api/cfd/jobs) and the agents (MCP run_cfd_check) share the queue. Each job and its result are kept in the store
// (server/db.js), so a finished check outlives a restart; its case files on disk are kept for the last few checks only
// (CFD_KEEP, default 5), since the result holds everything the page and the agents read.
//   POST /api/cfd/jobs        { design, mesh? } → the job
//   GET  /api/cfd/jobs/:id    the job: status queued | running | done | failed, progress, result (with the fields
//                             for the page's pictures: server/cfd/channelFields.js)
//   GET  /api/cfd/latest      the last check that finished: { job, forDesign (the design as the page sent it) }
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { cfdChannel, cfdUnsupported, compareRows, evenlyHeated, runDir, tier1Channel, tier1Solve } from './compare.js';
import { channelVisual } from './channelFields.js';
import { cfdDuct, ductRows, solverFlow } from './ductCheck.js';
import { completeDesign } from '../../src/lib/thermal/settings.js';
import { designErrors } from '../../src/lib/thermal/design.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const KEEP = Math.max(1, Number(process.env.CFD_KEEP) || 5);

// Deletes the case folders of all but the newest `keep` checks (job-*; the validation runs beside them are left alone).
export function pruneCases(runs, keep = KEEP) {
  let dirs;
  try { dirs = fs.readdirSync(runs, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('job-')).map((e) => path.join(runs, e.name)); } catch { return 0; }
  const old = dirs.map((d) => [d, fs.statSync(d).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(keep);
  for (const [d] of old) fs.rmSync(d, { recursive: true, force: true });
  return old.length;
}

export function createCfdJobs(root, store) {
  const jobs = new Map(), queue = [];
  let running = null;

  const view = (j) => j && ({ id: j.id, status: j.status, mesh: j.mesh, submitted: j.submitted, finished: j.finished || null, progress: j.progress, error: j.error || null, result: j.result || null, design: j.design });
  // a job from the store (a finished one, or one a restart cut short), as view gives it
  const stored = (r) => r && { id: r.id, status: r.status, mesh: r.request.mesh, submitted: r.submitted, finished: r.finished, progress: null, error: r.error, result: r.result, design: completeDesign(r.request.design) };
  const save = (j) => store?.putJob({ id: j.id, kind: 'cfd', status: j.status, request: { design: j.sent, mesh: j.mesh }, result: j.result || null, error: j.error || null, submitted: j.submitted, finished: j.finished || null });

  async function pump() {
    if (running || !queue.length) return;
    const j = (running = queue.shift());
    j.status = 'running'; j.progress = { stage: 'starting', iteration: 0, of: 0 };
    try {
      if (j.design.coolant.duct === 'open' && j.design.coolant.fluid === 'air') {
        // an open sink: the flow around it, in its duct (server/cfd/ductCheck.js)
        const t1 = solverFlow(j.design), dir = runDir(root, `job-${j.id}`);
        const { cfd, visual, visualError } = await cfdDuct(j.design, j.mesh, dir, (p) => { j.progress = p; });
        j.result = { kind: 'duct', tier1: t1, cfd, rows: ductRows(t1, cfd), visual, visualError };
        j.status = 'done';
        return;
      }
      const res = tier1Solve(j.design), t1 = tier1Channel(j.design, res), dir = runDir(root, `job-${j.id}`);
      const cfd = await cfdChannel(j.design, j.mesh, dir, (p) => { j.progress = p; });
      // the fields for the page's pictures; the comparison stands without them
      let visual = null, visualError = null;
      try { visual = channelVisual(evenlyHeated(j.design), res, dir); } catch (e) { visualError = e.message; }
      j.result = { kind: 'channel', tier1: { ...t1, ms: Math.round(t1.ms) }, cfd, rows: compareRows(t1, cfd), visual, visualError };
      j.status = 'done';
    } catch (e) {
      j.status = 'failed'; j.error = /docker|daemon|Cannot connect/i.test(e.message) ? 'Docker isn\'t running: start Docker Desktop.' : e.message;
    } finally {
      j.finished = new Date().toISOString(); running = null;
      try { save(j); } catch (e) { console.error('saving the CFD job', e); }
      pruneCases(path.join(root, 'cfd', 'runs'));
      pump();
    }
  }

  function submit(design, mesh = 'base') {
    const d = completeDesign(design), why = cfdUnsupported(d) || designErrors(d)[0];
    if (why) throw bad(why);
    if (!['base', 'fine'].includes(mesh)) throw bad('mesh: base or fine.');
    const j = { id: randomUUID().slice(0, 8), status: 'queued', mesh, design: d, sent: design, submitted: new Date().toISOString(), progress: { stage: 'queued', iteration: 0, of: 0 } };
    jobs.set(j.id, j); queue.push(j); save(j); pump();
    return view(j);
  }
  const get = (id) => {
    if (jobs.has(id)) return view(jobs.get(id));
    const r = store?.job(id);
    if (r?.kind !== 'cfd') throw bad('No such CFD job.');
    return stored(r);
  };
  const latest = () => { const r = store?.latestJob('cfd'); return r ? { job: stored(r), forDesign: r.request.design } : null; };

  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  router.post('/jobs', (req, res) => { try { res.json(submit(req.body?.design, req.body?.mesh)); } catch (e) { res.status(e.expose ? 400 : 500).json({ error: e.message }); } });
  router.get('/jobs/:id', (req, res) => { try { res.json(get(req.params.id)); } catch (e) { res.status(404).json({ error: e.message }); } });
  router.get('/latest', (req, res) => res.json(latest()));

  return { router, submit, get, latest };
}
