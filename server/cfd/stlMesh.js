// Read and check STL surfaces in millimetres, and write the solver's ASCII STL and the viewer's PRT1 mesh.
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { endianness } from 'node:os';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';

const invalid = (message = 'Export a valid ASCII or binary STL') => Object.assign(new Error(message), { status: 400 });
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const facet = ['facet', 'normal', null, null, null, 'outer', 'loop',
  'vertex', null, null, null, 'vertex', null, null, null, 'vertex', null, null, null, 'endloop', 'endfacet'];

function coordinate(value, scale) {
  const mm = Math.fround(value * scale);
  if (!Number.isFinite(mm)) throw invalid('STL has an invalid vertex');
  return mm;
}

async function asciiStl(file, scale) {
  const input = file.createReadStream({ start: 0, autoClose: false, encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let values = new Float32Array(9 * 2048), used = 0, field = 0, inSolid = false;
  try {
    for await (const line of lines) {
      const solid = /^\s*(solid|endsolid)(?:\s|$)/i.exec(line)?.[1].toLowerCase();
      if (solid) {
        if (field || (solid === 'solid') === inSolid) throw invalid();
        inSolid = solid === 'solid';
        continue;
      }
      for (const [token] of line.matchAll(/\S+/g)) {
        if (!inSolid) throw invalid();
        const expected = facet[field];
        if (expected) {
          if (token.toLowerCase() !== expected) throw invalid();
        } else {
          if (!number.test(token)) throw invalid(field > 7 ? 'STL has an invalid vertex' : undefined);
          if (field > 7) {
            if (used === values.length) {
              const next = new Float32Array(2 * used);
              next.set(values); values = next;
            }
            values[used++] = coordinate(Number(token), scale);
          }
        }
        field = (field + 1) % facet.length;
      }
    }
  } finally { lines.close(); input.destroy(); }
  if (inSolid || field) throw invalid('STL has an incomplete solid or triangle');
  return values.slice(0, used);
}

async function readAt(file, buffer, length, position) {
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(buffer, filled, length - filled, position + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return filled;
}

async function binaryStl(file, count, scale) {
  const batch = 2048, buffer = Buffer.allocUnsafe(50 * batch), values = new Float32Array(9 * count);
  for (let base = 0; base < count; base += batch) {
    const length = Math.min(batch, count - base) * 50;
    if (await readAt(file, buffer, length, 84 + base * 50) !== length) throw invalid('STL has an incomplete triangle');
    for (let offset = 0, i = base * 9; offset < length; offset += 50) {
      for (let j = 12; j < 48; j += 4) values[i++] = coordinate(buffer.readFloatLE(offset + j), scale);
    }
  }
  return values;
}

export async function readStl(path, scale = 1) {
  const file = await open(path, 'r');
  let vertices;
  try {
    const header = Buffer.allocUnsafe(84), { size } = await file.stat();
    const count = await readAt(file, header, 84, 0) === 84 ? header.readUInt32LE(80) : -1;
    vertices = count >= 0 && size === 84 + 50 * count
      ? await binaryStl(file, count, scale) : await asciiStl(file, scale);
  } finally { await file.close(); }
  return stlMesh(vertices);
}

function normal(v, i) {
  const ux = v[i + 3] - v[i], uy = v[i + 4] - v[i + 1], uz = v[i + 5] - v[i + 2];
  const vx = v[i + 6] - v[i], vy = v[i + 7] - v[i + 1], vz = v[i + 8] - v[i + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

// Search adjacent cells too so vertices within tolerance across a cell face weld to the same point.
function welder(v, lo, tol) {
  const head = new Map(), next = new Uint32Array(v.length / 3), nearby = [0, -1, 1], tol2 = tol * tol;
  return (i) => {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    if (!tol) return 0;
    const gx = Math.floor((x - lo[0]) / tol), gy = Math.floor((y - lo[1]) / tol), gz = Math.floor((z - lo[2]) / tol);
    const hx = Math.imul(gx, 73856093), hy = Math.imul(gy, 19349663), hz = Math.imul(gz, 83492791);
    for (const dx of nearby) for (const dy of nearby) for (const dz of nearby) {
      const key = (hx + dx * 73856093) ^ (hy + dy * 19349663) ^ (hz + dz * 83492791);
      for (let id = head.get(key) ?? 0; id; id = next[id - 1]) {
        const j = 3 * (id - 1);
        if ((x - v[j]) ** 2 + (y - v[j + 1]) ** 2 + (z - v[j + 2]) ** 2 <= tol2) return id - 1;
      }
    }
    const id = i / 3, key = hx ^ hy ^ hz;
    next[id] = head.get(key) ?? 0; head.set(key, id + 1);
    return id;
  };
}

function shellTopology(v, lo, tol) {
  const count = v.length / 9, vertexCount = count * 3, weld = welder(v, lo, tol), edges = new Map();
  const first = new Int32Array(vertexCount), uses = new Uint8Array(vertexCount), parents = new Int32Array(count);
  let shells = 0;
  const root = (t) => {
    while (parents[t] >= 0) {
      const parent = parents[t];
      if (parents[parent] >= 0) parents[t] = parents[parent];
      t = parent;
    }
    return t;
  };
  const join = (a, b) => {
    let x = root(a), y = root(b);
    if (x === y) return;
    if (parents[x] > parents[y]) [x, y] = [y, x];
    parents[x] += parents[y]; parents[y] = x; shells--;
  };
  const edge = (a, b, t) => {
    const forward = a < b, key = forward ? a * vertexCount + b : b * vertexCount + a;
    const e = edges.get(key);
    if (e === undefined) {
      const index = edges.size;
      edges.set(key, index); first[index] = forward ? t + 1 : -t - 1; uses[index] = 1;
    } else {
      join(Math.abs(first[e]) - 1, t);
      // 1 means free, 2 means paired in opposite directions, 3 means the same direction, and 4 means non-manifold.
      uses[e] = uses[e] === 1 ? ((first[e] > 0) === forward ? 3 : 2) : 4;
    }
  };

  let degenerate = 0, area = 0, flux = 0, absFlux = 0;
  for (let t = 0; t < count; t++) {
    const i = 9 * t, [nx, ny, nz] = normal(v, i), twiceArea = Math.hypot(nx, ny, nz);
    area += twiceArea / 2;
    // The face normal dotted with a point on its plane gives its signed tetrahedral volume about lo.
    const dV6 = nx * (v[i] - lo[0]) + ny * (v[i + 1] - lo[1]) + nz * (v[i + 2] - lo[2]);
    flux += dV6; absFlux += Math.abs(dV6);
    const a = weld(i), b = weld(i + 3), c = weld(i + 6);
    if (!twiceArea || a === b || b === c || c === a) { degenerate++; continue; }
    parents[t] = -1; shells++;
    edge(a, b, t); edge(b, c, t); edge(c, a, t);
  }
  const tally = [0, 0, 0, 0, 0];
  for (let e = 0; e < edges.size; e++) tally[uses[e]]++;
  return { shells, area, volume: Math.abs(flux) > 8 * Number.EPSILON * absFlux ? Math.abs(flux) / 6 : 0,
    free: tally[1], winding: tally[3], nonManifold: tally[4], degenerate };
}

export function stlMesh(vertices) {
  if (!vertices.length) throw invalid('STL has no triangles');
  if (vertices.length % 9) throw invalid('STL has an incomplete triangle');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i++) {
    const k = i % 3, x = vertices[i];
    lo[k] = Math.min(lo[k], x); hi[k] = Math.max(hi[k], x);
  }
  const diagonal = Math.hypot(...hi.map((h, i) => h - lo[i]));
  const { shells, area, volume, free, winding, nonManifold, degenerate } = shellTopology(vertices, lo, diagonal * 1e-6);
  const problems = [], plural = (n) => n === 1 ? '' : 's';
  if (free) problems.push(`Open surface: ${free} free edge${plural(free)}`);
  if (winding) problems.push(`Inconsistent face orientation: ${winding} edge${plural(winding)}`);
  if (nonManifold) problems.push(`Non-manifold surface: ${nonManifold} edge${plural(nonManifold)}`);
  if (degenerate) problems.push(`${degenerate} degenerate triangle${plural(degenerate)}`);
  if (shells > 1) problems.push(`${shells} separate bodies`);
  if (!volume) problems.push('Zero volume');
  return { vertices, triangles: vertices.length / 9, shells, closed: !(free || winding || nonManifold || degenerate),
    problems, bounds: { lo, hi }, volume, area };
}

function* asciiChunks(v) {
  let chunk = 'solid part\n';
  for (let i = 0; i < v.length; i += 9) {
    const n = normal(v, i), size = Math.hypot(...n) || 1;
    chunk += ` facet normal ${n.map((x) => x / size).join(' ')}\n  outer loop\n`;
    for (let j = i; j < i + 9; j += 3) chunk += `   vertex ${v[j]} ${v[j + 1]} ${v[j + 2]}\n`;
    chunk += '  endloop\n endfacet\n';
    if (chunk.length >= 65536) { yield chunk; chunk = ''; }
  }
  yield chunk + 'endsolid part\n';
}

export const writeStl = (file, vertices) => pipeline(asciiChunks(vertices), fs.createWriteStream(file));

export function prt1(vertices) {
  const buffer = Buffer.allocUnsafe(8 + vertices.byteLength);
  buffer.write('PRT1'); buffer.writeUInt32LE(vertices.length / 9, 4);
  Buffer.from(vertices.buffer, vertices.byteOffset, vertices.byteLength).copy(buffer, 8);
  if (endianness() !== 'LE') buffer.subarray(8).swap32();
  return buffer;
}
