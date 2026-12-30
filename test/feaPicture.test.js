// Check the surface renderer through its PNG bytes and write optional examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, crc32 } from 'node:zlib';
import { drawSurface } from '../server/fea/picture.js';

function decode(bytes) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset), end = offset + 8 + length;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    assert.equal(bytes.readUInt32BE(end), crc32(bytes.subarray(offset + 4, end)), type);
    chunks.push({ type, data: bytes.subarray(offset + 8, end) });
    offset = end + 4;
  }
  assert.deepEqual(chunks.map(({ type }) => type), ['IHDR', 'IDAT', 'IEND']);
  const header = chunks[0].data, width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  assert.deepEqual([...header.subarray(8)], [8, 2, 0, 0, 0]);
  assert.equal(chunks[2].data.length, 0);
  const rows = inflateSync(chunks[1].data), stride = width * 3 + 1;
  assert.equal(rows.length, height * stride);
  for (let y = 0; y < height; y++) assert.equal(rows[y * stride], 0);
  return { width, height, pixel: (x, y) => rows.readUIntBE(y * stride + 1 + x * 3, 3) };
}

function surface(positions, triangles, faceIds, stress, displacement = new Float32Array(positions.length)) {
  return { positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles),
    faceIds: Uint32Array.from(faceIds), stress: Float32Array.from(stress), displacement };
}

const cube = surface([
  -1,-1,-1, 1,-1,-1, 1,-1,1, -1,-1,1, -1,1,-1, 1,1,-1, 1,1,1, -1,1,1,
], [
  0,1,2, 0,2,3, 4,7,6, 4,6,5, 0,3,7, 0,7,4, 1,5,6, 1,6,2, 3,2,6, 3,6,7, 0,4,5, 0,5,1,
], [1,1,2,2,3,3,4,4,5,5,6,6], [0,0,0,0,100,100,100,100]);
const ramp = surface([0,0,0, 2,0,0, 2,0,1, 0,0,1], [0,1,2, 0,2,3], [1,1], [0,100,100,0]);
const front = { width: 500, height: 300, view: 'front' };

test('PNG chunks, CRCs, deterministic bytes and cube depth in either triangle order', () => {
  const bytes = drawSurface(cube, front);
  assert.deepEqual(drawSurface(cube, front), bytes);
  const image = decode(bytes);
  assert.equal(image.width, 500);
  assert.equal(image.height, 300);
  assert.equal(image.pixel(0, 0), 0x140d1f);
  assert.equal(image.pixel(250, 137), 0x440154);
  assert.equal(decode(drawSurface(cube, { ...front, view: 'back' })).pixel(250, 137), 0xfde725);
  const reversed = { ...cube, triangles: cube.triangles.slice(), faceIds: cube.faceIds.slice() };
  for (let i = 0; i < cube.faceIds.length; i++) {
    const j = cube.faceIds.length - 1 - i;
    reversed.faceIds[i] = cube.faceIds[j];
    reversed.triangles.set(cube.triangles.subarray(3 * j, 3 * j + 3), 3 * i);
  }
  assert.deepEqual(drawSurface(reversed, front), bytes);
});

test('interpolate the value across both triangles before looking up the middle colour', () => {
  const { pixel } = decode(drawSurface(ramp, front));
  for (const y of [100, 137, 170]) assert.equal(pixel(250, y), 0x21918c);
  assert.equal(pixel(25, 137), 0x31123f);
  assert.equal(pixel(24, 137), 0x140d1f);
  assert.equal(pixel(250, 0), 0x140d1f);
  const flat = decode(drawSurface(ramp, { ...front, range: [0, 0] }));
  assert.equal(flat.pixel(120, 137), 0x21918c);
  assert.equal(flat.pixel(380, 137), 0x21918c);
});

test('yield is a strict threshold on the interpolated stress', () => {
  const { pixel } = decode(drawSurface(ramp, { ...front, yield: 60 }));
  assert.equal(pixel(250, 137), 0x21918c);
  assert.equal(pixel(320, 137), 0xff408c);
  assert.equal(pixel(440, 137), 0xff408c);
  assert.equal(decode(drawSurface(cube, { ...front, view: 'back', yield: 100 })).pixel(250, 137), 0xfde725);
});

test('displacement uses vector length, and deformation moves the surface', () => {
  const displacement = Float32Array.from([0,0,0, 3,4,0, 3,4,0, 0,0,0]);
  const options = { ...front, field: 'displacement', range: [0, 5], yield: 1 };
  const image = decode(drawSurface({ ...ramp, displacement }, options));
  assert.equal(image.pixel(250, 137), 0x21918c);
  const bent = decode(drawSurface({ ...ramp, displacement }, { ...options, deform: 1 }));
  assert.equal(bent.pixel(250, 70), 0x140d1f);
  assert.notEqual(image.pixel(250, 70), bent.pixel(250, 70));
});

