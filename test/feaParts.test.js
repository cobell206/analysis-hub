// The FEA part store and its routes, with the importer stood in for: intake, limits, the plain errors and what is kept.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createFeaParts, isStep } from '../server/fea/parts.js';
import { checkSetup, meshLimits, solverRequest } from '../server/fea/setup.js';
import { meshScript } from '../server/fea/mesh.js';
import { packSurface, readSurface } from '../src/lib/fea/surface.js';
import { MATERIALS } from '../src/lib/fea/materials.js';
import { describeCube, setupFor, STEP } from './fixtures/feaCube.js';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fea-parts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, folder: path.join(root, 'cfd', 'runs', 'fea', 'parts'), parts: createFeaParts(root, { describe: describeCube, ...options }) };
}

async function serve(t, router) {
  const server = express().use('/api/fea/parts', router).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return (at, options) => fetch(`http://127.0.0.1:${server.address().port}/api/fea/parts${at}`, options);
}

test('an uploaded STEP is described, listed and drawn, and its CAD tags stay on the server', async (t) => {
  const { parts } = fixture(t), request = await serve(t, parts.router);
  const res = await request(`?name=${encodeURIComponent('C:\\cad\\cube.STP')}`, { method: 'POST', body: STEP });
  assert.equal(res.status, 200);
  const part = await res.json();
  assert.deepEqual([part.name, part.solids, part.faces.length, part.bytes], ['cube.STP', 1, 6, STEP.length]);
  assert.deepEqual([part.size, part.bounds], [[10, 10, 10], [[0, 0, 0], [10, 10, 10]]]);
  assert.ok(Math.abs(part.volume - 1000) < 1e-6 && Math.abs(part.area - 600) < 1e-6);
  assert.ok(part.mesh.min < part.mesh.suggested && part.mesh.suggested <= part.mesh.max);
  assert.ok(!('hash' in part) && part.faces.every((f) => !('tags' in f)));
  assert.deepEqual(parts.get(part.id).faces.map((f) => f.tags[0]), [101, 102, 103, 104, 105, 106]);
  assert.deepEqual(await (await request(`/${part.id}`)).json(), part);
  const [listed] = await (await request('/')).json();
  assert.deepEqual([listed.id, listed.faceCount, 'faces' in listed], [part.id, 6, false]);
  const surface = readSurface(await (await request(`/${part.id}/surface`)).arrayBuffer());
  assert.deepEqual([...new Set(surface.faceIds)], [1, 2, 3, 4, 5, 6]);
  assert.equal(surface.stress, undefined);
  const picture = await request(`/${part.id}/picture?view=top&faces=6`);
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.equal((await request(`/${part.id}/picture?view=inside`)).status, 400);
  for (const id of ['00000000', '..%2F..%2Fetc', 'part.json']) assert.equal((await request(`/${id}`)).status, 404);
});

test('the same file sent again is the part already kept', async (t) => {
  let imports = 0;
  const { parts } = fixture(t, { describe: () => { imports++; return describeCube(); } });
  const first = await parts.add('cube.step', STEP), second = await parts.add('cube.step', STEP);
  assert.equal(second.id, first.id);
  assert.equal(imports, 1);
  assert.notEqual((await parts.add('other.step', STEP)).id, first.id);
});

test('anything but a STEP solid is refused in a sentence, and nothing is left behind', async (t) => {
  const { parts, folder } = fixture(t), request = await serve(t, parts.router);
  const post = async (name, body) => { const r = await request(`?name=${name}`, { method: 'POST', body }); return [r.status, (await r.json()).error]; };
  assert.deepEqual(await post('cube.stl', STEP), [400, 'Choose a STEP file (.step or .stp).']);
  assert.deepEqual(await post('cube.step', 'solid cube'), [400, 'That is not a STEP file.']);
  assert.deepEqual(await post('cube.step', ''), [400, 'The file is empty.']);
  assert.ok(isStep(Buffer.from('\ufeff\r\nISO-10303-21;')) && !isStep(Buffer.from('x ISO-10303-21;')));
  const failures = [
    ['Start Docker to import STEP', 503, /Start Docker Desktop/],
    ['STEP import needs the Gmsh image', 503, /sh cfd\/openfoam\/gmsh\/build\.sh/],
    ['STEP import took more than 5 minutes', 400, /more than 5 minutes/],
    ['STEP import ran out of time or memory', 400, /Simplify the part/],
    ['Could not mesh STEP. Export a solid STEP file', 400, /Export a solid/],
  ];
  for (const [message, status, sentence] of failures) {
    const failing = createFeaParts(path.dirname(path.dirname(path.dirname(folder))), { describe: async () => { throw new Error(message); } });
    await assert.rejects(failing.add('cube.step', STEP), (e) => e.status === status && sentence.test(e.message) && e.expose);
  }
  const { parts: empty } = fixture(t, { describe: async () => ({ ...await describeCube(), solids: 0 }) });
  await assert.rejects(empty.add('cube.step', STEP), /holds no solid/);
  assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder) : [], []);
});

