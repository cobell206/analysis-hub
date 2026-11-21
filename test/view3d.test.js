// The viewport's coordinate, drag, PRT1 and framing maths can be checked without a WebGL context.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DoubleSide, Group, PerspectiveCamera, Ray, Vector3 } from 'three';
import { createDuct } from '../src/lib/view3d/duct.js';
import { distanceOnAxis, draggedMargins, ductFrame, ductSizeChanged, ductToWorld, parsePRT1, partMatrix } from '../src/lib/view3d/math.js';

const close = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) < tolerance, `${a} ≠ ${b}`);
const vector = (value, expected) => value.toArray().forEach((v, i) => close(v, expected[i]));

function prt1(positions) {
  const buffer = new ArrayBuffer(8 + positions.length * 4), data = new DataView(buffer);
  data.setUint32(0, 0x50525431);
  data.setUint32(4, positions.length / 9, true);
  positions.forEach((value, i) => data.setFloat32(8 + 4 * i, value, true));
  return buffer;
}

test('duct axes are right-handed with up along the camera’s world up', () => {
  const x = new Vector3(1, 0, 0).applyMatrix4(ductToWorld);
  const y = new Vector3(0, 1, 0).applyMatrix4(ductToWorld);
  const z = new Vector3(0, 0, 1).applyMatrix4(ductToWorld);
  vector(x, [1, 0, 0]);
  vector(y, [0, 0, -1]);
  vector(z, [0, 1, 0]);
  vector(x.cross(y), z.toArray());
});

test('CAD part matrix subtracts the centre before applying the signed orientation', () => {
  const centre = [105, -32, 71];
  const matrix = partMatrix({ rows: [[0, -1, 0], [0, 0, -1], [1, 0, 0]], centre });
  vector(new Vector3(...centre).applyMatrix4(matrix), [0, 0, 0]);
  vector(new Vector3(108, -36, 76).applyMatrix4(matrix), [4, -5, 3]);
});

test('face drags round and clamp the active margin and preserve the other margins', () => {
  const margins = { up: 8, down: 14, side: 7, top: 22 };
  assert.deepEqual(draggedMargins(margins, 'up', 0.6), { ...margins, up: 9 });
  assert.deepEqual(draggedMargins(margins, 'down', -3.2), { ...margins, down: 11 });
  assert.deepEqual(draggedMargins(margins, 'side', -37), { ...margins, side: 2 });
  assert.deepEqual(draggedMargins(margins, 'top', 4.6), { ...margins, top: 27 });
  assert.deepEqual(draggedMargins({ ...margins, side: 3.6, top: 1.5 }, 'up', 1), { up: 9, down: 14, side: 3.6, top: 1.5 });
  assert.deepEqual(margins, { up: 8, down: 14, side: 7, top: 22 });
});

test('drag ray resolves motion along the outward face normal', () => {
  const face = new Vector3(1, 2, 3), eye = new Vector3(10, 20, 29);
  for (const normal of [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, 1]].map((n) => new Vector3(...n))) {
    const hit = face.clone().addScaledVector(normal, 7);
    close(distanceOnAxis(new Ray(eye, hit.sub(eye).normalize()), face, normal), 7);
    assert.equal(distanceOnAxis(new Ray(eye, normal), face, normal), null);
  }
});

test('PRT1 positions preserve triangle order, units and little-endian floats', () => {
  const positions = [-1, 0, 5, 9.5, -6.25, 0, 0, 3, 1, 3, 2, 1, 8, 7, 6, 3, 2.25, 4];
  assert.deepEqual(parsePRT1(prt1(positions)), new Float32Array(positions));
});

