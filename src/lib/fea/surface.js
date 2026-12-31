// The drawing surface as the server sends it, for a part and for a solved load case. Little-endian, 4 bytes a value:
//   'FEA1', then uint32 points, triangles, solved (0 or 1)
//   float32 positions (3 a point, mm), uint32 triangles (3 point indices each), uint32 faceIds (1 a triangle)
//   solved only: float32 stress (1 a point, von Mises, MPa), float32 displacement (3 a point, mm)
// Points are shared between triangles, also across the edges between faces.
const MAGIC = 0x31414546; // 'FEA1'
const HEADER = 16;

const layout = (points, triangles, solved) => [
  ['positions', Float32Array, 3 * points], ['triangles', Uint32Array, 3 * triangles], ['faceIds', Uint32Array, triangles],
  ...(solved ? [['stress', Float32Array, points], ['displacement', Float32Array, 3 * points]] : []),
];
const bytes = (arrays) => arrays.reduce((sum, [, , length]) => sum + 4 * length, HEADER);

export function packSurface(surface, solved = false) {
  const points = surface.positions.length / 3, triangles = surface.faceIds.length;
  const arrays = layout(points, triangles, solved), buffer = new ArrayBuffer(bytes(arrays));
  new Uint32Array(buffer, 0, 4).set([MAGIC, points, triangles, solved ? 1 : 0]);
  let at = HEADER;
  for (const [name, Type, length] of arrays) {
    if (surface[name].length !== length) throw new Error(`Invalid surface ${name}`);
    new Type(buffer, at, length).set(surface[name]);
    at += 4 * length;
  }
  return new Uint8Array(buffer);
}

// buffer: an ArrayBuffer. → { positions, triangles, faceIds, stress?, displacement? }, views on it
export function readSurface(buffer) {
  if (buffer.byteLength < HEADER) throw new Error('Invalid FEA surface');
  const [magic, points, triangles, solved] = new Uint32Array(buffer, 0, 4);
  const arrays = layout(points, triangles, solved);
  if (magic !== MAGIC || bytes(arrays) !== buffer.byteLength) throw new Error('Invalid FEA surface');
  const surface = {};
  let at = HEADER;
  for (const [name, Type, length] of arrays) {
    surface[name] = new Type(buffer, at, length);
    at += 4 * length;
  }
  if (surface.triangles.some((i) => i >= points)) throw new Error('Invalid FEA surface');
  return surface;
}
