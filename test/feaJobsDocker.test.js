// The FEA parts and queue with the real importer and solver, on a small bracket with a rounded inside corner.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createFeaJobs } from '../server/fea/jobs.js';
import { createFeaParts, feaDir } from '../server/fea/parts.js';
import { filterFaces } from '../server/fea/faces.js';
import { runContainer } from '../server/fea/solve.js';
import { MATERIALS } from '../src/lib/fea/materials.js';
import { readSurface } from '../src/lib/fea/surface.js';
import { bracketStep, dockerSkip, IMAGE } from './fixtures/feaBracket.js';

const skip = dockerSkip();
const temp = (t) => {
  const root = fs.mkdtempSync('fea-test-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.resolve(root);
};
const containers = (root) => execFileSync('docker', ['ps', '-aq', '--filter', `label=analysis-hub.fea=${feaDir(root)}`], { encoding: 'utf8' }).trim();

test('a bracket solves on two meshes with a factor from its fillet, and a cancelled solve leaves no container', { skip, timeout: 300_000 }, async (t) => {
  const root = temp(t), parts = createFeaParts(root), jobs = createFeaJobs(root, null, { parts, image: IMAGE });
  const part = await parts.add('bracket.step', await bracketStep(t));
  assert.deepEqual([part.solids, part.problems], [1, []]);
  const ids = (filter) => filterFaces(part.faces, filter).map((f) => f.id);
  const fillet = ids({ type: 'cylinder', axis: 'y' }), F = 200;
  const setup = { part: part.id, material: MATERIALS.al6061, mesh: { size: 4, check: true },
    supports: [{ name: 'Wall', faces: ids({ normal: [-1, 0, 0] }) }],
    cases: [{ name: 'Down', loads: [{ name: 'Hole', faces: ids({ type: 'cylinder', axis: 'z' }), type: 'force', vector: [0, 0, -F] }] }] };
  const first = await jobs.submit(setup), second = await jobs.submit(setup), third = await jobs.submit(setup);
  assert.equal((await jobs.cancel(second.id)).status, 'cancelled');
  const done = await jobs.wait(first.id, 200);
  assert.equal(done.status, 'done', done.error);
  const { result } = done, [step] = result.cases;
  t.diagnostic(`${done.seconds.toFixed(1)} s, ${result.mesh.elements} elements, peak ${step.peak.stress.toFixed(1)} MPa from ${step.peak.coarseStress?.toFixed(1)}, movement ${step.movement.toFixed(4)} mm, factor ${step.factor?.toFixed(2)}`);
  assert.ok(step.peak.settled && fillet.includes(step.peak.faceId), JSON.stringify(step.peak));
  // the arm bends about the fillet's end: 6 F L / (b t²), raised a little by the fillet
  const bending = 6 * F * (45 - 11) / (30 * 5 ** 2);
  assert.ok(step.peak.stress > bending && step.peak.stress < 1.6 * bending, `${step.peak.stress} against ${bending}`);
  assert.equal(step.factor, 276 / step.peaks[step.governing].stress);
  assert.ok(Math.abs(result.mass - part.volume * 2.7 / 1000) < 1e-9);
  const file = path.join(feaDir(root), 'jobs', first.id, 'case-0.bin'), surface = readSurface(new Uint8Array(fs.readFileSync(file)).buffer);
  assert.deepEqual(new Set(surface.faceIds), new Set(part.faces.map((f) => f.id)), 'the solved surface has the part\'s own face numbers');
  assert.ok((await jobs.picture(first.id)).length > 10_000);

  for (const end = Date.now() + 60_000; !containers(root) && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
  assert.ok(containers(root), 'the third job never started');
  assert.equal((await jobs.cancel(third.id)).status, 'cancelled');
  assert.equal(containers(root), '');
});

test('a missing image and a stopped Docker each say so', { skip, timeout: 120_000 }, async (t) => {
  const root = temp(t), parts = createFeaParts(root), part = await parts.add('bracket.step', await bracketStep(t));
  t.mock.method(console, 'error', () => {});
  const setup = { part: part.id, material: MATERIALS.a36, mesh: { size: 8, check: false }, supports: [{ faces: [1] }],
    cases: [{ loads: [{ faces: [2], type: 'pressure', value: 1 }] }] };
  const failure = async (image) => {
    const jobs = createFeaJobs(root, null, { parts, image }), { id } = await jobs.submit(setup), j = await jobs.wait(id, 60);
    return j.error;
  };
  assert.match(await failure('analysis/no-such-image'), /The FEA solver is missing\. Build it with/);
  const host = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = 'unix:///nonexistent/docker.sock';
  try {
    assert.match(await failure(IMAGE), /Docker is not running/);
    await assert.rejects(parts.add('other.step', await fs.promises.readFile(parts.source(part.id))), /Docker is not running/);
  } finally {
    if (host === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = host;
  }
});

test('a server that starts removes the solver its killed predecessor left', { skip, timeout: 60_000 }, async (t) => {
  const root = temp(t), other = temp(t), stop = new AbortController();
  const left = [root, other].map((dir) => runContainer(dir, ['sleep', '300'], { image: IMAGE, label: feaDir(dir), signal: stop.signal }).catch(() => {}));
  t.after(() => stop.abort());
  for (const end = Date.now() + 30_000; !(containers(root) && containers(other)) && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
  createFeaJobs(root, null, { parts: createFeaParts(root), image: IMAGE });
  await left[0];
  assert.equal(containers(root), '');
  assert.ok(containers(other), 'another server\'s solve is left alone');
  stop.abort();
  await left[1];
  assert.equal(spawnSync('docker', ['image', 'inspect', IMAGE]).status, 0);
});
