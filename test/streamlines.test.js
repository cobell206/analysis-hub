// Exercise the duct streamline tracer on synthetic flow fields and check the STR1 byte layout used by the 3D view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeStreamlines, encodeStreamlines, traceStreamlines } from '../server/cfd/streamlines.js';

function voxels(dims, velocity, mask = () => false, temperature = () => 20, spacing = 1, origin = [0, 0, 0]) {
  const n = dims.reduce((p, d) => p * d, 1), U = new Float32Array(3 * n), T = new Float32Array(n), solid = new Uint8Array(n);
  const [nx, ny, nz] = dims;
  for (let z = 0, q = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, q++) {
    U.set(velocity(x, y, z), 3 * q); T[q] = temperature(x, y, z); solid[q] = mask(x, y, z) ? 255 : 0;
  }
  const box = { lo: origin.map((v) => v - spacing / 2), hi: origin.map((v, i) => v + spacing * (dims[i] - 0.5)) };
  return { volume: { dims, origin, spacing, U, T, solid }, box };
}

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} differs from ${b} by more than ${tol}`);

test('uniform flow starts on the inlet, reaches the outlet, and carries speed, seconds and trilinear temperature', () => {
  const temperature = (x, y, z) => 18 + x / 8 + y / 4 + z / 2;
  const { volume, box } = voxels([33, 20, 15], () => [2, 0, 0], undefined, temperature, 1.25, [-15, -10, -7]);
  box.hi[0] -= 0.17;
  const { lines } = traceStreamlines(volume, { box, count: 35 });
  assert.ok(lines.length >= 30);
  for (const line of lines) {
    const first = line[0];
    assert.equal(first.x, box.lo[0]); assert.equal(first.time, 0);
    close(line.at(-1).x, box.hi[0]);
    const interval = (line.at(-1).x - first.x) / (line.length - 1);
    for (const [i, p] of line.entries()) {
      close(p.x, first.x + i * interval); close(p.y, first.y); close(p.z, first.z);
      close(p.speed, 2); close(p.time, (p.x - first.x) / 2000);
      const ijk = [p.x, p.y, p.z].map((v, j) => Math.max(0, Math.min(volume.dims[j] - 1, (v - volume.origin[j]) / volume.spacing)));
      close(p.T, temperature(...ijk));
    }
  }
});

test('travel time integrates changing speed, and a slowing line stops at the inlet-relative threshold', () => {
  const speed = (x) => 1 + x / 8;
  const { volume, box } = voxels([26, 5, 5], (x) => [speed(x), 0, 0]);
  box.lo[0] = 0; box.hi[0] = 25;
  const line = traceStreamlines(volume, { box, count: 1 }).lines[0];
  for (const p of line) {
    close(p.speed, speed(p.x));
    close(p.time, 0.008 * Math.log(speed(p.x)), 1e-9);
  }

  const slowing = voxels([12, 5, 5], (x) => [x < 5 ? 1 : 0.001, 0, 0]);
  const stopped = traceStreamlines(slowing.volume, { box: slowing.box, count: 1 }).lines[0];
  assert.ok(stopped.at(-1).x > 4.99 && stopped.at(-1).x < 5);
  assert.ok(stopped.every((p) => p.speed >= 0.002));
});

test('the travel-time budget ends a line that stays above the speed threshold', () => {
  const { volume, box } = voxels([30, 5, 5], (x) => [x < 3 ? 2 : 0.01, 0, 0]);
  const maxPoints = 120, line = traceStreamlines(volume, { box, count: 1, maxPoints }).lines[0];
  assert.ok(line.length < maxPoints);
  const p = line.at(-1);
  assert.ok(p.x > 3 && p.x < box.hi[0] && p.speed > 0.004);
  close(p.time, 0.2975);
});

const block = (x, y, z) => Math.abs(x - 27) <= 5 && Math.abs(y - 18) <= 5 && Math.abs(z - 14) <= 5;

function cylinderFlow(x, y, z) {
  // The potential flow around a cylinder encloses the block in its middle section and fades to free flow above it.
  const dx = x - 27, dy = y - 18, r2 = dx * dx + dy * dy;
  const taper = Math.max(0, Math.min(1, (11 - Math.abs(z - 14)) / 5));
  const strength = taper * Math.min(1, 64 / Math.max(1, r2)) / Math.max(1, r2);
  return [3 * (1 - strength * (dx * dx - dy * dy)), -6 * strength * dx * dy, 0];
}

function airPoints(lines, { dims: [nx, ny, nz], solid, origin, spacing }, box) {
  for (const line of lines) {
    assert.equal(line[0].time, 0);
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      if (i) assert.ok(p.time > line[i - 1].time);
      const [x, y, z] = [p.x, p.y, p.z].map((v, axis) => {
        assert.ok(v >= box.lo[axis] && v <= box.hi[axis]);
        return Math.floor((v - origin[axis]) / spacing + 0.5);
      });
      const q = Math.min(x, nx - 1) + nx * (Math.min(y, ny - 1) + ny * Math.min(z, nz - 1));
      assert.notEqual(solid[q], 255);
    }
  }
}

test('a block stops incident lines and seeds concentrate near it even after thinning', () => {
  // Leave nonzero values in the solid to check that the sampler ignores its stored velocity.
  const { volume, box } = voxels([70, 37, 29], (x, y, z) => [block(x, y, z) ? 50 : 3, 0, 0], block);
  const { lines } = traceStreamlines(volume, { box, count: 100 });
  airPoints(lines, volume, box);
  airPoints(decodeStreamlines(encodeStreamlines(lines)), volume, box);
  const stopped = lines.filter((line) => line.at(-1).x < 22);
  assert.ok(stopped.length > 15);
  const shadowWeight = (v, centre) => Math.min(1, 6 - Math.abs(v - centre));
  for (const line of stopped) {
    const p = line.at(-1);
    assert.ok(p.x > 21.49 && p.x < 21.5);
    close(p.speed, 3 * (1 - (p.x - 21) * shadowWeight(p.y, 18) * shadowWeight(p.z, 14)));
  }
  assert.ok(lines.some((line) => line.at(-1).x === box.hi[0]));
  const near = lines.filter(([p]) => Math.abs(p.y - 18) < 7.5 && Math.abs(p.z - 14) < 7.5);
  assert.ok(near.length > 0.6 * lines.length);
  assert.ok(lines.length < 100);
});

test('potential flow bends lines around a block and carries them downstream', () => {
  const { volume, box } = voxels([70, 37, 29], cylinderFlow, block);
  const { lines } = traceStreamlines(volume, { box, count: 100 });
  airPoints(lines, volume, box);
  const around = lines.filter((line) => line[0].x === box.lo[0] && line.at(-1).x === box.hi[0]
    && Math.abs(line[0].y - 18) < 4 && Math.abs(line[0].z - 14) < 4);
  assert.ok(around.length > 5);
  for (const line of around) {
    const atPart = line.findIndex((p) => p.x >= 27);
    assert.ok(Math.abs(line[atPart].y - 18) > 7);
    const arc = (i) => Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y, line[i].z - line[i - 1].z);
    assert.ok(arc(atPart) < arc(1));
  }
});

test('slow reverse flow behind a block gets extra lines traced both ways in travel-time order', () => {
  const inWake = (x, y, z) => x > 32 && x <= 43 && Math.abs(y - 18) <= 4 && Math.abs(z - 14) <= 4;
  const { volume, box } = voxels([70, 37, 29], (x, y, z) => [inWake(x, y, z) ? -0.25 : 3, 0, 0], block);
  const { lines } = traceStreamlines(volume, { box, count: 100 });
  airPoints(lines, volume, box);
  const wake = lines.filter(([p]) => p.x !== box.lo[0]);
  assert.ok(wake.length > 0 && wake.length <= 5);
  for (const line of wake) {
    assert.ok(line[0].x > 43 && line.at(-1).x < 33);
    assert.ok(line.every((p, i) => !i || p.x < line[i - 1].x));
  }
});

test('drag inlet seeds cover the grown silhouette with higher density at its edge', () => {
  const radius = ({ y, z }) => Math.hypot(y - 33, z - 30);
  const mask = (x, y, z) => x >= 12 && x <= 20 && radius({ y, z }) <= 18;
  const { volume, box } = voxels([34, 67, 61], () => [3, 0, 0], mask);
  const Tin = 24.5, { lines } = traceStreamlines(volume, { box, physics: 'drag', Tin, U: 3 });
  const decoded = decodeStreamlines(encodeStreamlines(lines));
  airPoints(decoded, volume, box);
  assert.equal(decoded.length, 160);
  assert.ok(decoded.every((line) => line[0].x === box.lo[0] && line.every((p) => p.T === Tin)));
  const radii = decoded.map(([p]) => radius(p));
  assert.ok(radii.every((r) => r < 25));
  assert.ok(radii.some((r) => r > 20));
  const core = radii.filter((r) => r < 10).length, edge = radii.filter((r) => r >= 16 && r < 20).length;
  assert.ok(core > 0 && edge / (20 ** 2 - 16 ** 2) > core / 10 ** 2);
  const seeds = decoded.map(([p]) => p);
  assert.ok(seeds.every((p, i) => seeds.slice(i + 1).every((q) => Math.hypot(p.y - q.y, p.z - q.z) > 0.75)));
});

test('floor drag covers the passage under the body where that passage feeds the wake', () => {
  const mask = (x, y, z) => x >= 12 && x <= 24 && ((y >= 23 && y <= 47 && z >= 16 && z <= 32)
    || (y >= 45 && y <= 47 && z < 16));
  const slow = (x, y, z) => x > 24 && x <= 35 && Math.abs(y - 35) <= 5 && z < 4;
  const { volume, box } = voxels([60, 71, 54], (x, y, z) => [slow(x, y, z) ? 0.6 : 3, 0, 0], mask);
  const run = (mount) => traceStreamlines(volume, { box, physics: 'drag', Tin: 25, U: 3, mount }).lines;
  const under = ([p]) => p.x === box.lo[0] && Math.abs(p.y - 35) < 4 && p.z < 1;
  assert.ok(run('floor').some(under));
  assert.ok(!run('float').some(under));
});

test('drag adds bidirectional wake paths from slow voxels within one body height of the rear', () => {
  const shadow = (y, z) => Math.abs(y - 33) <= 9 && Math.abs(z - 27) <= 9;
  const mask = (x, y, z) => x >= 12 && x <= 24 && shadow(y, z);
  const reverse = (x, y, z) => shadow(y, z) && ((x >= 27 && x <= 34) || x > 46);
  const { volume, box } = voxels([60, 67, 55], (x, y, z) => [reverse(x, y, z) ? -0.85 : 2, 0, 0], mask);
  // The reversed speed is below 30% of the prescribed speed and above 30% of the sampled inlet speed.
  const { lines } = traceStreamlines(volume, { box, physics: 'drag', Tin: 25, U: 4 });
  airPoints(lines, volume, box);
  const wake = lines.filter(([p]) => p.x > box.lo[0]);
  assert.equal(wake.length, 26);
  for (const line of wake) {
    assert.ok(line[0].x > 34 && line[0].x < 35 && line.at(-1).x < 27);
    assert.ok(line.every((p, i) => !i || p.x < line[i - 1].x));
  }
});

test('circulating lines in the closed box keep turning until they use their point budget', () => {
  const { volume, box } = voxels([9, 33, 33], (x, y, z) => [0, -(z - 16) / 8, (y - 16) / 8]);
  const maxPoints = 220, { lines } = traceStreamlines(volume, { box, count: 60, maxPoints });
  airPoints(lines, volume, box);
  const radius = ({ y, z }) => Math.hypot(y - 16, z - 16);
  const orbit = lines.find((line) => radius(line[0]) > 6 && radius(line[0]) < 12);
  assert.ok(orbit);
  assert.equal(orbit.length, maxPoints);
  assert.ok(orbit.at(-1).time > 2 * Math.PI * 0.008);
  for (const p of orbit) close(radius(p), radius(orbit[0]), 0.006);
  assert.ok(lines.every((line) => line.length <= maxPoints));
});

test('STR1 writes little-endian offsets and separate position, time, speed and temperature arrays', () => {
  const lines = [[{ x: -1.25, y: 2, z: 3, time: 0, speed: 4, T: 20 },
    { x: 2.5, y: 3, z: 4, time: 0.125, speed: 5, T: 25 }],
  [{ x: 5, y: 6, z: 7, time: 0, speed: 0.5, T: 30 }]];
  const buffer = encodeStreamlines(lines);
  assert.equal(buffer.subarray(0, 4).toString(), 'STR1');
  assert.deepEqual([4, 8, 12, 16, 20].map((i) => buffer.readUInt32LE(i)), [2, 3, 0, 2, 3]);
  assert.deepEqual(Array.from({ length: 18 }, (_, i) => buffer.readFloatLE(24 + 4 * i)),
    [-1.25, 2, 3, 2.5, 3, 4, 5, 6, 7, 0, 0.125, 0, 4, 5, 0.5, 20, 25, 30]);
  assert.deepEqual(decodeStreamlines(buffer), lines);
  assert.deepEqual(decodeStreamlines(encodeStreamlines([])), []);
  assert.throws(() => decodeStreamlines(buffer.subarray(0, -1)), /STR1/);
  buffer.writeUInt32LE(4, 16);
  assert.throws(() => decodeStreamlines(buffer), /STR1/);
});

test('tracing the same volume twice produces byte-identical STR1', () => {
  const { volume, box } = voxels([70, 37, 29], cylinderFlow, block);
  const run = () => encodeStreamlines(traceStreamlines(volume, { box, count: 45 }).lines);
  assert.deepEqual(run(), run());
});
