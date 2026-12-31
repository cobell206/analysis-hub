// Check the surface renderer through its PNG bytes and write optional examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, crc32 } from 'node:zlib';
import { drawSurface, legendText } from '../server/fea/picture.js';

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

const orders = [[0,1,2], [0,2,1], [1,0,2], [1,2,0], [2,0,1], [2,1,0]];
const permuted = (order) => ({ ...ramp, triangles: Uint32Array.from(order), faceIds: Uint32Array.of(1) });

test('a horizontal edge on a sample row draws the same pixels for every vertex order, without hanging', { timeout: 20000 }, () => {
  // At 510 x 300 the ramp's bottom edge falls exactly on a sample row; at 500 x 300 it falls between two.
  for (const width of [500, 510, 333, 777]) {
    const options = { ...front, width, yield: 60 }, [first, ...rest] = orders.map((order) => drawSurface(permuted(order), options));
    for (const bytes of rest) assert.deepEqual(bytes, first);
    const image = decode(first);
    assert.notEqual(image.pixel(Math.round(0.8 * width), (300 - 26 * (width >= 600 ? 2 : 1)) * 0.55 | 0), 0x140d1f, `width ${width}`);
  }
  // Both triangles of the quad share the edge from the first to the last vertex.
  const quad = (order) => ({ ...ramp, triangles: Uint32Array.from([...order, 0, 2, 3]) });
  const a = drawSurface(quad([0,1,2]), { ...front, width: 510 }), b = drawSurface(quad([2,0,1]), { ...front, width: 510 });
  assert.deepEqual(a, b);
  const edge = decode(a);
  for (let x = 26; x < 485; x++) assert.notEqual(edge.pixel(x, 170), 0x140d1f, `x=${x}`);
});

test('a sliver across the whole picture and a vertex-on-row triangle stay inside the canvas', { timeout: 20000 }, () => {
  const sliver = surface([0,0,0, 1000,0,0, 1000,0,0.001, 0,0,0.001], [0,1,2, 0,2,3], [1,1], [0,1,1,0]);
  assert.equal(decode(drawSurface(sliver, { width: 400, height: 200, view: 'front' })).width, 400);
  const corner = surface([0,0,0, 1,0,0, 0,0,1], [0,1,2], [1], [0,1,2]);
  for (const width of [64, 200, 301]) assert.equal(decode(drawSurface(corner, { width, height: 120, view: 'front' })).width, width);
});

test('two triangles of one flat face leave no crease whichever way each is wound', () => {
  const same = drawSurface({ ...ramp, stress: Float32Array.of(50, 50, 50, 50) }, front);
  const opposite = drawSurface({ ...ramp, triangles: Uint32Array.from([0,1,2, 0,3,2]), stress: Float32Array.of(50, 50, 50, 50) }, front);
  assert.deepEqual(opposite, same);
  const { pixel } = decode(opposite);
  for (let x = 40; x < 460; x += 7) for (let y = 105; y < 170; y += 7) assert.equal(pixel(x, y), pixel(250, 137), `${x},${y}`);
});

