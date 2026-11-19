// Read the CFD view formats as views over the received bytes so the GPU can use the original data.
function binary(buf, magic, header) {
  const bytes = ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf);
  const data = bytes.byteOffset % 4 ? bytes.slice() : bytes;
  if (data.length < header || String.fromCharCode(...data.subarray(0, 4)) !== magic) {
    throw new Error(`Invalid ${magic} header.`);
  }
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

const u32 = (data, offset) => data.getUint32(offset, true);
const array = (Type, data, offset, count) => new Type(data.buffer, data.byteOffset + offset, count);
function length(data, expected, magic) {
  if (data.byteLength !== expected) throw new Error(`Invalid ${magic} byte length.`);
}

export function parseSurface(buf) {
  const data = binary(buf, 'SRF1', 12), vertices = u32(data, 4), triangles = u32(data, 8);
  const indexAt = 12 + 12 * vertices, temperatureAt = indexAt + 12 * triangles;
  length(data, temperatureAt + 4 * vertices, 'SRF1');
  const positions = array(Float32Array, data, 12, 3 * vertices);
  const indices = array(Uint32Array, data, indexAt, 3 * triangles);
  if (indices.some((i) => i >= vertices)) throw new Error('Invalid SRF1 vertex index.');
  const temperature = array(Float32Array, data, temperatureAt, vertices);
  return { vertices, triangles, positions, indices, temperature };
}

export function parseVolume(buf) {
  const data = binary(buf, 'VOL1', 16), dims = [u32(data, 4), u32(data, 8), u32(data, 12)];
  const count = dims.reduce((a, b) => a * b, 1);
  if (!count || count > 2_500_000) throw new Error('Invalid VOL1 dimensions.');
  const pressureAt = 16 + 8 * count, solidAt = pressureAt + 2 * count, end = solidAt + count;
  const size = Math.ceil(end / 4) * 4;
  length(data, size, 'VOL1');
  if (array(Uint8Array, data, end, size - end).some(Boolean)) throw new Error('Invalid VOL1 padding.');
  const rgba = array(Uint16Array, data, 16, 4 * count);
  const pressure = array(Uint16Array, data, pressureAt, count);
  const solid = array(Uint8Array, data, solidAt, count);
  return { dims, rgba, pressure, solid };
}

export function parseStreamlines(buf) {
  const data = binary(buf, 'STR1', 12), lines = u32(data, 4), points = u32(data, 8);
  const positionsAt = 12 + 4 * (lines + 1), timeAt = positionsAt + 12 * points;
  const speedAt = timeAt + 4 * points, temperatureAt = speedAt + 4 * points;
  length(data, temperatureAt + 4 * points, 'STR1');
  const offsets = array(Uint32Array, data, 12, lines + 1);
  if (offsets[0] !== 0 || offsets[lines] !== points || offsets.some((v, i) => i > 0 && v < offsets[i - 1])) {
    throw new Error('Invalid STR1 line offsets.');
  }
  const positions = array(Float32Array, data, positionsAt, 3 * points);
  const time = array(Float32Array, data, timeAt, points);
  const speed = array(Float32Array, data, speedAt, points);
  const temperature = array(Float32Array, data, temperatureAt, points);
  return { lines, points, offsets, positions, time, speed, temperature };
}
