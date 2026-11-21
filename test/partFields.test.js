// Checks heat and drag resampling and the little-endian view files using synthetic OpenFOAM cases.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { readBoundaryMesh } from '../server/cfd/foamMesh.js';
import { buildDragStreamlines, buildSurface, floatToHalf, patchMean, splatVolume, volumeGrid, writePartView } from '../server/cfd/partFields.js';

test('float32 to half rounds to even at ties and handles subnormals and overflow', () => {
  const pairs = [
    [0, 0x0000], [-0, 0x8000], [1, 0x3c00], [-2, 0xc000], [1 / 3, 0x3555],
    [1 + 2 ** -11, 0x3c00], [1 + 3 * 2 ** -11, 0x3c02], [1 - 2 ** -12, 0x3c00],
    [2 ** -14, 0x0400], [2 ** -14 - 2 ** -24, 0x03ff], [2 ** -14 - 2 ** -25, 0x0400],
    [2 ** -24, 0x0001], [3 * 2 ** -25, 0x0002], [2 ** -25, 0x0000], [-(2 ** -25), 0x8000],
    [2 ** -25 + 2 ** -48, 0x0001], [65504, 0x7bff], [65519, 0x7bff], [65520, 0x7c00],
    [Infinity, 0x7c00], [-Infinity, 0xfc00],
  ];
  for (const [value, expected] of pairs) assert.equal(floatToHalf(value), expected, String(value));
  assert.equal(floatToHalf(NaN) & 0x7fff, 0x7e00);
});

test('the voxel grid fits the cap without refining below the surface cell size', () => {
  const box = { lo: [0, 0, 0], hi: [140, 148, 44] };
  const grid = volumeGrid(box, 0.5), { dims, origin, spacing } = grid;
  assert.ok(dims.reduce((a, b) => a * b) <= 2500000);
  assert.ok(box.hi.map((l) => Math.ceil(l / (spacing - 1e-8))).reduce((a, b) => a * b) > 2500000);
  for (let a = 0; a < 3; a++) {
    assert.ok(origin[a] > box.lo[a]);
    assert.ok(origin[a] + (dims[a] - 1) * spacing < box.hi[a]);
    assert.equal(origin[a] + (dims[a] - 1) * spacing / 2, box.hi[a] / 2);
  }
  assert.equal(volumeGrid(box, 2).spacing, 2);
});

const mm = (a) => Float64Array.from(a, (v) => v / 1000);
const kelvin = (a) => Float64Array.from(a, (v) => v + 273.15);
const cubicMm = (a) => Float64Array.from(a, (v) => v * 1e-9);
const close = (got, want) => assert.ok(Math.abs(got - want) < 1e-5, `${got} ≈ ${want}`);

test('cell cubes splat at two scales, blend by volume and carry the solid mask into holes', () => {
  const g = { dims: [8, 1, 1], origin: [0.5, 0.5, 0.5], spacing: 1 }, outlet = 100000;
  const fluid = { C: mm([1.5, 0.5, 0.5, 2.5, 0.5, 0.5, 6.5, 0.5, 0.5]), V: cubicMm([8, 1, 1]),
    T: kelvin([25, 34, 30]), U: Float64Array.of(1, 2, 3, 10, 11, 12, 4, 5, 6), p: Float64Array.of(100002, 100011, 99999) };
  const part = { C: mm([3.5, 0.5, 0.5, 0.5, 0.5, 0.5]), V: cubicMm([1, 1]), T: kelvin([60, 70]) };
  const { U, T, p, solid } = splatVolume(g, fluid, part, outlet);
  assert.deepEqual([...solid], [255, 0, 0, 255, 255, 0, 0, 0]);
  for (const [i, t, pressure, velocity] of [
    [0, 70, 0, [0, 0, 0]], [1, 25, 2, [1, 2, 3]], [2, 26, 3, [2, 3, 4]], [3, 60, 0, [0, 0, 0]],
    [4, 60, 0, [0, 0, 0]], [5, 30, -1, [4, 5, 6]], [6, 30, -1, [4, 5, 6]], [7, 30, -1, [4, 5, 6]],
  ]) {
    close(T[i], t); close(p[i], pressure);
    velocity.forEach((v, a) => close(U[3 * i + a], v));
  }
});

