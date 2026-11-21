// The part-job API against real case dictionaries and fake OpenFOAM output, with no Docker containers.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { createPartJobs } from '../server/cfd/partJobs.js';
import { withCfdLock } from '../server/cfd/lock.js';

const setup = { part: 'sample', flow: '+x', up: '+z', mount: 'float', U: 3, W: 10, fidelity: 'standard' };
const part = { id: 'sample', closed: true, bounds: { lo: [0, 0, 0], hi: [10, 10, 10] } };
const vertex = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
const stl = 'solid tetra\n' + [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].map((face) =>
  `facet normal 0 0 0\nouter loop\n${face.map((i) => `vertex ${vertex[i].join(' ')}`).join('\n')}\nendloop\nendfacet\n`).join('') + 'endsolid tetra\n';
const viewFiles = { 'view.json': '{"version":1}', 'surface.bin': 'SRF1', 'volume.bin': 'VOL1', 'streamlines.bin': 'STR1' };
const put = (dir, name, data) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const complete = { ok: true, ms: 120000, settled: 800 };
const end = (j) => j.finished !== null;

async function until(read, accept = Boolean) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    assert.ok(Date.now() < deadline, `Timed out waiting for the job (${value?.status ?? value}).`);
    await delay(10);
  }
}

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'part-jobs-')), stlPath = path.join(root, 'part.stl');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put(root, 'part.stl', stl);
  const rows = new Map();
  const store = {
    async putJob(j) { rows.set(j.id, structuredClone(j)); },
    async job(id) { return rows.get(id); },
    async latestJob(kind, status = 'done') {
      return [...rows.values()].filter((j) => j.kind === kind && j.status === status)
        .sort((a, b) => b.finished.localeCompare(a.finished)).at(0);
    },
  };
  const plan = { feature: { gap: 1, thickness: 2 }, place: { box: { lo: [-15, -10, -10], hi: [25, 10, 10] } }, warnings: [],
    levels: Object.fromEntries(['draft', 'standard', 'fine'].map((fidelity, i) => [fidelity, {
      opts: { ...setup, size: 3 - i, level: 2, near: 3 - i, layers: { n: 5 } }, tune: { endTime: 2000 },
      surfaceCell: (3 - i) / 4, cells: 1000 * (i + 1), minutes: 6 * (i + 1),
    }])) };
  const dragPlan = { ...plan, physics: 'drag', levels: Object.fromEntries(Object.entries(plan.levels).map(([fidelity, level]) =>
    [fidelity, { ...level, ...(fidelity === 'draft' ? { iterations: 650 } : {}),
      opts: { ...level.opts, solid: false, walls: 'slip', floor: 'slip' } }])) };
  const deps = {
    parts: { get: (id) => id === part.id ? part : null, stlPath: () => stlPath },
    plan: async (file, request) => {
      assert.equal(file, stlPath);
      assert.equal(request.part, part.id);
      return request.physics === 'drag' ? dragPlan : plan;
    },
    view: async (dir, meta, { onStage }) => {
      assert.equal(meta.Tin, 25);
      onStage('sampling');
      for (const [name, bytes] of Object.entries(viewFiles)) put(dir, `view/${name}`, bytes);
      return { version: 1 };
    },
    run: async (dir, options) => { output(dir, options); return complete; }, ...overrides,
  };
  return { root, runs: path.join(root, 'cfd', 'runs'), store, rows, plan, deps, jobs: createPartJobs(root, store, deps) };
}

