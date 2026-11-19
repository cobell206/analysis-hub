// Duct coordinates, binary part data and camera/drag maths shared by the viewport and its Node checks.
import { Matrix4, Vector3 } from 'three';

// A right-handed basis with duct z up, x unchanged and duct y pointing into three's negative z.
export const ductToWorld = new Matrix4().makeRotationX(-Math.PI / 2);

export function partMatrix({ rows, centre }) {
  return new Matrix4().set(...rows.flatMap((row) => [
    ...row, -row.reduce((sum, value, i) => sum + value * centre[i], 0),
  ]), 0, 0, 0, 1);
}

const nativeLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function parsePRT1(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) throw new Error('Invalid PRT1 header.');
  const data = new DataView(buffer);
  if (data.getUint32(0) !== 0x50525431) throw new Error('Invalid PRT1 signature.');
  const triangles = data.getUint32(4, true);
  if (!triangles || buffer.byteLength !== 8 + 36 * triangles) throw new Error('Invalid PRT1 triangle count.');
  const positions = nativeLittleEndian ? new Float32Array(buffer, 8) : new Float32Array(9 * triangles);
  for (let i = 0; i < positions.length; i++) {
    if (!nativeLittleEndian) positions[i] = data.getFloat32(8 + 4 * i, true);
    if (!Number.isFinite(positions[i])) throw new Error('Invalid PRT1 position.');
  }
  return positions;
}

export function draggedMargins(margins, face, delta) {
  return { ...margins, [face]: Math.max(2, Math.round(margins[face] + delta)) };
}

// Nearest point on the face's normal line, measured from its starting position in mm.
export function distanceOnAxis(ray, point, normal) {
  const cosine = normal.dot(ray.direction), denominator = 1 - cosine ** 2;
  if (denominator < 0.01) return null;
  const offset = new Vector3().subVectors(ray.origin, point);
  return (offset.dot(normal) - cosine * offset.dot(ray.direction)) / denominator;
}

export function ductSizeChanged(previous, size) {
  return ['x', 'y', 'z'].some((axis) => Math.abs(size[axis] - previous[axis]) > 0.15 * previous[axis]);
}

function freeAxis(size, low = 0, high = 0) {
  const total = low + high, covered = Math.min(total / size, 0.9);
  return { fill: 0.84 * (1 - covered), centre: total ? covered * (low - high) / total : 0 };
}

// Fit the projected rectangle and shift the lens so its centre lands inside the free area.
export function ductFrame(corners, target, direction, camera, width, height, insets = {}) {
  const right = new Vector3(), vertical = new Vector3(), back = new Vector3(), offset = new Vector3();
  new Matrix4().lookAt(direction, offset, camera.up).extractBasis(right, vertical, back);
  const horizontal = freeAxis(width, insets.left, insets.right), upright = freeAxis(height, insets.bottom, insets.top);
  const tanY = Math.tan(camera.fov * Math.PI / 360) / camera.zoom, tanX = tanY * width / height;
  const points = corners.map((corner) => {
    offset.subVectors(corner, target);
    return { x: offset.dot(right) / tanX, y: offset.dot(vertical) / tanY, z: offset.dot(back) };
  });
  function project(distance) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const { x, y, z } of points) {
      const depth = distance - z, px = x / depth, py = y / depth;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    }
    return { minX, maxX, minY, maxY };
  }
  const span = 2 * Math.max(0.05, ...corners.map((corner) => corner.distanceTo(target)));
  let lo = Math.max(span * 0.15, Math.max(...points.map(({ z }) => z)) + span * 0.025);
  let hi = Math.max(lo, ...points.map(({ x, y, z }) =>
    z + Math.max(Math.abs(x) / horizontal.fill, Math.abs(y) / upright.fill)));
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2, { minX, maxX, minY, maxY } = project(mid);
    if (maxX - minX > 2 * horizontal.fill || maxY - minY > 2 * upright.fill) lo = mid;
    else hi = mid;
  }
  const { minX, maxX, minY, maxY } = project(hi);
  return { distance: hi, shiftX: horizontal.centre - (minX + maxX) / 2, shiftY: upright.centre - (minY + maxY) / 2 };
}