test('nearest filling compares squared distances across diagonals', () => {
  const g = { dims: [4, 3, 1], origin: [0, 0, 0], spacing: 1 };
  const fluid = { C: mm([3, 0, 0, 2, 2, 0]), V: cubicMm([1, 1]), T: kelvin([25, 50]),
    U: new Float64Array(6), p: new Float64Array(2) };
  const part = { C: mm([]), V: cubicMm([]), T: kelvin([]) };
  const { T } = splatVolume(g, fluid, part, 0);
  close(T[0], 50);
  close(T[1], 25);
});

const header = (cls, format = 'binary') =>
  `FoamFile { format ${format}; arch "LSB;label=32;scalar=64"; class ${cls}; }\n// list\n`;

function binary(values, width, n = values.length) {
  const bytes = Buffer.alloc(values.length * width);
  for (let i = 0; i < values.length; i++) {
    if (width === 8) bytes.writeDoubleLE(values[i], 8 * i);
    else bytes.writeInt32LE(values[i], 4 * i);
  }
  return Buffer.concat([Buffer.from(`\n${n}\n(`), bytes, Buffer.from(')\n')]);
}

function writeFile(dir, file, data) {
  const name = path.join(dir, file);
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, data);
}

function writeMesh(dir, points, patches, faces = [], owners = new Int32Array(faces.length)) {
  const offsets = [0], labels = [];
  for (const face of faces) { labels.push(...face); offsets.push(labels.length); }
  const n = points.length / 3;
  writeFile(dir, 'points', Buffer.concat([Buffer.from(header('vectorField')), binary(mm(points), 8, n)]));
  writeFile(dir, 'boundary', header('polyBoundaryMesh') + `${patches.length}\n(\n`
    + patches.map(([name, start, count]) => `${name} { startFace ${start}; nFaces ${count}; }\n`).join('') + ')\n');
  if (faces.length) {
    writeFile(dir, 'faces', Buffer.concat([Buffer.from(header('faceCompactList')), binary(offsets, 4), binary(labels, 4)]));
    writeFile(dir, 'owner', Buffer.concat([Buffer.from(header('labelList')), binary(owners, 4)]));
  }
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'part-fields-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const solid = path.join(dir, 'constant/solid/polyMesh');
  writeMesh(solid, [2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0, 3, 0, 1],
    [['floor', 0, 1], ['solid_to_fluid', 1, 1]], [[0, 1, 2, 3], [1, 4, 2]]);
  return { dir, solid };
}

test('boundary patches share welded vertices, face temperatures and fan triangles', (t) => {
  const { solid } = fixture(t), mesh = readBoundaryMesh(solid);
  const field = { internal: kelvin([70]), patches: { floor: { value: 323.15 }, solid_to_fluid: { type: 'zeroGradient' } } };
  const { positions, indices, T } = buildSurface(mesh, field);
  assert.deepEqual([...positions], [2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0, 3, 0, 1]);
  assert.deepEqual([...indices], [0, 1, 2, 0, 2, 3, 1, 4, 2]);
  assert.deepEqual([...T], [50, 60, 60, 50, 70]);
  const pressure = { patches: { outlet: { value: Float64Array.of(6, 12) } } };
  close(patchMean(pressure, mesh, { name: 'outlet', start: 0, count: 2 }), 8);
});

function half(bits) {
  const exp = (bits >> 10) & 31, fraction = bits & 1023;
  return (bits & 0x8000 ? -1 : 1) * (exp ? (1 + fraction / 1024) * 2 ** (exp - 15) : fraction * 2 ** -24);
}