function meshOutput(dir, { name, cpus, solver, settle, onIteration },
  { volume = -1.5, area = 2.1, coverage = 82, quality = 'Mesh OK.' } = {}) {
  assert.equal(name, path.basename(dir));
  assert.equal(cpus, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'input.stl'), 'utf8'), stl);
  const meshOnly = name.endsWith('-mesh'), draft = name.replace(/-mesh$/, '').endsWith('-draft');
  const solid = solver === 'chtMultiRegionSimpleFoam';
  const allrun = fs.readFileSync(path.join(dir, 'Allrun'), 'utf8');
  assert.equal(allrun.includes(`> log.${solver} 2>&1`), !meshOnly);
  assert.equal(Boolean(settle), !meshOnly);
  assert.equal(Boolean(onIteration), !meshOnly);
  put(dir, 'MESH_SECONDS', '7\n'); put(dir, 'SNAP_TOLERANCE', '2\n');
  put(dir, 'MESH_REPORT', `layers 5 4.2 500 410 0.002\nregions ${solid ? 2 : 1}\ngeometry 1 1 ${volume} 1 1 ${area} ${coverage}\n`);
  put(dir, 'log.checkMesh.fluid', `Mesh stats\n    cells: ${draft ? 1000 : 4000}\n${solid ? 'Mesh OK.' : quality}\n`);
  if (solid) put(dir, 'log.checkMesh.solid', `Mesh stats\n    cells: 120\n${quality}\n`);
  put(dir, `constant/${solid ? 'fluid/' : ''}polyMesh/points`, 'mesh'); put(dir, 'DONE', 'done');
  return meshOnly;
}

function output(dir, options, mesh) {
  if (meshOutput(dir, options, mesh)) return;
  const { name, solver, settle, onIteration } = options;
  const draft = name.endsWith('-draft'), dp = draft ? 4 : 5, Tmax = draft ? 20 : 18;
  put(dir, `log.${solver}`, 'Time = 700\nTime = 800\n');
  for (const [key, value] of Object.entries({ inletP: 100000 + dp, outletP: 100000, partMax: 298.15 + Tmax,
    partMean: 308.15, outletT: 300.15, outletFlow: 0.005 })) {
    const rows = Array.from({ length: 400 }, (_, i) => `${2 * (i + 1)}\t${value}\n`);
    put(dir, `postProcessing/${key}/0/values.dat`, '# iteration  value\n' + rows.join(''));
  }
  assert.deepEqual(settle.read(dir).at(-1), [800, Tmax, 10, 2, dp]);
  put(dir, '800/fluid/U', 'solution');
  onIteration(700);
}

function dragOutput(dir, { name, solver, onIteration }, iterations) {
  const draft = name.endsWith('-draft'), forces = [], inlet = [], outlet = [], flow = [];
  for (let i = 1; i <= iterations; i++) {
    const force = (i === 1 ? 1e6 : i === 2 ? -1e5 : i <= 210 ? 10 : i <= 410 ? 11 : i % 2 ? 11.2 : 11.4)
      * (draft ? 1 : 1.25);
    forces.push(`${i}\t${force} 20 30\t${force * 0.75} 8 9\t${force * 0.25} 12 21`);
    if (i % 10 === 0) {
      inlet.push(`${i}\t${i === 10 ? 3 : draft ? 6 : 7}`);
      outlet.push(`${i}\t2`);
      flow.push(`${i}\t0.025`);
    }
  }
  put(dir, `log.${solver}`, `Time = ${iterations}\n`);
  put(dir, 'postProcessing/partForces/0/force.dat', '# Time total pressure viscous\n' + forces.join('\n') + '\n');
  for (const [key, rows] of Object.entries({ inletP: inlet, outletP: outlet, outletFlow: flow })) {
    put(dir, `postProcessing/${key}/0/surfaceFieldValue.dat`, '# Time value\n' + rows.join('\n') + '\n');
  }
  onIteration(iterations);
}