test('PRT1 rejects bad headers, lengths and nonfinite coordinates', () => {
  assert.throws(() => parsePRT1(new ArrayBuffer(7)), /header/);
  assert.throws(() => parsePRT1(new ArrayBuffer(8)), /signature/);
  const buffer = prt1([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.throws(() => parsePRT1(buffer.slice(0, -1)), /count/);
  assert.throws(() => parsePRT1(prt1([])), /count/);
  assert.throws(() => parsePRT1(prt1([NaN, 2, 3, 4, 5, 6, 7, 8, 9])), /position/);
});

test('fitting centres the projected duct with 8% padding inside the free area', () => {
  const lo = [-20, -12, -6], hi = [100, 12, 18], corners = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
    corners.push(new Vector3(x, y, z).applyMatrix4(ductToWorld));
  }
  const target = new Vector3(40, 0, 6).applyMatrix4(ductToWorld);
  for (const direction of [new Vector3(-1, 0.7, 1.2), new Vector3(1, 0, 0), new Vector3(0, 1, 0.0001)]) {
    direction.normalize();
    for (const [width, height] of [[520, 800], [1520, 800]]) {
      for (const insets of [{ top: 0, right: 0, bottom: 0, left: 0 }, { top: 42, right: 165, bottom: 128, left: 35 }]) {
        const camera = new PerspectiveCamera(38, width / height, 0.1, 2000);
        const { distance, shiftX, shiftY } = ductFrame(corners, target, direction, camera, width, height, insets);
        camera.position.copy(target).addScaledVector(direction, distance);
        camera.lookAt(target);
        camera.setViewOffset(width, height, -width * shiftX / 2, height * shiftY / 2, width, height);
        camera.updateMatrixWorld();
        const projected = corners.map((corner) => corner.clone().project(camera));
        const xs = projected.map(({ x }) => (1 + x) * width / 2), ys = projected.map(({ y }) => (1 - y) * height / 2);
        const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
        const freeWidth = width - insets.left - insets.right, freeHeight = height - insets.top - insets.bottom;
        close((left + right) / 2, insets.left + freeWidth / 2);
        close((top + bottom) / 2, insets.top + freeHeight / 2);
        close(Math.max((right - left) / freeWidth, (bottom - top) / freeHeight), 0.84, 1e-7);
        assert.ok(projected.every(({ z }) => Math.abs(z) < 1));
      }
    }
  }
});

test('duct framing detects a size change over 15% in any dimension', () => {
  const framed = new Vector3(100, 40, 20);
  assert.equal(ductSizeChanged(framed, new Vector3(115, 34, 23)), false);
  assert.equal(ductSizeChanged(framed, new Vector3(115.1, 40, 20)), true);
  assert.equal(ductSizeChanged(framed, new Vector3(100, 33.9, 20)), true);
  assert.equal(ductSizeChanged(framed, new Vector3(100, 40, 23.1)), true);
});

test('an offset focus frames with the same screen coverage at part and car scales', () => {
  const camera = new PerspectiveCamera(38, 4 / 3);
  const direction = new Vector3(-1.05, 0.95, 1.5).normalize();
  const box = { lo: [-35, -35, -5], hi: [180, 35, 36] };
  const frameAtScale = (scale) => {
    const target = new Vector3().fromArray(box.lo).add(new Vector3().fromArray(box.hi))
      .multiplyScalar(scale / 2).applyMatrix4(ductToWorld);
    const corners = [];
    for (const x of [box.lo[0], box.hi[0]]) for (const y of [box.lo[1], box.hi[1]]) for (const z of [box.lo[2], box.hi[2]]) {
      corners.push(new Vector3(x, y, z).multiplyScalar(scale).applyMatrix4(ductToWorld));
    }
    return ductFrame(corners, target, direction, camera, 800, 600);
  };
  const scale = 1000 / 60, small = frameAtScale(1), large = frameAtScale(scale);
  close(large.distance / scale, small.distance);
  close(small.shiftX, large.shiftX);
  close(small.shiftY, large.shiftY);
});

test('the duct uses fifteen solid inlet marks and keeps a two-sided floor in results', () => {
  const duct = createDuct(new Group());
  duct.setBox(new Vector3(-40, -18, -3), new Vector3(60, 18, 12), 'floor', 20);
  duct.setTheme('light', '#19232c', '#6741ca');
  const [shell, floor, shadow, inlet] = duct.object.children;
  assert.equal(inlet.isMesh, true);
  assert.equal(inlet.position.x, -40);
  assert.equal(inlet.geometry.getAttribute('position').count, 15 * 4 * 3);
  const centres = inlet.geometry.getAttribute('inletUv');
  assert.equal(new Set(centres.array.filter((_, i) => i % 2 === 0)).size, 5);
  assert.equal(new Set(centres.array.filter((_, i) => i % 2 === 1)).size, 3);
  assert.equal(inlet.material.uniforms.tint.value.getHex(), 0x6741ca);
  assert.equal(shell.children[1].material.opacity, 0.35);
  assert.equal(shell.children[1].material.color.getHex(), 0x19232c);
  duct.setMode('result');
  assert.equal(inlet.visible, false);
  assert.equal(shadow.visible, false);
  assert.equal(floor.visible, true);
  assert.equal(floor.material.side, DoubleSide);
  assert.equal(floor.position.z, -3);
  assert.ok(floor.material.uniforms.opacity.value > 0);
  duct.dispose();
});

test('the focus leaves a faint duct outline and the setup marks scale with the duct', () => {
  const duct = createDuct(new Group()), lo = new Vector3(-100, -50, -24), hi = new Vector3(140, 50, 21);
  const [shell, floor, , inlet] = duct.object.children, [walls, outline] = shell.children;
  const sizes = () => [floor.material.uniforms.spacing.value, floor.material.uniforms.extent.value, inlet.material.uniforms.size.value];
  duct.setBox(lo, hi, 'floor', 40);
  const small = sizes(), scale = 10;
  duct.setBox(lo.clone().multiplyScalar(scale), hi.clone().multiplyScalar(scale), 'floor', 40 * scale);
  sizes().forEach((size, i) => close(size / scale, small[i]));
  duct.setMode('result', true);
  assert.equal(walls.visible, false);
  assert.equal(floor.visible, false);
  assert.equal(inlet.visible, false);
  assert.equal(outline.visible, true);
  assert.ok(outline.material.opacity > 0 && outline.material.opacity < 0.35);
  vector(shell.scale, [2400, 1000, 450]);
  duct.setMode('setup');
  assert.equal(floor.visible, true);
  assert.equal(walls.visible, true);
  assert.equal(inlet.visible, true);
  assert.equal(outline.material.opacity, 0.35);
  duct.dispose();
});