test('a finished synthetic case writes the four view files in contract order and units', async (t) => {
  const { dir } = fixture(t);
  const spawn = t.mock.method(childProcess, 'spawn', (command, args) => {
    const docker = command === 'docker' ? args : args.slice(1);
    assert.ok(docker.includes('--cpus=1'));
    assert.match(docker.at(-1), /-region fluid.*writeCellCentres writeCellVolumes.*-region solid/);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => child.emit('close', 0));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
  writeMesh(path.join(dir, 'constant/fluid/polyMesh'), [0, 0, 0, 5, 3, 3], [['outlet', 0, 1]]);
  writeFile(dir, 'constant/g', 'value (0 0 0);\n');
  writeFile(dir, '99/fluid/T', 'internalField uniform 1000;\n');
  const fields = {
    'fluid/C': 'uniform (0.0025 0.0015 0.0015)', 'fluid/V': 'uniform 1.25e-7', 'fluid/U': 'uniform (3 -0.5 0.25)',
    'fluid/T': 'uniform 299.15', 'fluid/p_rgh': 'uniform 100002; boundaryField { outlet { value uniform 100000; } }',
    'solid/C': 'uniform (0.0025 0.0005 0.0005)', 'solid/V': 'uniform 1e-9',
    'solid/T': 'uniform 333.15; boundaryField { floor { value uniform 323.15; } solid_to_fluid { value uniform 343.15; } }',
  };
  for (const [name, entry] of Object.entries(fields)) writeFile(dir, `1e2/${name}`, `internalField ${entry}${entry.endsWith('}') ? '' : ';'}\n`);
  const stages = [], meta = { Tin: 25, U: 3, heatIn: 5, mount: 'float', size: 1, level: 0 };
  const view = await writePartView(dir, meta, { onStage: (name) => stages.push(name) });
  assert.equal(spawn.mock.callCount(), 1);
  assert.deepEqual(stages, ['sampling', 'volume', 'surface', 'streamlines']);
  const read = (name) => fs.readFileSync(path.join(dir, 'view', name));
  assert.deepEqual(JSON.parse(read('view.json')), view);
  assert.equal(view.physics, 'heat');
  assert.deepEqual(view.box, { lo: [0, 0, 0], hi: [5, 3, 3] });
  assert.deepEqual([view.version, view.Tin, view.U, view.W, view.mount], [1, 25, 3, 5, 'float']);
  assert.deepEqual(view.surface.hottest, { at: [3, 0, 1], T: 70 });
  assert.deepEqual(view.volume.origin, [0.5, 0.5, 0.5]);
  assert.equal(view.volume.spacing, 1);

  const surface = read('surface.bin'), volume = read('volume.bin'), streams = read('streamlines.bin');
  const readN = (buf, offset, n, method) => Array.from({ length: n }, (_, i) => buf[method](offset + 4 * i));
  assert.equal(surface.toString('ascii', 0, 4), 'SRF1');
  assert.deepEqual(readN(surface, 4, 2, 'readUInt32LE'), [5, 3]);
  assert.deepEqual(readN(surface, 12, 15, 'readFloatLE'), [2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0, 3, 0, 1]);
  assert.deepEqual(readN(surface, 72, 9, 'readUInt32LE'), [0, 1, 2, 0, 2, 3, 1, 4, 2]);
  assert.deepEqual(readN(surface, 108, 5, 'readFloatLE'), [50, 60, 60, 50, 70]);
  assert.equal(surface.length, 128);

  const n = 45;
  assert.equal(volume.toString('ascii', 0, 4), 'VOL1');
  assert.deepEqual(readN(volume, 4, 3, 'readUInt32LE'), [5, 3, 3]);
  for (let i = 0; i < n; i++) {
    const tuple = Array.from({ length: 4 }, (_, k) => half(volume.readUInt16LE(16 + 8 * i + 2 * k)));
    assert.deepEqual(tuple, i === 2 ? [0, 0, 0, 35] : [3, -0.5, 0.25, 1]);
    assert.equal(half(volume.readUInt16LE(16 + 8 * n + 2 * i)), i === 2 ? 0 : 2);
    assert.equal(volume[16 + 10 * n + i], i === 2 ? 255 : 0);
  }
  assert.equal(volume.length, 512);
  assert.equal(volume[511], 0);

  assert.equal(streams.toString('ascii', 0, 4), 'STR1');
  const [nl, np] = readN(streams, 4, 2, 'readUInt32LE'), offsets = readN(streams, 12, nl + 1, 'readUInt32LE');
  assert.ok(nl > 0 && np > nl);
  assert.equal(nl, view.streamlines.lines); assert.equal(np, view.streamlines.points);
  assert.equal(offsets[0], 0); assert.equal(offsets[nl], np);
  const start = 16 + 4 * nl, times = start + 12 * np, speeds = times + 4 * np, temperatures = speeds + 4 * np;
  assert.equal(streams.length, temperatures + 4 * np);
  let maxTime = 0, maxSpeed = 0;
  for (let i = 0; i < nl; i++) {
    assert.ok(offsets[i + 1] - offsets[i] >= 2);
    assert.equal(streams.readFloatLE(times + 4 * offsets[i]), 0);
    for (let j = offsets[i] + 1; j < offsets[i + 1]; j++) {
      assert.ok(streams.readFloatLE(times + 4 * j) > streams.readFloatLE(times + 4 * (j - 1)));
    }
  }
  for (let i = 0; i < np; i++) {
    const point = readN(streams, start + 12 * i, 3, 'readFloatLE');
    assert.ok(point.every((v, a) => v >= 0 && v <= view.box.hi[a]));
    const speed = streams.readFloatLE(speeds + 4 * i), temp = streams.readFloatLE(temperatures + 4 * i);
    assert.ok(speed > 0 && speed <= Math.hypot(3, -0.5, 0.25) + 1e-5);
    assert.ok(temp >= 26 && temp <= 60);
    maxTime = Math.max(maxTime, streams.readFloatLE(times + 4 * i));
    maxSpeed = Math.max(maxSpeed, speed);
  }
  close(maxSpeed, Math.hypot(3, -0.5, 0.25));
  assert.equal(view.streamlines.time.max, maxTime);
  assert.equal(view.streamlines.speed.max, maxSpeed);
});

function dragMesh(dir) {
  const axes = [[-8, -1, 1, 8], [-4, -1, 1, 4], [-4, -1, 1, 4]];
  const points = axes[2].flatMap((z) => axes[1].flatMap((y) => axes[0].flatMap((x) => [x, y, z])));
  const id = (x, y, z) => x + 3 * (y + 3 * z);
  const cells = new Map();
  for (let x = 2; x >= 0; x--) for (let z = 0; z < 3; z++) for (let y = 0; y < 3; y++) {
    if (id(x, y, z) !== 13) cells.set(id(x, y, z), [x, y, z, cells.size]);
  }
  const internal = [], boundary = { inlet: [], outlet: [], side: [], part: [] };
  for (const [x, y, z, owner] of cells.values()) {
    for (let a = 0; a < 3; a++) for (const step of [-1, 1]) {
      const adjacent = [x, y, z];
      adjacent[a] += step;
      const outside = adjacent[a] < 0 || adjacent[a] > 2;
      const other = outside ? undefined : cells.get(id(...adjacent))?.[3];
      if (other < owner) continue;
      const face = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
        const point = [x, y, z];
        if (step > 0) point[a]++;
        point[(a + 1) % 3] += u; point[(a + 2) % 3] += v;
        return point[0] + 4 * (point[1] + 4 * point[2]);
      });
      if (step < 0) face.reverse();
      if (other !== undefined) internal.push({ face, owner, other });
      else {
        const patch = outside ? a === 0 ? step < 0 ? 'inlet' : 'outlet' : 'side' : 'part';
        boundary[patch].push({ face, owner, pressure: a ? 8 : 8 + 2 * step });
      }
    }
  }
  const all = [...internal], patches = Object.entries(boundary).map(([name, faces]) => {
    const start = all.length;
    all.push(...faces);
    return [name, start, faces.length];
  });
  writeMesh(dir, points, patches, all.map((f) => f.face), all.map((f) => f.owner));
  writeFile(dir, 'neighbour', Buffer.concat([Buffer.from(header('labelList')), binary(internal.map((f) => f.other), 4)]));
  return { cells: [...cells.values()], part: boundary.part };
}