test('the newest 30 parts are kept, and older ones that saved work names', async (t) => {
  let saved = [];
  const { parts } = fixture(t, { keep: async () => saved });
  const ids = [];
  for (let i = 0; i < 32; i++) {
    ids.push((await parts.add(`cube-${i}.step`, STEP)).id);
    if (!i) saved = [ids[0]];
    await new Promise((resolve) => setTimeout(resolve, 2)); // (the order is by time, in ms)
  }
  const kept = parts.list().map((p) => p.id);
  assert.equal(kept.length, 31);
  assert.ok(kept.includes(ids[0]) && !kept.includes(ids[1]) && kept.includes(ids[2]));
});

test('a setup is refused for each thing it lacks, and filled in where it may be', async (t) => {
  const { parts } = fixture(t), part = await parts.add('cube.step', STEP), base = setupFor(part.id);
  const refused = (change, sentence) => assert.throws(() => checkSetup({ ...base, ...change }, part), (e) => sentence.test(e.message) && e.status === 400);
  const load = (change) => ({ cases: [{ name: 'A', loads: [{ ...base.cases[0].loads[0], ...change }] }] });
  refused({ material: { E: 200, nu: 0.3 }, mesh: null }, /mesh size in mm \([\d.]+ is suggested/);
  refused({ material: { E: 200000, nu: 0.5 } }, /Poisson/);
  refused({ material: { E: 200000, nu: 0.3, yield: 0 } }, /yield strength/);
  refused({ mesh: { size: 0.001 } }, /more memory than a solve may use\. Use [\d.]+ mm or more/);
  refused({ mesh: { size: 50 } }, /larger than the part/);
  refused({ supports: [] }, /at least one support/);
  refused({ supports: [{ name: 'Base', faces: [9] }] }, /Base: the part has no face 9\. Its faces are 1 to 6/);
  refused({ supports: [{ faces: [] }] }, /Support 1: choose at least one face/);
  refused(load({ faces: [6, 5] }), /Top: face 5 is held by Base/);
  refused(load({ vector: [0, 0, 0] }), /the force is zero/);
  refused(load({ vector: [0, 0, null] }), /x, y and z parts/);
  refused(load({ type: 'pressure' }), /a value in MPa/);
  refused(load({ type: 'moment' }), /a force or a pressure/);
  assert.throws(() => checkSetup(base, { ...part, solids: 2 }), /holds 2 solids/);
  const two = checkSetup({ ...base, extra: 1, mesh: { size: 2 }, cases: [base.cases[0], { ...base.cases[0], name: 'pull' }, { loads: base.cases[0].loads }] }, part);
  assert.deepEqual(two.cases.map((c) => c.name), ['Pull', 'pull (2)', 'Case 3']);
  assert.ok(two.mesh.check && !('extra' in two));
  assert.deepEqual(checkSetup(two, part), two);
});

test('the finer mesh is finer everywhere, around curves too', async (t) => {
  const { parts } = fixture(t), part = await parts.add('cube.step', STEP), setup = checkSetup(setupFor(part.id), part);
  const first = solverRequest(setup, part), second = solverRequest(setup, part, 1.5);
  assert.deepEqual([first.supports[0].tags, first.cases[0].loads[0].tags], [[105], [106]]);
  for (const key of ['size', 'minSize']) assert.ok(Math.abs(first.mesh[key] / second.mesh[key] - 1.5) < 1e-12);
  assert.match(meshScript(first.mesh), /MeshSizeFromCurvature = 14;/);
  assert.match(meshScript(second.mesh), /MeshSizeFromCurvature = 21;/);
  // a long thin plate: fine enough for its thickness, within what a solve may use
  const plate = meshLimits({ volume: 200 * 100 * 2, area: 2 * 200 * 100 + 1200, size: [200, 100, 2] });
  assert.ok(plate.min <= plate.suggested && plate.suggested < 4, JSON.stringify(plate));
});

test('a surface reads back as it was packed, and a cut or altered one is refused', async () => {
  const { surface } = await describeCube(), packed = packSurface(surface), back = readSurface(packed.buffer);
  for (const key of ['positions', 'triangles', 'faceIds']) assert.deepEqual(back[key], surface[key]);
  const solved = readSurface(packSurface(surface, true).buffer);
  assert.equal(solved.displacement.length, surface.positions.length);
  assert.throws(() => readSurface(packed.buffer.slice(0, -4)), /Invalid/);
  assert.throws(() => readSurface(new ArrayBuffer(4)), /Invalid/);
});

test('every material has the solver\'s units', () => {
  for (const m of Object.values(MATERIALS)) {
    assert.ok(m.name && m.E > 40000 && m.E < 220000 && m.nu > 0.2 && m.nu < 0.4 && m.yield > 100 && m.density > 1 && m.density < 9, JSON.stringify(m));
  }
});

test('two imports of the same file at once read it once, a failed one is not kept, and a retry works', async (t) => {
  let reads = 0, fail = true, release;
  const describe = async (...args) => {
    reads++;
    await new Promise((resolve) => { release = resolve; });
    if (fail) throw Error('boom');
    return describeCube(...args);
  };
  const { parts } = fixture(t, { describe });
  const both = Promise.allSettled([parts.add('cube.step', STEP), parts.add('cube.step', STEP)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const [a, b] = await both;
  assert.deepEqual([reads, a.status, b.status], [1, 'rejected', 'rejected']);
  fail = false;
  const retry = Promise.all([parts.add('cube.step', STEP), parts.add('cube.step', STEP)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const [one, two] = await retry;
  assert.deepEqual([reads, one.id === two.id], [2, true]);
});