test('runs and reloads drag with fluid mesh checks, startup history, force statistics and sensitivity', async (t) => {
  let forecast, finishDraft, finishStandard, draftHistory;
  const sampleForecast = new Promise((resolve) => { forecast = resolve; });
  const pauseDraft = new Promise((resolve) => { finishDraft = resolve; });
  const pauseStandard = new Promise((resolve) => { finishStandard = resolve; });
  const reports = [{ volume: 'unknown' }, { quality: 'Failed 1 mesh checks.' }, { coverage: 50, area: -8, volume: -6 }];
  const metas = [];
  let checks = 0;
  const { jobs, root, store, rows, deps } = fixture(t, {
    async run(dir, options) {
      const { name, solver, settle } = options;
      assert.equal(solver, 'simpleFoam');
      const draft = name.replace(/-mesh$/, '').endsWith('-draft');
      if (meshOutput(dir, options, draft ? reports[settle ? 2 : checks++] : undefined)) return complete;
      assert.match(fs.readFileSync(path.join(dir, 'system/controlDict'), 'utf8'), /^endTime 2000;/m);
      dragOutput(dir, options, 20);
      assert.equal(settle.read(dir).length, 20);
      assert.equal(settle.at(settle.read(dir)), null);
      if (draft) {
        await sampleForecast;
        dragOutput(dir, options, 610);
        assert.deepEqual(settle.read(dir).at(-1), [610, 11.4]);
        await pauseDraft;
      } else {
        await pauseStandard;
        dragOutput(dir, options, 610);
      }
      return { ...complete, settled: draft ? 609 : null };
    },
    async view(dir, meta, { onStage }) {
      assert.equal(meta.solid, false);
      assert.equal(meta.scale, 1);
      assert.equal(meta.U, 3);
      assert.ok(meta.area > 49.9 && meta.area < 50.1);
      metas.push(meta);
      onStage('sampling');
      for (const [name, bytes] of Object.entries(viewFiles)) put(dir, `view/${name}`, bytes);
    },
  });
  const request = { ...setup, physics: 'drag' };
  const j = await jobs.submit(request);
  try {
    assert.deepEqual(j.progress.history, { iteration: [], cd: [], dp: [] });
    const startup = await until(() => jobs.get(j.id), (v) => v.progress?.history.iteration.length === 20);
    const { history } = startup.progress;
    assert.equal(startup.progress.of, 650);
    assert.equal(history.iteration[0], 1);
    assert.ok(history.cd[0] > 1e8 && history.cd[1] < -1e7);
    assert.deepEqual(history.dp.slice(0, 9), Array(9).fill(null));
    assert.ok(history.dp[9] > 0);
    assert.equal(history.dp[10], history.dp[9]);
    assert.equal(history.dp[19], history.dp[9] * 4);
    assert.deepEqual(startup.runs[0].mesh, { fluidCells: 1000, solidCells: null, seconds: 7,
      layers: { requested: 5, achieved: 4.2, coveragePct: 50 }, volumeErrorPct: -6, areaErrorPct: -8,
      quality: { fluid: 'ok', solid: null }, snapTolerance: 2, attempts: 3, surfaceCell: 3 * 0.7 * 0.7 / 4, unfit: false,
      tries: [
        { surfaceCell: 0.75, cells: 1000, coveragePct: 82, volumeErrorPct: null, areaErrorPct: 2.1, fit: false },
        { surfaceCell: 3 * 0.7 / 4, cells: 1000, coveragePct: 82, volumeErrorPct: -1.5, areaErrorPct: 2.1, fit: false },
        { surfaceCell: 3 * 0.7 * 0.7 / 4, cells: 1000, coveragePct: 50, volumeErrorPct: -6, areaErrorPct: -8, fit: true },
      ] });
    forecast();
    const live = await until(() => jobs.get(j.id), (v) => v.progress?.of === 882);
    draftHistory = live.progress.history;
    assert.equal(draftHistory.iteration.length, 300);
    assert.equal(draftHistory.iteration.at(-1), 610);
    assert.equal(draftHistory.cd[0], history.cd[0]);
    finishDraft();
    const standard = await until(() => jobs.get(j.id), (v) => v.progress?.fidelity === 'standard' && v.progress.iteration === 20);
    assert.equal(standard.progress.of, 500);
  } finally { forecast(); finishDraft(); finishStandard(); }
  const done = await until(() => jobs.get(j.id), end);
  assert.equal(done.status, 'done');
  assert.equal(done.progress, null);
  assert.equal(checks, 3);
  assert.deepEqual(done.runs.map(({ fidelity, status, view }) => [fidelity, status, view]),
    [['draft', 'done', true], ['standard', 'done', true]]);
  assert.deepEqual(done.runs[0].history, draftHistory);
  assert.deepEqual(Object.keys(draftHistory), ['iteration', 'cd', 'dp']);
  const rounded = (value) => Number(value.toPrecision(12));
  for (const [i, { numbers, history }] of done.runs.entries()) {
    const { rho, U, area } = metas[i], ref = 0.5 * rho * U ** 2 * area * 1e-6;
    const factor = i === 0 ? 1 : 1.25, drag = 11.3 * factor;
    assert.deepEqual(Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, value === null ? value : rounded(value)])),
      { cd: rounded(drag / ref), drag, pressureDrag: rounded(drag * 0.75), viscousDrag: rounded(drag * 0.25),
        cdSD: rounded(0.1 * factor / ref), area: rounded(area), dp: rounded(rho * (4 + i)),
        massFlow: rounded(0.025 * rho), iterations: 610, averaged: 200, settled: i === 0 ? 609 : null, minutes: 2 });
    assert.equal(history.cd.at(-1), 11.4 * factor / ref);
    assert.equal(history.dp.at(-1), numbers.dp);
  }
  assert.deepEqual({ ...done.sensitivity, cdPct: rounded(done.sensitivity.cdPct), dpPct: rounded(done.sensitivity.dpPct) },
    { from: 'draft', to: 'standard', cdPct: 25, dpPct: 25, RPct: null });
  const saved = rows.get(j.id);
  assert.deepEqual(saved.request, { setup: request });
  assert.deepEqual(saved.result, { runs: done.runs, sensitivity: done.sensitivity, plan: done.plan, part: done.part });
  const reboot = createPartJobs(root, store, deps);
  assert.deepEqual(await reboot.get(j.id), done);
  assert.deepEqual(await reboot.latest(), done);
});