test('drag uses the mesh cells within focus and exports outlet-relative pressure and outward Cp triangles', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'part-drag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { cells, part } = dragMesh(path.join(dir, 'constant/polyMesh'));
  writeFile(dir, '2/p', 'internalField uniform 99;\n');
  writeFile(dir, '3/U', `internalField nonuniform List<vector> ${cells.length} (${cells.map(([x]) => `(${2 + x} 0 0)`).join(' ')});\n`);
  writeFile(dir, '3/p', `internalField nonuniform List<scalar> ${cells.length} (${cells.map(([x]) => 9 + x).join(' ')});\n`
    + `boundaryField { outlet { value uniform 8; } part { value nonuniform List<scalar> 6 (${part.map((f) => f.pressure).join(' ')}); } }\n`);
  const box = { lo: [-8, -4, -4], hi: [8, 4, 4] }, Tin = 24.5;
  const view = await writePartView(dir, { solid: false, box, Tin, U: 2, rho: 1.25, dimensions: [2, 2, 2],
    mount: 'float', size: 0.75, level: 0 });
  const read = (name) => fs.readFileSync(path.join(dir, 'view', name));
  assert.deepEqual(JSON.parse(read('view.json')), view);
  assert.deepEqual([view.physics, view.rho, view.q, view.box], ['drag', 1.25, 2.5, box]);
  assert.deepEqual(view.focus, { lo: [-2.2, -2.5, -2.5], hi: [5, 2.5, 2.5] });
  assert.equal('W' in view, false);
  const { vertices, triangles, field, cp, stagnation } = view.surface;
  assert.deepEqual([vertices, triangles, field, cp], [8, 12, 'cp', { min: -1, max: 1 }]);
  assert.equal(stagnation.cp, 1);
  assert.equal(stagnation.at[0], -1);
  assert.equal('T' in view.volume, false);

  const surface = read('surface.bin'), volume = read('volume.bin');
  assert.equal(surface.toString('ascii', 0, 4), 'SRF1');
  assert.equal(volume.toString('ascii', 0, 4), 'VOL1');
  const indices = 12 + 12 * vertices, scalars = indices + 12 * triangles;
  let pDotNx = 0;
  for (let f = 0; f < triangles; f++) {
    const ids = [0, 1, 2].map((a) => surface.readUInt32LE(indices + 12 * f + 4 * a));
    const [[, y, z], [, by, bz], [, cy, cz]] = ids.map((i) => [0, 1, 2].map((a) => surface.readFloatLE(12 + 12 * i + 4 * a)));
    const nx = ((by - y) * (cz - z) - (bz - z) * (cy - y)) / 2;
    const mean = ids.reduce((sum, i) => sum + surface.readFloatLE(scalars + 4 * i), 0) / 3;
    pDotNx += nx * mean * view.q;
  }
  close(pDotNx, -20);

  const { dims, origin, spacing } = view.volume, [nx, ny, nz] = dims, n = nx * ny * nz;
  assert.deepEqual(view.volume.dims, [10, 7, 7]);
  assert.equal(spacing, 0.75);
  const U = new Float32Array(3 * n), solid = volume.subarray(16 + 10 * n, 16 + 11 * n);
  for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let h = 0; h < nx; h++, i++) {
    const [x, y, z] = [h, j, k].map((v, a) => origin[a] + v * spacing);
    const body = Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(z) < 1;
    const cell = x < -1 ? 0 : x < 1 ? 1 : 2;
    assert.equal(solid[i], body ? 255 : 0);
    assert.equal(half(volume.readUInt16LE(16 + 8 * n + 2 * i)), body ? 0 : 1.25 * (1 + cell));
    for (let a = 0; a < 3; a++) U[3 * i + a] = half(volume.readUInt16LE(16 + 8 * i + 2 * a));
    assert.equal(U[3 * i], body ? 0 : 2 + cell);
    assert.equal(volume.readUInt16LE(22 + 8 * i), 0);
  }
  assert.ok(view.streamlines.lines > 0);
  const rebuilt = buildDragStreamlines({ dims, origin, spacing, U, solid }, view);
  assert.deepEqual(rebuilt.stats, view.streamlines);
  assert.deepEqual(rebuilt.data, read('streamlines.bin'));
});
