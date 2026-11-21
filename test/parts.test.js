// Check the CFD part intake and its on-disk formats with small STL fixtures and a temporary API root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createParts, SAMPLE_DESIGN } from '../server/cfd/parts.js';
import { prt1, readStl, stlMesh } from '../server/cfd/stlMesh.js';
import { sinkVolume } from '../src/lib/thermal/geometry.js';

function cube(x = 0) {
  const p = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap((i) => [p[i][0] + x, p[i][1], p[i][2]]));
}

function ascii(vertices) {
  let stl = 'solid example cube\r\n';
  for (let i = 0; i < vertices.length; i += 9) {
    stl += 'facet normal 0 0 0\r\n outer loop\r\n';
    for (let j = i; j < i + 9; j += 3) stl += `  vertex ${vertices.slice(j, j + 3).join(' ')}\r\n`;
    stl += ' endloop\r\nendfacet\r\n';
  }
  return Buffer.from(stl + 'endsolid example cube\r\n');
}

function binary(vertices) {
  const count = vertices.length / 9, stl = Buffer.alloc(84 + 50 * count);
  stl.write('solid binary STL with a misleading header'); stl.writeUInt32LE(count, 80);
  for (let t = 0; t < count; t++) {
    for (let j = 0; j < 9; j++) stl.writeFloatLE(vertices[t * 9 + j], 84 + t * 50 + 12 + j * 4);
  }
  return stl;
}

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cfd-parts-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

for (const [encoding, encode] of [['ASCII', ascii], ['binary', binary]]) {
  test(`reads a closed ${encoding} cube`, async (t) => {
    const file = path.join(await temp(t), 'cube.stl'), vertices = cube(4);
    await fs.writeFile(file, encode(vertices));
    const mesh = await readStl(file);
    assert.deepEqual(mesh.vertices, Float32Array.from(vertices));
    assert.deepEqual(mesh.bounds, { lo: [4, 0, 0], hi: [5, 1, 1] });
    assert.equal(mesh.triangles, 12);
    assert.equal(mesh.shells, 1);
    assert.equal(mesh.area, 6);
    assert.equal(mesh.volume, 1);
    assert.equal(mesh.closed, true);
    assert.deepEqual(mesh.problems, []);
  });
}

test('reports the free edges of an open cube and shells of separate cubes', () => {
  const open = stlMesh(Float32Array.from(cube().slice(9)));
  assert.equal(open.closed, false);
  assert.deepEqual(open.problems, ['Open surface: 3 free edges']);
  const separate = stlMesh(Float32Array.from([...cube(), ...cube(3)]));
  assert.equal(separate.closed, true);
  assert.equal(separate.shells, 2);
  assert.equal(separate.volume, 2);
  assert.deepEqual(separate.problems, ['2 separate bodies']);
});

test('welds near vertices and checks the edge incidence and winding', () => {
  const vertices = cube();
  vertices[6] -= 8e-7;
  assert.equal(stlMesh(Float32Array.from(vertices)).closed, true);
  vertices.splice(3, 6, ...vertices.slice(6, 9), ...vertices.slice(3, 6));
  const winding = stlMesh(Float32Array.from(vertices));
  assert.equal(winding.closed, false);
  assert.deepEqual(winding.problems, ['Inconsistent face orientation: 3 edges']);
  const nonManifold = stlMesh(Float32Array.from([...cube(), ...cube().slice(0, 9)]));
  assert.equal(nonManifold.closed, false);
  assert.deepEqual(nonManifold.problems, ['Non-manifold surface: 3 edges']);
  const plane = stlMesh(Float32Array.from(cube().slice(0, 18)));
  assert.equal(plane.volume, 0);
  assert.ok(plane.problems.includes('Zero volume'));
});

test('scales vertices, area and volume to millimetres', async (t) => {
  const file = path.join(await temp(t), 'cube.stl');
  await fs.writeFile(file, binary(cube()));
  const mesh = await readStl(file, 1000);
  assert.deepEqual(mesh.bounds, { lo: [0, 0, 0], hi: [1000, 1000, 1000] });
  assert.equal(mesh.area, 6e6);
  assert.equal(mesh.volume, 1e9);
});

test('writes the PRT1 header and contiguous little-endian triangle positions', () => {
  const vertices = new Float32Array([42, -9.5, 0, 1.25, 2, 3, 4, 5, 6, 7]).subarray(1);
  const buf = prt1(vertices);
  assert.equal(buf.length, 8 + 9 * 4);
  assert.equal(buf.toString('ascii', 0, 4), 'PRT1');
  assert.equal(buf.readUInt32LE(4), 1);
  assert.deepEqual(Array.from(vertices, (_, i) => buf.readFloatLE(8 + 4 * i)), [...vertices]);
});