test('runs draft then standard and reports the live mesh, convergence and sensitivity', async (t) => {
  const calls = [];
  let tick, resume, resumeMesh, history;
  const pause = new Promise((resolve) => { resume = resolve; });
  const pauseMesh = new Promise((resolve) => { resumeMesh = resolve; });
  const { jobs, root, store, rows, deps } = fixture(t, { async run(dir, options) {
    calls.push(options.name.split('-').slice(2).join('-'));
    output(dir, options);
    if (calls.length === 1) await pauseMesh;
    if (calls.length === 2) { tick = options.onIteration; await pause; }
    return complete;
  } });
  const j = await jobs.submit(setup);
  try {
    await until(() => calls.length === 1);
    const meshing = await jobs.get(j.id);
    assert.equal(meshing.progress.stage, 'meshing');
    assert.equal(meshing.progress.etaSeconds, 360);
    assert.equal(meshing.progress.of, null);
    resumeMesh();
    const live = await until(() => jobs.get(j.id), (v) => v.progress?.iteration === 700);
    assert.equal(live.progress.stage, 'solving');
    assert.equal(live.progress.of, 1500);
    assert.deepEqual(live.runs[0].mesh, { fluidCells: 1000, solidCells: 120, seconds: 7,
      layers: { requested: 5, achieved: 4.2, coveragePct: 82 }, volumeErrorPct: -1.5, areaErrorPct: 2.1,
      quality: { fluid: 'ok', solid: 'ok' }, snapTolerance: 2, attempts: 1, surfaceCell: 0.75, unfit: false,
      tries: [{ surfaceCell: 0.75, cells: 1120, coveragePct: 82, volumeErrorPct: -1.5, areaErrorPct: 2.1, fit: true }] });
    const sampled = await until(() => jobs.get(j.id), (v) => v.progress?.history.iteration.length);
    history = sampled.progress.history;
    assert.equal(history.iteration.length, 300);
    assert.equal(history.iteration[0], 2);
    assert.equal(history.iteration.at(-1), 800);
    assert.deepEqual([history.dp.at(-1), history.Tmax.at(-1), history.Tmean.at(-1), history.Tout.at(-1)], [4, 20, 10, 2]);
    tick(799);
    assert.equal((await jobs.get(j.id)).progress.etaSeconds, 30);
  } finally { resumeMesh(); resume(); }
  const done = await until(() => jobs.get(j.id), end);
  assert.equal(done.status, 'done');
  assert.equal(done.progress, null);
  assert.deepEqual(calls, ['draft-mesh', 'draft', 'standard-mesh', 'standard']);
  assert.deepEqual(done.runs.map(({ view }) => view), [true, true]);
  assert.deepEqual(done.runs[0].history, history);
  assert.equal(done.runs[1].history.dp.at(-1), 5);
  const { numbers } = done.runs[0];
  assert.deepEqual({ ...numbers, heatBalancePct: Math.round(numbers.heatBalancePct) }, { dp: 4, Tmax: 20, Tmean: 10,
    Tout: 2, R: 2, heatBalancePct: 1, massFlow: 0.005, iterations: 800, settled: 800, minutes: 2 });
  assert.deepEqual({ ...done.sensitivity, RPct: Math.round(done.sensitivity.RPct) },
    { from: 'draft', to: 'standard', cdPct: null, dpPct: 25, RPct: -10 });
  assert.equal(rows.get(j.id).kind, 'part');
  assert.deepEqual(rows.get(j.id).request, { setup });
  assert.deepEqual(rows.get(j.id).result.runs.map((r) => r.history), done.runs.map((r) => r.history));
  delete rows.get(j.id).result.sensitivity.cdPct;
  assert.deepEqual(await createPartJobs(root, store, deps).get(j.id), done);
});