test('face colours, highlights and visible labels follow the frontmost surface', () => {
  const options = { ...front, field: 'faces' }, plain = drawSurface(cube, options);
  const { pixel } = decode(plain);
  assert.equal(pixel(250, 150), pixel(210, 100));
  assert.notEqual(pixel(250, 150), decode(drawSurface(cube, { ...options, view: 'back' })).pixel(250, 150));
  assert.notEqual(pixel(250, 150), decode(drawSurface(cube, { ...options, highlight: [1] })).pixel(250, 150));
  const hidden = [{ faceId: 2, text: 'Back' }, { at: [0,1,0], text: 'Behind' }, { faceId: 8, text: 'Missing' }];
  assert.deepEqual(drawSurface(cube, { ...options, labels: hidden }), plain);
  const labels = [{ faceId: 1, text: 'Front' }, { at: [0,-1,0], text: 'Ø 10' }];
  const labelled = drawSurface(cube, { ...options, labels });
  assert.notDeepEqual(labelled, plain);
  assert.deepEqual(drawSurface(cube, { ...options, labels: [...hidden, ...labels] }), labelled);
  const one = decode(drawSurface(cube, { ...options, labels: labels.slice(0, 1) }));
  const two = decode(labelled);
  let extra = 0;
  for (let y = 0; y < 300; y++) for (let x = 0; x < 500; x++) {
    if (one.pixel(x, y) === 0xf2ebfb) assert.equal(two.pixel(x, y), 0xf2ebfb);
    else if (two.pixel(x, y) === 0xf2ebfb) extra++;
  }
  assert.ok(extra > 50);
});

test('reject empty, non-finite, invalid and oversized input', () => {
  assert.throws(() => drawSurface(surface([], [], [], [])), /Empty/);
  for (const key of ['positions', 'stress', 'displacement']) {
    const values = cube[key].slice();
    values[0] = NaN;
    assert.throws(() => drawSurface({ ...cube, [key]: values }), /finite/);
  }
  assert.throws(() => drawSurface(cube, { range: [0, NaN] }), /range/);
  assert.throws(() => drawSurface(cube, { width: 2401 }), /dimensions/);
  assert.throws(() => drawSurface(cube, { height: 2401 }), /dimensions/);
  assert.throws(() => drawSurface({ ...cube, triangles: Uint32Array.of(0, 1, 8), faceIds: Uint32Array.of(1) }), /index/);
});

test('300,000 triangles at 1200 by 800', (t) => {
  const positions = [], stress = [], triangles = [], ids = [];
  for (let y = 0; y <= 300; y++) for (let x = 0; x <= 500; x++) {
    const i = stress.length;
    positions.push(x, 10 * Math.sin(x / 40) * Math.cos(y / 30), y);
    stress.push(x + y);
    if (x && y) {
      triangles.push(i - 502, i - 501, i, i - 502, i, i - 1);
      ids.push(1, 1);
    }
  }
  const mesh = surface(positions, triangles, ids, stress);
  const start = performance.now();
  const bytes = drawSurface(mesh, { view: 'front' });
  const elapsed = performance.now() - start;
  t.diagnostic(`Rendered in ${Math.round(elapsed)} ms`);
  assert.ok(elapsed < 6000);
  assert.equal(decode(bytes).width, 1200);
});

if (process.env.FEA_SAMPLE_DIR) test('write a bent beam and its face labels', () => {
  const positions = [], triangles = [], ids = [], stress = [], displacement = [];
  const sides = [[-13,-16], [13,-16], [13,16], [-13,16]];
  for (let i = 0; i <= 80; i++) {
    const t = i / 80, x = 160 * t;
    for (const [y, z] of sides) {
      positions.push(x, y, z);
      stress.push(280 * (1 - t) * Math.abs(z) / 16);
      displacement.push(0, 0, -2 * t * t * (3 - t));
    }
    if (!i) continue;
    for (let j = 0; j < 4; j++) {
      const a = (i - 1) * 4 + j, b = (i - 1) * 4 + (j + 1) % 4;
      triangles.push(a, b, b + 4, a, b + 4, a + 4);
      ids.push(j + 1, j + 1);
    }
  }
  triangles.push(0,3,2, 0,2,1, 320,321,322, 320,322,323);
  ids.push(5,5,6,6);
  const beam = surface(positions, triangles, ids, stress, Float32Array.from(displacement));
  const folder = process.env.FEA_SAMPLE_DIR;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'bent-beam.png'), drawSurface(beam, { title: 'Beam stress (10x)', deform: 10, yield: 250 }));
  const labels = [1,2,3,4,5,6].map((faceId) => ({ faceId, text: `Face ${faceId}` }));
  writeFileSync(join(folder, 'faces.png'), drawSurface(beam, { field: 'faces', title: 'Beam faces', labels, theme: 'light' }));
});
