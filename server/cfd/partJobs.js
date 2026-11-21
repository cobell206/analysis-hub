// The imported part's CFD queue. Each fidelity checks the mesh before solving and keeps the view and convergence
// history after removing the solver fields. The store keeps the full job, and a saved calculation keeps its summary.
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { K0 } from './common.js';
import { dragAveraged, generalPartCase, partDragRows, partMonitor, partSettle } from './generalPart.js';
import { withCfdLock } from './lock.js';
import { writePartView } from './partFields.js';
import { partIterations, partPlan } from './partPlan.js';
import { readMonitors, runCase, writeCase } from './run.js';

const levels = { draft: ['draft'], standard: ['draft', 'standard'], fine: ['standard', 'fine'] };
const caseName = (id, fidelity) => `partjob-${id}-${fidelity}`;
const casePattern = /^partjob-([\da-f]{8})-(draft|standard|fine)$/;
const viewFiles = new Set(['view.json', 'surface.bin', 'volume.bin', 'streamlines.bin']);
const caseFiles = new Set(['view', 'postProcessing', 'MESH_REPORT', 'MESH_SECONDS', 'SNAP_TOLERANCE', 'system']);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const read = (dir) => (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } };
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const num = (v) => v != null && v !== '' && Number.isFinite(+v) ? +v : null;
const pct = (a, b) => a && b !== null ? num(100 * (b / a - 1)) : null;

function meshResults(log, meta) {
  const report = Object.fromEntries(log('MESH_REPORT').trim().split('\n').filter(Boolean)
    .map((line) => { const [key, ...values] = line.trim().split(/\s+/); return [key, values.map(num)]; }));
  const fluid = log('log.checkMesh.fluid'), solid = meta.solid ? log('log.checkMesh.solid') : '';
  const [requested = meta.layers?.n ?? 0, achieved = null, , covered = null] = report.layers ?? [];
  const [, , volumeErrorPct = null, , , areaErrorPct = null, coveragePct = covered === 0 ? 0 : null] = report.geometry ?? [];
  const cells = (s) => num(/^\s*cells:\s+(\d+)/m.exec(s)?.[1]);
  const quality = (s) => /Mesh OK/.test(s) ? 'ok' : /Failed \d+ mesh checks/.exec(s)?.[0] ?? null;
  return { fluidCells: cells(fluid), solidCells: cells(solid), seconds: num(log('MESH_SECONDS').trim()),
    layers: { requested, achieved, coveragePct }, volumeErrorPct, areaErrorPct,
    quality: { fluid: quality(fluid), solid: quality(solid) }, snapTolerance: num(log('SNAP_TOLERANCE').trim()) };
}

function meshFits(result, mesh, meta) {
  const { layers, volumeErrorPct, areaErrorPct, quality } = mesh;
  return Boolean(result.ok) && layers.coveragePct >= 50
    && volumeErrorPct !== null && (!meta.solid || Math.abs(volumeErrorPct) <= 5)
    && areaErrorPct !== null && Math.abs(areaErrorPct) <= 8
    && ![quality.fluid, quality.solid].some((q) => q?.startsWith('Failed'));
}

const dragReference = ({ rho, U, area }) => 0.5 * rho * U ** 2 * area * 1e-6;

function readDragHistory(dir, meta) {
  const m = readMonitors(dir), reference = dragReference(meta);
  const inlet = new Map(partMonitor(m, 'inletP')), outlet = new Map(partMonitor(m, 'outletP'));
  let dp = null;
  // Pressure is written less often than forces. Keep the latest paired reading until the next one arrives.
  return partDragRows(m, meta.scale).map(([iteration, drag]) => {
    dp = num(meta.rho * (inlet.get(iteration) - outlet.get(iteration))) ?? dp;
    return [iteration, num(drag / reference), dp];
  });
}