test('retries a bad mesh and solves with the first settings that pass', async (t) => {
  const reports = [{ coverage: 49 }, { coverage: 50, volume: -5, area: -8 }];
  await checkRetries(t, reports, 1, false);
});

test('uses the smallest absolute volume error when all three meshes are unfit', async (t) => {
  const reports = [{ volume: -11.9, coverage: 0 }, { volume: 2, area: -8.1 }, { volume: -6 }];
  await checkRetries(t, reports, 1, true);
});

test('retries a failed run or mesh check even when the geometry meets the thresholds', async (t) => {
  const reports = [{ ok: false }, { quality: 'Failed 1 mesh checks.' }, {}];
  await checkRetries(t, reports, 2, false);
});

async function checkRetries(t, reports, selected, unfit) {
  const checks = [];
  const { jobs, rows, runs, plan } = fixture(t, { async run(dir, options) {
    const block = fs.readFileSync(path.join(dir, 'system', 'blockMeshDict'), 'utf8');
    const snappy = fs.readFileSync(path.join(dir, 'system', 'snappyHexMeshDict'), 'utf8');
    if (options.name.endsWith('-mesh')) {
      const report = reports[checks.length];
      assert.ok(report);
      checks.push({ block, snappy });
      output(dir, options, report);
      if (report.ok === false) return { ok: false };
    } else {
      assert.equal(fs.existsSync(dir + '-mesh'), false);
      assert.deepEqual({ block, snappy }, checks[selected]);
      output(dir, options, reports[selected]);
    }
    return complete;
  } });
  const j = await jobs.submit({ ...setup, fidelity: 'draft' });
  const done = await until(() => jobs.get(j.id), end);
  assert.equal(done.status, 'done');
  assert.equal(checks.length, reports.length);
  let size = plan.levels.draft.opts.size, near = plan.levels.draft.opts.near;
  for (const { block, snappy } of checks) {
    assert.ok(block.includes(`(${Math.round(40 / size)} ${Math.round(20 / size)} ${Math.round(20 / size)}) simpleGrading`));
    assert.ok(Math.abs(Number(/mode distance; levels \(\(([\d.e+-]+) 2\)/.exec(snappy)?.[1]) - near / 1000) < 1e-12);
    assert.match(snappy, /part \{ level \(2 2\)/);
    assert.match(snappy, /nSurfaceLayers 5;/);
    size *= 0.7; near *= 0.7;
  }
  const { mesh } = done.runs[0];
  assert.equal(mesh.attempts, reports.length);
  assert.equal(mesh.unfit, unfit);
  assert.ok(Math.abs(mesh.surfaceCell - 0.75 * 0.7 ** selected) < 1e-12);
  assert.deepEqual(mesh.tries.map(({ surfaceCell, ...metrics }, i) => {
    assert.ok(Math.abs(surfaceCell - 0.75 * 0.7 ** i) < 1e-12);
    return metrics;
  }), reports.map(({ coverage = 82, volume = -1.5, area = 2.1 }, i) => ({ cells: 1120,
    coveragePct: coverage, volumeErrorPct: volume, areaErrorPct: area, fit: i === selected && !unfit })));
  assert.deepEqual(rows.get(j.id).result.runs[0].mesh.tries, mesh.tries);
  assert.deepEqual(fs.readdirSync(runs), [`partjob-${j.id}-draft`]);
}

test('forecasts the solver total from the decay of Tmax over settle windows', async (t) => {
  let resume;
  const pause = new Promise((resolve) => { resume = resolve; });
  const { jobs } = fixture(t, { async run(dir, options) {
    output(dir, options);
    if (options.settle) {
      const rows = Array.from({ length: 400 }, (_, i) => {
        const iteration = 2 * (i + 1), rise = iteration > 600 ? 10.22 : iteration > 400 ? 10.2 : 10;
        return `${iteration}\t${298.15 + rise}\n`;
      });
      put(dir, 'postProcessing/partMax/0/values.dat', rows.join(''));
      options.onIteration(800);
      await pause;
    }
    return complete;
  } });
  const j = await jobs.submit({ ...setup, fidelity: 'draft' });
  try {
    const live = await until(() => jobs.get(j.id), (v) => v.progress?.history.iteration.length);
    assert.equal(live.progress.stage, 'solving');
    assert.equal(live.progress.of, 919);
    assert.ok(live.progress.etaSeconds >= 30);
  } finally { resume(); }
  assert.equal((await until(() => jobs.get(j.id), end)).status, 'done');
});

test('a failed fine run keeps the standard result and the last 40 lines of diagnostics', async (t) => {
  const { jobs } = fixture(t, { async run(dir, options) {
    output(dir, options);
    if (!options.settle || options.name.endsWith('-standard')) return complete;
    put(dir, `log.${options.solver}`, 'iteration details\n'.repeat(45) + 'Floating point exception\n');
    return { ok: false };
  } });
  const j = await jobs.submit({ ...setup, fidelity: 'fine' });
  const done = await until(() => jobs.get(j.id), end);
  assert.equal(done.status, 'done');
  assert.equal(done.error, null);
  assert.equal(done.sensitivity, null);
  assert.deepEqual(done.runs.map((r) => [r.fidelity, r.status]), [['standard', 'done'], ['fine', 'failed']]);
  assert.equal(done.runs[0].view, true);
  assert.equal(done.runs[1].view, false);
  assert.equal(done.runs[1].history.iteration.at(-1), 800);
  assert.equal(done.runs[1].error, 'The solver diverged, so try a finer mesh or check the air speed and heat.');
  assert.match(done.runs[1].log, /Floating point exception$/);
  assert.equal(done.runs[1].log.split('\n').length, 40);
});

test('reports the lower air speed advice for a diverged drag solve', async (t) => {
  const records = [];
  const { jobs } = fixture(t, { runs: { put: async (calculation, r) => records.push([calculation, r]) }, async run(dir, options) {
    if (meshOutput(dir, options)) return complete;
    put(dir, `log.${options.solver}`, 'Time = 1\nFloating point exception\n');
    return { ok: false };
  } });
  const j = await jobs.submit({ ...setup, physics: 'drag', fidelity: 'draft' }, 'saved');
  const failed = await until(() => jobs.get(j.id), end);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'The solver diverged, so try a finer mesh or a lower air speed.');
  assert.deepEqual(records.map(([id, r]) => [id, r.status, r.error]), [['saved', 'queued', null], ['saved', 'failed', failed.error]]);
});

test('maps Docker, meshing, temperature and memory failures to plain messages', async (t) => {
  const failures = [
    ['Cannot connect to the Docker daemon', /Start Docker Desktop/],
    ['Expected one connected fluid and one connected solid (found 3).', /closed fluid region/],
    ['WARNING: ZERO WALL LAYERS ADDED ON THE PART.', /added no wall layers/],
    ['Negative initial temperature T0: -100', /solver diverged/],
    ['OpenFOAM exited with code 137', /ran out of memory/],
  ];
  let reason;
  const { jobs } = fixture(t, { run: async () => ({ ok: false, out: reason }) });
  for (const [log, message] of failures) {
    reason = log;
    const j = await jobs.submit({ ...setup, fidelity: 'draft' });
    const failed = await until(() => jobs.get(j.id), end);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, message);
    assert.equal(failed.runs[0].error, failed.error);
    assert.ok(failed.runs[0].log.includes(log));
  }
});