test('side and top views, a y-up model, the legend bar and a crease', () => {
  const green = (rgb) => rgb >> 8 & 255;
  // The right side of the cube is the +X face: its -Y edge (stress 0) is on the left and its +Y edge (100) on the right.
  const right = decode(drawSurface(cube, { ...front, view: 'right' }));
  assert.ok(green(right.pixel(160, 150)) < green(right.pixel(340, 150)));
  const left = decode(drawSurface(cube, { ...front, view: 'left' }));
  assert.ok(green(left.pixel(160, 150)) > green(left.pixel(340, 150)));
  // Seen from above with Z up, +Y is at the top of the picture.
  const top = decode(drawSurface(cube, { ...front, view: 'top' }));
  assert.ok(green(top.pixel(250, 60)) > green(top.pixel(250, 215)));
  // With Y up the front is +Z: the +Y edge (100) is at the top.
  const yUp = decode(drawSurface(cube, { ...front, up: 'y' }));
  assert.ok(green(yUp.pixel(250, 60)) > green(yUp.pixel(250, 215)));
  // The legend bar runs from the lowest colour to the highest, and the yield swatch appears only with a limit.
  const bar = decode(drawSurface(cube, { ...front, yield: 50 })), plain = decode(drawSurface(cube, front));
  assert.equal(plain.pixel(9, 281), 0x440154);
  let last = 499; while (plain.pixel(last, 281) === 0x140d1f || plain.pixel(last, 281) === 0xf2ebfb) last--;
  assert.equal(plain.pixel(last, 281), 0xfde725);
  const swatch = (image) => { let n = 0; for (let y = 274; y < 300; y++) for (let x = 0; x < 500; x++) if (image.pixel(x, y) === 0xff408c) n++; return n; };
  assert.ok(swatch(bar) > 20);
  assert.equal(swatch(plain), 0);
  // A crease between faces at right angles is darker than either face, and a flat face has none.
  const iso = decode(drawSurface(cube, { ...front, view: 'iso', field: 'faces' }));
  const row = []; for (let x = 0; x < 500; x++) row.push(iso.pixel(x, 150));
  const inside = row.filter((rgb) => rgb !== 0x140d1f), darkest = Math.min(...inside.map((rgb) => rgb >> 16));
  assert.ok(darkest < 0x60, darkest.toString(16));
});

test('the legend keeps a peak just over the yield limit readable as over it', () => {
  assert.deepEqual(legendText(100.001, 100, 'MPa'), ['Max 100.001 MPa', '> 100 MPa']);
  assert.deepEqual(legendText(250.4, 250, 'MPa'), ['Max 250.4 MPa', '> 250 MPa']);
  assert.deepEqual(legendText(120, 250, 'MPa'), ['Max 120 MPa', '> 250 MPa']);
  assert.deepEqual(legendText(120, undefined, 'MPa'), ['Max 120 MPa', '']);
  const [peak, limit] = legendText(100 + 1e-9, 100, 'MPa');
  assert.ok(Number(peak.split(' ')[1]) > Number(limit.split(' ')[1]));
});

test('legend lettering fits whole or is left out, at any width', () => {
  const legendRows = (image, from) => { const found = new Set(); for (let y = from; y < image.height; y++) for (let x = 0; x < image.width; x++) found.add(image.pixel(x, y)); return found; };
  for (const width of [1, 2, 20, 48, 60, 100, 160, 300]) {
    const image = decode(drawSurface(ramp, { width, height: 300, view: 'front', yield: 60 }));
    const found = legendRows(image, 274);
    if (width <= 60) assert.deepEqual([...found], [0x140d1f], `width ${width}`);
  }
  const wide = decode(drawSurface(ramp, { ...front, yield: 60 }));
  assert.ok(legendRows(wide, 274).size > 3);
  // Whole text or none: at 100 wide the limit line is left out entirely, never clipped.
  const narrow = decode(drawSurface(ramp, { width: 100, height: 300, view: 'front', yield: 60 }));
  const ink = []; for (let y = 274; y < 300; y++) for (let x = 0; x < 100; x++) if (narrow.pixel(x, y) === 0xf2ebfb) ink.push(x);
  assert.ok(ink.every((x) => x >= 9 && x < 100 - 9) || ink.length === 0);
});

test('a limit on the picture size keeps memory bounded', () => {
  assert.throws(() => drawSurface(cube, { width: 2400, height: 2400 }), /area must be at most 2000000/);
  assert.equal(decode(drawSurface(cube, { width: 1600, height: 1200, view: 'front' })).height, 1200);
});

test('a label point off the facets snaps to the visible surface when near, and is left out when far', () => {
  const options = { ...front, field: 'faces' }, plain = drawSurface(cube, options);
  // 0.02 in front of the cube's -Y face is within 2% of its size of 2, and 0.5 is not.
  assert.notDeepEqual(drawSurface(cube, { ...options, labels: [{ at: [0, -1.03, 0], text: 'Near' }] }), plain);
  assert.deepEqual(drawSurface(cube, { ...options, labels: [{ at: [0, -1.5, 0], text: 'Far' }] }), plain);
  assert.deepEqual(drawSurface(cube, { ...options, labels: [{ at: [0, -1.03, 0], faceId: 4, text: 'Wrong face' }] }), plain);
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