async function api(t, options) {
  const root = await temp(t), parts = createParts(root, options), app = express();
  app.use('/api/cfd/parts', parts.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const request = (route, options) => fetch(`http://127.0.0.1:${server.address().port}/api/cfd/parts${route}`, options);
  const post = (route, body) => request(route, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
  return { parts, request, post, dir: path.join(root, 'cfd', 'runs', 'parts') };
}

test('imports, reads and downloads an STL from the Parts API', async (t) => {
  const { parts, request, post, dir } = await api(t), source = ascii(cube());
  const response = await post(`?${new URLSearchParams({ name: '../../outside\\Cube.STL', unit: 'in' })}`, source);
  assert.equal(response.status, 200);
  const part = await response.json(), width = Math.fround(25.4);
  assert.match(part.id, /^[0-9a-f]{8}$/);
  assert.equal(part.name, 'Cube.STL');
  assert.equal(part.format, 'stl');
  assert.equal(part.triangles, 12);
  assert.equal(part.solids, 1);
  assert.equal(part.closed, true);
  assert.deepEqual(part.bounds, { lo: [0, 0, 0], hi: [width, width, width] });
  assert.ok(Math.abs(part.volume - 25.4 ** 3) < 0.002);
  assert.deepEqual(parts.get(part.id), part);
  assert.deepEqual(await (await request(`/${part.id}`)).json(), part);
  assert.deepEqual(await fs.readFile(path.join(dir, part.id, 'source.stl')), source);
  assert.deepEqual((await fs.readdir(path.join(dir, part.id))).sort(), ['mesh.bin', 'part.json', 'part.stl', 'source.stl']);
  const mesh = await readStl(parts.stlPath(part.id));
  const download = await request(`/${part.id}/mesh`);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), prt1(mesh.vertices));

  for (const [query, bytes, error] of [
    ['?name=part.obj', source, 'Choose an STL or STEP file'],
    ['?name=part.stl', Buffer.alloc(0), 'The file is empty'],
    ['?name=part.stl&unit=cm', source, 'Use mm, in or m for STL units'],
    ['?name=part.stl', Buffer.from('junk'), 'Export a valid ASCII or binary STL'],
  ]) {
    const rejected = await post(query, bytes);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { error });
  }
  const missing = await request('/..%2Foutside/mesh');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'No such part' });
  assert.deepEqual(await fs.readdir(dir), [part.id]);
});

test('an upload that saved work names outlives the newest-30 rule', async (t) => {
  const { parts, post, dir } = await api(t, { keep: async () => ['00000000'] });
  for (let i = 0; i < 31; i++) {
    const id = i.toString(16).padStart(8, '0'), folder = path.join(dir, id);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'part.json'), JSON.stringify({ id, created: new Date(Date.UTC(2020, 0, 1, 0, 0, i)) }));
  }
  assert.equal((await post('?name=cube.stl', binary(cube()))).status, 200);
  assert.equal(parts.get('00000000').id, '00000000');
  assert.equal(parts.get('00000001'), null);
  assert.equal((await fs.readdir(dir)).length, 31);
});

test('keeps the closed sample and the newest 30 uploads', async (t) => {
  const { parts, post, dir } = await api(t);
  const samples = await Promise.all([post('/sample'), post('/sample')]);
  for (const response of samples) assert.equal(response.status, 200);
  const [sample, other] = await Promise.all(samples.map((r) => r.json()));
  const { base, fin } = SAMPLE_DESIGN;
  assert.deepEqual(sample, other);
  assert.equal(sample.id, 'sample');
  assert.equal(sample.closed, true);
  assert.equal(sample.solids, 1);
  assert.deepEqual(sample.problems, []);
  assert.deepEqual(sample.bounds, { lo: [0, 0, 0], hi: [base.L, base.W, base.t + fin.H] });
  assert.ok(Math.abs(sample.volume / (sinkVolume(SAMPLE_DESIGN) * 1e9) - 1) < 1e-6);
  assert.equal((await readStl(parts.stlPath('sample'))).closed, true);

  for (let i = 0; i < 30; i++) {
    const id = i.toString(16).padStart(8, '0'), folder = path.join(dir, id), metadata = path.join(folder, 'part.json');
    const created = new Date(Date.UTC(2020, 0, 1, 0, 0, i));
    await fs.mkdir(folder); await fs.writeFile(metadata, JSON.stringify({ id, created }));
  }
  const imported = await post('?name=cube.stl', binary(cube()));
  assert.equal(imported.status, 200);
  assert.equal((await fs.readdir(dir)).length, 31);
  assert.equal(parts.get('00000000'), null);
  assert.deepEqual(parts.get('sample'), sample);
  assert.equal(parts.get((await imported.json()).id).closed, true);
});