test('cancels a queued job immediately while the other CFD queue holds the lock', async (t) => {
  let release;
  const check = withCfdLock(() => new Promise((resolve) => { release = resolve; }));
  const statuses = [];
  const { jobs, rows } = fixture(t, { run: () => assert.fail('a cancelled queued job cannot start'),
    runs: { put: async (id, r) => { assert.equal(id, 'saved'); statuses.push(r.status); } } });
  try {
    const j = await jobs.submit(setup, 'saved');
    assert.equal(j.status, 'queued');
    const cancelled = await jobs.cancel(j.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(rows.get(j.id).status, 'cancelled');
    assert.deepEqual(cancelled.runs, []);
    assert.deepEqual(statuses, ['queued', 'cancelled']);
  } finally { release(); await check; }
});

test('records compact calculation runs at submit and finish, and skips standalone jobs', async (t) => {
  const records = [];
  const { jobs } = fixture(t, { runs: { put: async (calculation, r) => records.push([calculation, structuredClone(r)]) } });
  const job = await jobs.submit(setup, 'saved');
  const queued = { id: job.id, kind: 'part', status: 'queued', request: setup, result: null,
    error: null, files: null, bytes: 0, submitted: job.submitted, finished: null };
  assert.deepEqual(records, [['saved', queued]]);
  const done = await until(() => jobs.get(job.id), end);
  assert.equal(done.status, 'done');
  assert.deepEqual(done.runs.map((r) => r.fidelity), ['draft', 'standard']);
  assert.ok(done.sensitivity);
  assert.deepEqual(records, [['saved', queued], ['saved', { ...queued, status: 'done', finished: done.finished,
    result: { runs: done.runs.map(({ fidelity, numbers }) => ({ fidelity, numbers })), sensitivity: done.sensitivity } }]]);

  const standalone = await jobs.submit({ ...setup, fidelity: 'draft' });
  assert.equal((await until(() => jobs.get(standalone.id), end)).status, 'done');
  assert.equal(records.length, 2);
});

test('a finished job is attached to a calculation saved after it ran', async (t) => {
  const records = [];
  const { jobs } = fixture(t, { runs: { put: async (calculation, r) => records.push([calculation, structuredClone(r)]) } });
  const job = await jobs.submit({ ...setup, fidelity: 'draft' });
  const done = await until(() => jobs.get(job.id), end);
  assert.equal(records.length, 0);
  assert.deepEqual(await jobs.attach(job.id, 'saved'), done);
  assert.deepEqual(records, [['saved', { id: job.id, kind: 'part', status: 'done', request: { ...setup, fidelity: 'draft' },
    result: { runs: done.runs.map(({ fidelity, numbers }) => ({ fidelity, numbers })), sensitivity: null },
    error: null, files: null, bytes: 0, submitted: job.submitted, finished: done.finished }]]);
  await assert.rejects(jobs.attach(job.id, ''), /saved calculation/);
  // a run is one calculation's: a job still going under one calculation is not moved to another
  const live = await jobs.submit({ ...setup, fidelity: 'draft' }, 'first');
  await assert.rejects(jobs.attach(live.id, 'second'), /another calculation/);
  assert.equal((await until(() => jobs.get(live.id), end)).status, 'done');
  assert.deepEqual(records.slice(1).map(([calculation, r]) => [calculation, r.status]), [['first', 'queued'], ['first', 'done']]);
  await assert.rejects(jobs.attach('missing', 'saved'), /No such part job/);
});

test('a failure to record the calculation run is logged and the job finishes', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const { jobs } = fixture(t, { runs: { put: async () => { throw new Error('Write failed'); } } });
  const job = await jobs.submit({ ...setup, fidelity: 'draft' }, 'saved');
  assert.equal((await until(() => jobs.get(job.id), end)).status, 'done');
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), Array(2).fill(['recording the part CFD run', 'Write failed']));
});