function solveResults(dir, log, result, meta) {
  const m = readMonitors(dir), last = (key) => partMonitor(m, key).at(-1)?.[1];
  const iterations = num([...log(`log.${meta.solver}`).matchAll(/^Time = (\d+)\s*$/gm)].at(-1)?.[1]);
  if (!meta.solid) {
    const rows = partDragRows(m, meta.scale).slice(-dragAveraged(result.settled)), reference = dragReference(meta);
    const mean = (fn) => num(rows.reduce((sum, row) => sum + fn(row), 0) / rows.length);
    const drag = mean((r) => r[1]), pressureDrag = mean((r) => r[2]), viscousDrag = mean((r) => r[3]);
    const dragSD = Math.sqrt(mean((r) => (r[1] - drag) ** 2) ?? NaN);
    return { cd: drag === null ? null : num(drag / reference), drag, pressureDrag, viscousDrag,
      cdSD: num(dragSD / reference), area: meta.area, dp: num(meta.rho * (last('inletP') - last('outletP'))),
      massFlow: num(last('outletFlow') * meta.scale * meta.rho),
      iterations, averaged: rows.length || null, settled: result.settled ?? null, minutes: num(result.ms / 60000) };
  }
  const Tk = K0 + meta.Tin, rise = (key) => num(last(key) - Tk);
  const Tmax = rise('partMax'), massFlow = num(last('outletFlow') * meta.scale);
  const outletT = new Map(partMonitor(m, 'outletT'));
  const heat = partMonitor(m, 'outletFlow').findLast(([i, flow]) => Number.isFinite(flow * (outletT.get(i) - Tk)));
  const outletW = heat ? heat[1] * meta.scale * meta.cp * (outletT.get(heat[0]) - Tk) : null;
  return { dp: num(last('inletP') - last('outletP')), Tmax, Tmean: rise('partMean'), Tout: rise('outletT'),
    R: Tmax !== null && meta.heatIn > 0 ? num(Tmax / meta.heatIn) : null, heatBalancePct: pct(meta.heatIn, outletW),
    massFlow, iterations, settled: result.settled ?? null, minutes: num(result.ms / 60000) };
}

const historyOf = (drag, rows = []) => {
  const samples = rows.length > 300 ? Array.from({ length: 300 }, (_, i) => rows[Math.round(i * (rows.length - 1) / 299)]) : rows;
  const keys = drag ? ['iteration', 'cd', 'dp'] : ['iteration', 'Tmax', 'Tmean', 'Tout', 'dp'];
  return Object.fromEntries(keys.map((key, i) => [key, samples.map((row) => row[i])]));
};

// Extrapolate the decay of the relative change between the same windows the settle test uses.
function projectedIterations(rows, { window, tol }) {
  const last = rows.at(-1)?.[0];
  if (last === undefined || rows[0][0] > last - 3 * window + 10) return null;
  const means = Array.from({ length: 3 }, (_, i) => {
    const end = last - i * window, samples = rows.filter(([iteration]) => iteration > end - window && iteration <= end);
    return samples.length < 2 ? NaN : samples.reduce((sum, row) => sum + row[1], 0) / samples.length;
  });
  const [a, b, c] = means, change = Math.abs((a - b) / a), previous = Math.abs((b - c) / b);
  if (!(change > tol && change < previous && Number.isFinite(previous))) return null;
  return num(Math.ceil(last + window * Math.log(tol / change) / Math.log(change / previous)));
}