test('kills the mesh check when cancelling a running job and releases the lock', async (t) => {
  let finish, container, calls = 0;
  const { jobs, runs } = fixture(t, { async run(dir, { name }) {
    calls++;
    container = name;
    return new Promise((resolve) => { finish = resolve; });
  } });
  const kill = t.mock.method(childProcess, 'execFile', (command, args, opts, callback) => {
    assert.equal(command, 'docker');
    assert.deepEqual(args, ['kill', container]);
    setImmediate(() => { finish({ ok: false }); callback(null, container, ''); });
  });
  const j = await jobs.submit(setup);
  await until(() => finish);
  const otherQueue = withCfdLock(() => 'released');
  const cancelled = await jobs.cancel(j.id);
  assert.equal(container, `partjob-${j.id}-draft-mesh`);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.progress, null);
  assert.deepEqual(cancelled.runs[0].mesh.tries, [{ surfaceCell: 0.75, cells: null, coveragePct: null,
    volumeErrorPct: null, areaErrorPct: null, fit: false }]);
  assert.equal(kill.mock.callCount(), 1);
  assert.equal(await otherQueue, 'released');
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(runs), []);
});

test('restores a completed job and clears view availability after its directory disappears', async (t) => {
  const { jobs, root, runs, store, deps } = fixture(t);
  const j = await jobs.submit({ ...setup, fidelity: 'draft' });
  const done = await until(() => jobs.get(j.id), end);
  const reboot = createPartJobs(root, store, deps);
  assert.deepEqual(await reboot.get(j.id), done);
  assert.deepEqual(await reboot.latest(), done);
  fs.rmSync(path.join(runs, `partjob-${j.id}-draft`, 'view'), { recursive: true });
  assert.equal((await reboot.get(j.id)).runs[0].view, false);
  assert.equal((await reboot.latest()).runs[0].view, false);
  fs.rmSync(path.join(runs, `partjob-${j.id}-draft`), { recursive: true });
  assert.deepEqual((await reboot.get(j.id)).runs[0].history, done.runs[0].history);
});