function failure(details, result, mesh, stage, drag) {
  if (/docker daemon|docker\.sock|spawn docker ENOENT|Docker (?:Desktop|is not running|isn['’]t running)/i.test(details)) return 'Start Docker Desktop and try again.';
  if ((result?.code ?? result?.exitCode) === 137 || /\b(?:exit(?:ed)?(?: with)?(?: code| status)?[ :]+137|out of memory|oom[- ]kill(?:ed)?|\d+\s+Killed\s)/i.test(details)) {
    return 'The run ran out of memory, so choose a coarser fidelity and try again.';
  }
  if (/expected one connected fluid|no (?:closed )?fluid (?:region|cells)|point .*not inside the mesh|no cells in (?:any|the fluid) region/i.test(details)) {
    return 'The mesher could not form a closed fluid region, so check the part and duct placement.';
  }
  if (/floating point exception|\bSIGFPE\b|negative (?:initial )?temperature|temperature[^\n]*(?:out of range|outside)|out of range[^\n]*temperature/i.test(details)) {
    return drag ? 'The solver diverged, so try a finer mesh or a lower air speed.'
      : 'The solver diverged, so try a finer mesh or check the air speed and heat.';
  }
  if (/zero wall layers added/i.test(details) || (mesh?.layers.requested > 0 && mesh.layers.coveragePct === 0)) {
    return 'The mesher added no wall layers, so try a finer fidelity or increase the clearance.';
  }
  if (stage === 'fields') return 'The result files could not be built, so run the job again.';
  return 'The run could not finish, so check the setup and try again.';
}

function lastLog(dir, log) {
  const latest = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.startsWith('log.'))
    .map(({ name }) => [name, stat(path.join(dir, name))?.mtimeMs ?? 0]).sort((a, b) => b[1] - a[1])[0];
  return latest ? log(latest[0]) : '';
}

function slim(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (!caseFiles.has(name) && !name.startsWith('log.')) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

function prune(runs) {
  if (!fs.existsSync(runs)) return;
  const groups = new Map();
  for (const entry of fs.readdirSync(runs, { withFileTypes: true })) {
    const id = entry.isDirectory() && casePattern.exec(entry.name)?.[1];
    if (!id) continue;
    const dir = path.join(runs, entry.name), s = stat(dir);
    if (!s) continue;
    const group = groups.get(id) ?? { dirs: [], at: Infinity };
    group.dirs.push(dir); group.at = Math.min(group.at, s.birthtimeMs || s.mtimeMs); groups.set(id, group);
  }
  for (const group of [...groups.values()].sort((a, b) => b.at - a.at).slice(5)) {
    for (const dir of group.dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
}

const docker = (args) => new Promise((resolve, reject) => {
  childProcess.execFile('docker', args, { timeout: 5000 }, (error) => error ? reject(error) : resolve());
});

// A cancel can arrive while docker run is still creating the named container. Retry while its CLI is alive.
async function stop(j, name) {
  while (j.container === name) {
    try { await docker(['kill', name]); return; } catch { if (j.container === name) await delay(200); }
  }
}

function stageCase(dir, c) {
  writeCase(dir, c.files);
  fs.copyFileSync(c.stl.from, path.join(dir, c.stl.to));
}

export function createPartJobs(root, store, { parts, runs, plan = partPlan, view = writePartView, run = runCase }) {
  const cases = path.resolve(root, 'cfd', 'runs'), jobs = new Map();
  let last = null;
  const folder = (id, fidelity) => path.join(cases, caseName(id, fidelity));
  const viewDir = (id, fidelity) => {
    if (!casePattern.test(caseName(id, fidelity))) return null;
    const dir = folder(id, fidelity), view = path.join(dir, 'view');
    return stat(dir)?.isDirectory() && stat(view)?.isDirectory() ? view : null;
  };
  const result = (j) => ({ part: j.part, plan: j.plan, runs: j.runs, sensitivity: j.sensitivity });
  // A job as its calculation's run: the set-up and each finished mesh's numbers (the store keeps the rest).
  const record = (calculation, { id, status, setup, runs: all, sensitivity, error, submitted, finished }) => {
    const meshes = all.filter((r) => r.status === 'done').map(({ fidelity, numbers }) => ({ fidelity, numbers }));
    return runs.put(calculation, { id, kind: 'part', status, request: setup,
      result: meshes.length ? { runs: meshes, sensitivity } : null, error, files: null, bytes: 0, submitted, finished });
  };
  const save = async (j) => {
    const { id, status, setup, error, submitted, finished } = j;
    await store?.putJob({ id, kind: 'part', status, request: { setup }, result: result(j), error, submitted, finished });
    if (!j.calculation || !runs || status === 'running') return;
    try { await record(j.calculation, j); } catch (e) { console.error('recording the part CFD run', e?.message ?? e); }
  };
  const show = (j) => ({ id: j.id, status: j.status, submitted: j.submitted, finished: j.finished, error: j.error,
    setup: j.setup, part: j.part, plan: j.plan, progress: j.progress, sensitivity: j.sensitivity,
    runs: j.runs.map((r) => ({ ...r, view: r.view && Boolean(viewDir(j.id, r.fidelity)) })) });
  const stored = (r) => ({ id: r.id, status: r.status, submitted: r.submitted, finished: r.finished, error: r.error,
    setup: r.request.setup, part: r.result?.part ?? null, plan: r.result?.plan ?? null, progress: null,
    runs: r.result?.runs ?? [], sensitivity: r.result?.sensitivity ? { cdPct: null, ...r.result.sensitivity } : null });

  async function prepare(setup, submit = false) {
    if (!setup || typeof setup.part !== 'string' || typeof setup.fidelity !== 'string' || !Object.hasOwn(levels, setup.fidelity)) {
      throw bad('Choose a part and draft, standard or fine fidelity.');
    }
    const part = await parts.get(setup.part);
    if (!part) throw bad('Choose an uploaded part.');
    if (submit && part.closed === false) throw bad('Repair the part surface before starting a run.');
    const stlPath = await parts.stlPath(setup.part);
    try { return { part, stlPath, plan: await plan(stlPath, setup) }; } catch (e) { throw bad(e.message); }
  }

  const progress = (j, fidelity, stage) => {
    const minutes = num(j.plan.levels[fidelity].minutes);
    return { fidelity, stage, iteration: 0, of: null, etaSeconds: minutes === null ? null : minutes * 60,
      history: historyOf(j.plan.physics === 'drag') };
  };

  async function runNamed(j, dir, options) {
    const name = path.basename(dir);
    j.container = name;
    try { return await run(dir, { name, cpus: 1, ...options }); }
    finally { j.container = null; }
  }

  async function selectMesh(j, r, dir, level) {
    const tries = [];
    let opts = level.opts, best, checks;
    while (tries.length < 3) {
      const c = await generalPartCase(j.stlPath, { ...opts, meshOnly: true }, level.tune);
      if (j.cancelled) return null;
      if (stat(dir)) throw new Error('The mesh check directory already exists.');
      let fit;
      try {
        stageCase(dir, c);
        const result = await runNamed(j, dir, { solver: c.meta.solver }).catch(() => ({ ok: false }));
        const mesh = meshResults(read(dir), c.meta);
        const { fluidCells, solidCells, layers: { coveragePct }, volumeErrorPct, areaErrorPct } = mesh;
        const cells = c.meta.solid ? (fluidCells === null || solidCells === null ? null : fluidCells + solidCells) : fluidCells;
        const volumeError = volumeErrorPct === null ? Infinity : Math.abs(volumeErrorPct);
        const surfaceCell = Number(c.meta.size) / 2 ** c.meta.level;
        fit = !j.cancelled && meshFits(result, mesh, c.meta);
        tries.push({ surfaceCell, cells, coveragePct, volumeErrorPct, areaErrorPct, fit });
        if (fit || !best || volumeError < best.volumeError) best = { opts, mesh, volumeError, surfaceCell };
        checks = { attempts: tries.length, surfaceCell: best.surfaceCell, unfit: !fit, tries: tries.slice() };
        r.mesh = { ...best.mesh, ...checks };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      if (j.cancelled) return null;
      if (fit) break;
      opts = { ...opts, size: Number(c.meta.size) * 0.7, near: c.meta.near * 0.7 };
    }
    return { opts: best.opts, checks };
  }

  async function runLevel(j, fidelity, dirs) {
    const dir = folder(j.id, fidelity), log = read(dir);
    const level = j.plan.levels[fidelity], p = j.progress = progress(j, fidelity, 'meshing');
    const drag = j.plan.physics === 'drag', typicalIterations = level.iterations ?? (drag ? 500 : partIterations[fidelity]);
    const r = { fidelity, status: 'running', mesh: null, numbers: null, view: false, history: p.history };
    j.runs.push(r);
    let meta, result;
    try {
      if (run === runCase) {
        // runCase assumes the Docker CLI can spawn. Report a missing command before handing it the case.
        await docker(['--version']);
        if (j.cancelled) return;
      }
      const checked = await selectMesh(j, r, `${dir}-mesh`, level);
      if (j.cancelled) return;
      const c = await generalPartCase(j.stlPath, { ...checked.opts, meshOnly: false }, level.tune);
      if (j.cancelled) return;
      if (stat(dir)) throw new Error('The case directory already exists.');
      meta = c.meta;
      dirs.push(dir); stageCase(dir, c);
      const settle = partSettle(meta), solverLog = path.join(dir, `log.${meta.solver}`);
      const endTime = num(/^endTime\s+(\d+);/m.exec(c.files['system/controlDict'])?.[1]) ?? Infinity;
      let first, secondsPerIteration, projected;
      const updateEta = () => {
        p.of = Math.max(p.iteration, Math.min(endTime, projected ?? typicalIterations));
        const seconds = secondsPerIteration === undefined ? p.etaSeconds : secondsPerIteration * (p.of - p.iteration);
        p.etaSeconds = Math.max(30, Math.ceil(seconds ?? 30));
      };
      const checkStage = () => {
        if (p.stage === 'meshing' && fs.existsSync(solverLog)) {
          p.stage = 'solving';
          const mesh = meshResults(log, meta);
          if (mesh.volumeErrorPct !== null) r.mesh = { ...mesh, ...checked.checks };
          updateEta();
        }
      };
      const checkHistory = () => {
        checkStage();
        if (p.stage === 'solving') {
          try {
            const rows = settle.read(dir);
            p.history = historyOf(drag, drag ? readDragHistory(dir, meta) : rows);
            projected = projectedIterations(rows, settle);
            updateEta();
          } catch { /* monitors may be changing */ }
        }
      };
      const onIteration = (i) => {
        checkStage();
        if (p.stage !== 'solving' || i <= p.iteration) return;
        p.iteration = i;
        const now = Date.now();
        first ??= { i, at: now };
        if (i > first.i && now > first.at) {
          secondsPerIteration = (now - first.at) / (i - first.i) / 1000;
        }
        updateEta();
      };
      const timer = setInterval(checkHistory, 2000);
      try { result = await runNamed(j, dir, { solver: meta.solver, settle, onIteration }); }
      finally {
        clearInterval(timer);
        checkHistory();
        r.history = p.history;
      }
      if (j.cancelled) return;
      if (!result.ok) throw new Error('OpenFOAM did not complete the case.');
      r.numbers = solveResults(dir, log, result, meta);
      p.iteration = r.numbers.iterations ?? p.iteration;
      p.stage = 'fields'; p.etaSeconds = null;
      await view(dir, meta, { onStage: () => { p.stage = 'fields'; } });
      if (j.cancelled) return;
      r.view = Boolean(viewDir(j.id, fidelity)); r.status = 'done';
    } catch (e) {
      if (j.cancelled) return;
      const latest = (meta && log(`log.${meta.solver}`)) || (dirs.includes(dir) && fs.existsSync(dir) ? lastLog(dir, log) : '');
      const details = [result?.out, result?.log && !latest.includes(result.log.trim()) && result.log, latest, e.stderr,
        result?.ok === false ? '' : e.message]
        .filter(Boolean).join('\n');
      r.error = failure(details, result, r.mesh, p.stage, drag);
      r.log = details.trimEnd().split('\n').slice(-40).join('\n');
      r.status = 'failed';
    } finally {
      if (j.cancelled && r.status === 'running') r.status = 'failed';
    }
  }

  async function execute(j) {
    await j.saved;
    if (j.status !== 'queued') return;
    j.status = 'running';
    const dirs = [];
    await save(j);
    for (const fidelity of levels[j.setup.fidelity]) {
      if (j.cancelled) break;
      await runLevel(j, fidelity, dirs);
      if (j.runs.at(-1).status !== 'done') break;
    }
    const [a, b] = j.runs;
    const status = j.cancelled ? 'cancelled' : a?.status === 'done' ? 'done' : 'failed';
    if (b?.status === 'done') j.sensitivity = { from: a.fidelity, to: b.fidelity,
      cdPct: pct(a.numbers.cd, b.numbers.cd), dpPct: pct(a.numbers.dp, b.numbers.dp), RPct: pct(a.numbers.R, b.numbers.R) };
    for (const dir of dirs) {
      try { slim(dir); } catch (e) { console.error('cleaning up the part case', e.message); }
    }
    try { prune(cases); } catch (e) { console.error('cleaning up old part cases', e.message); }
    const end = { status, error: status === 'failed' ? a?.error : null, finished: new Date().toISOString(), progress: null };
    j.ending = true;
    await save({ ...j, ...end });
    Object.assign(j, end);
    if (store) jobs.delete(j.id);
  }

  async function submit(setup, calculation = null) {
    const prepared = await prepare(setup, true);
    const j = { id: randomUUID().slice(0, 8), setup, ...prepared, calculation: typeof calculation === 'string' && calculation ? calculation : null,
      status: 'queued', submitted: new Date().toISOString(),
      finished: null, error: null, runs: [], sensitivity: null };
    j.progress = progress(j, levels[setup.fidelity][0], 'queued');
    jobs.set(j.id, j); last = j;
    j.saved = save(j);
    j.work = withCfdLock(() => execute(j)).catch((e) => { j.writeError = e; console.error('saving the part job', e); });
    await j.saved;
    return show(j);
  }

  async function get(id) {
    const j = jobs.get(id);
    if (j) {
      await j.saved;
      if (j.writeError) throw j.writeError;
      return show(j);
    }
    const r = await store?.job(id);
    if (r?.kind !== 'part') throw bad('No such part job.', 404);
    return show(stored(r));
  }

  // A job run before its set-up was saved becomes the new calculation's run, and stays so as it goes on. A run has
  // one calculation. A job writing its last state finishes first, so the record is of that state.
  async function attach(id, calculation) {
    if (!runs || typeof calculation !== 'string' || !calculation) throw bad('Choose a saved calculation.');
    const j = jobs.get(id);
    if (j?.calculation && j.calculation !== calculation) throw bad('That run belongs to another calculation.', 409);
    if (j?.ending) await j.work;
    else if (j) j.calculation = calculation;
    const job = await get(id);
    try { await record(calculation, job); } catch (e) {
      if (j && !j.ending) j.calculation = null;
      throw e;
    }
    return job;
  }

  async function latest() {
    if (last) return get(last.id);
    const rows = await Promise.all(['done', 'failed', 'cancelled'].map((status) => store?.latestJob('part', status)));
    const r = rows.filter(Boolean).sort((a, b) => b.submitted.localeCompare(a.submitted))[0];
    return r ? show(stored(r)) : null;
  }

  async function cancel(id) {
    const j = jobs.get(id);
    if (!j) return get(id);
    if (j.status === 'queued') {
      Object.assign(j, { status: 'cancelled', progress: null, finished: new Date().toISOString() });
      j.saved = j.saved.then(() => save(j));
      await j.saved;
      if (store) jobs.delete(id);
    } else if (j.status === 'running') {
      if (!j.ending && !j.cancelled) {
        j.cancelled = true;
        if (j.container) await stop(j, j.container);
      }
      await j.work;
      if (j.writeError) throw j.writeError;
    } else await j.saved;
    return show(j);
  }

  const router = express.Router();
  const json = express.json({ limit: '1mb' });
  const route = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  };
  router.post('/plan', json, route(async (req, res) => res.json((await prepare(req.body?.setup)).plan)));
  router.post('/part-jobs', json, route(async (req, res) => res.json(await submit(req.body?.setup, req.body?.calculation))));
  router.get('/part-jobs/latest', route(async (req, res) => res.json(await latest())));
  router.get('/part-jobs/:id', route(async (req, res) => res.json(await get(req.params.id))));
  router.post('/part-jobs/:id/calculation', json, route(async (req, res) => res.json(await attach(req.params.id, req.body?.calculation))));
  router.post('/part-jobs/:id/cancel', route(async (req, res) => res.json(await cancel(req.params.id))));
  router.get('/part-jobs/:id/view/:fidelity/:file', route(async (req, res) => {
    const { id, fidelity, file } = req.params;
    const missing = () => bad('No such part view file.', 404);
    if (!viewFiles.has(file) || !Object.hasOwn(levels, fidelity) || !casePattern.test(caseName(id, fidelity))) throw missing();
    const j = await get(id);
    const dir = j.runs.some((r) => r.fidelity === fidelity && r.view) && viewDir(id, fidelity);
    const target = dir && path.join(dir, file);
    if (!target || !stat(target)?.isFile()) throw missing();
    res.sendFile(target, { cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600',
      'Content-Type': file === 'view.json' ? 'application/json' : 'application/octet-stream' } });
  }));

  return { router, submit, get, latest, cancel, attach };
}