test('accepts setup JSON and serves only the named files from a job view', async (t) => {
  const records = [];
  const { jobs, runs, plan } = fixture(t, { runs: { put: async (calculation, r) => records.push([calculation, r.id]) } });
  const server = express().use('/api/cfd', jobs.router).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/cfd`;
  const post = (route, body) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(await (await fetch(url + '/part-jobs/latest')).json(), null);
  assert.deepEqual(await (await post('/plan', { setup })).json(), plan);
  assert.equal((await post('/plan', { setup: { ...setup, fidelity: '__proto__' } })).status, 400);
  const j = await (await post('/part-jobs', { setup: { ...setup, fidelity: 'draft' }, calculation: 'saved' })).json();
  await until(() => jobs.get(j.id), end);
  assert.deepEqual(records, [['saved', j.id], ['saved', j.id]]);
  const base = `/part-jobs/${j.id}/view/draft/`;
  for (const [file, bytes] of Object.entries(viewFiles)) {
    const res = await fetch(url + base + file);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, max-age=3600');
    assert.equal(res.headers.get('content-type'), file === 'view.json' ? 'application/json' : 'application/octet-stream');
    assert.equal(await res.text(), bytes);
  }
  for (const route of [base + 'MESH_REPORT', base + '%2e%2e%2fMESH_REPORT', base + 'system%2fcontrolDict',
    base.replace('/draft/', '/fine/') + 'view.json', '/part-jobs/00000000/view/draft/view.json']) {
    assert.equal((await fetch(url + route)).status, 404);
  }
  const file = path.join(runs, `partjob-${j.id}-draft`, 'view', 'surface.bin');
  fs.unlinkSync(file); fs.symlinkSync('../MESH_REPORT', file);
  assert.equal((await fetch(url + base + 'surface.bin')).status, 404);
});

test('slims each fidelity and keeps the five newest jobs as groups', async (t) => {
  const { jobs, runs } = fixture(t);
  put(runs, 'job-validation/constant/mesh', 'unrelated');
  const finished = [];
  for (let i = 0; i < 6; i++) {
    const j = await jobs.submit(setup);
    finished.push(await until(() => jobs.get(j.id), end));
  }
  const expected = ['MESH_REPORT', 'MESH_SECONDS', 'SNAP_TOLERANCE', 'log.checkMesh.fluid', 'log.checkMesh.solid',
    'log.chtMultiRegionSimpleFoam', 'postProcessing', 'system', 'view'].sort();
  assert.deepEqual(fs.readdirSync(runs).sort(), ['job-validation', ...finished.slice(1).flatMap((j) =>
    j.runs.map((r) => `partjob-${j.id}-${r.fidelity}`))].sort());
  for (const j of finished.slice(1)) for (const r of j.runs) {
    assert.deepEqual(fs.readdirSync(path.join(runs, `partjob-${j.id}-${r.fidelity}`)).sort(), expected);
  }
  assert.deepEqual((await jobs.get(finished[0].id)).runs.map((r) => r.view), [false, false]);
});
