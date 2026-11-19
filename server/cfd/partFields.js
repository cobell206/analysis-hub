// Turns a finished conjugate CAD case into the solid surface, duct voxel grid and streamlines for the browser.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { K0 } from './common.js';
import { parseFoam, readField } from './foamField.js';
import { readBoundaryMesh, readMeshPatches, readMeshPoints } from './foamMesh.js';
import { caseMount, IMAGE, VOLUME } from './run.js';
import { encodeStreamlines, traceStreamlines } from './streamlines.js';

const MAX_VOXELS = 2500000;
const LOCK_SCRIPT = '/private/tmp/claude-501/-Users-colinbell-Documents-Programming/d4d2cf46-ee53-4d89-856b-f535248a9c46/scratchpad/one.sh';
const LOCK_DIR = fileURLToPath(new URL('../../cfd/runs/.docker-lock', import.meta.url));
const MM = 1000;

function runSampling(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const append = (chunk) => { log = (log + chunk).slice(-8000); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`OpenFOAM field sampling failed (${signal ?? code}).\n${log.trim()}`));
    });
  });
}

async function sampleCells(dir) {
  const at = caseMount(dir);
  const script = '. /opt/OpenFOAM/OpenFOAM-develop/etc/bashrc && '
    + ['fluid', 'solid'].map((region) => `postProcess -region ${region} -latestTime -funcs '(writeCellCentres writeCellVolumes)'`).join(' && ');
  const args = ['run', '--rm', '--cpus=1', ...at.args, '-v', `${VOLUME}:/opt/OpenFOAM:ro`, '-w', at.cwd, IMAGE, 'bash', '-c', script];
  if (fs.existsSync(LOCK_SCRIPT) && !process.env.CFD_RUNS_VOLUME) {
    await runSampling(LOCK_SCRIPT, ['docker', ...args]);
    return;
  }
  // The deployed server uses the same directory lock on its mounted runs volume.
  for (;;) {
    try { await fs.promises.mkdir(LOCK_DIR); break; }
    catch (error) { if (error.code !== 'EEXIST') throw error; await setTimeout(5000); }
  }
  try { await runSampling('docker', args); }
  finally { await fs.promises.rmdir(LOCK_DIR); }
}

function latestTime(dir) {
  const names = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(e.name) && +e.name > 0)
    .map((e) => e.name).sort((a, b) => +b - +a);
  if (!names.length) throw new Error(`The case wrote no result time in ${dir}.`);
  return names[0];
}

function bounds(points) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) for (let a = 0; a < 3; a++) {
    const p = points[i + a] * MM;
    lo[a] = Math.min(lo[a], p); hi[a] = Math.max(hi[a], p);
  }
  return { lo, hi };
}

export function volumeGrid(box, surfaceCell) {
  const lengths = box.hi.map((p, a) => p - box.lo[a]);
  if (!(surfaceCell > 0) || !Number.isFinite(surfaceCell) || lengths.some((l) => !(l > 0) || !Number.isFinite(l))) {
    throw new Error('The view needs a positive duct box and surface cell size.');
  }
  const dimensions = (spacing) => lengths.map((l) => Math.max(1, Math.ceil(l / spacing)));
  const count = (spacing) => dimensions(spacing).reduce((n, d) => n * d, 1);
  let spacing = surfaceCell;
  if (count(spacing) > MAX_VOXELS) {
    let lo = spacing, hi = Math.max(...lengths);
    while (hi - lo > hi * 1e-12) {
      const mid = (lo + hi) / 2;
      if (count(mid) > MAX_VOXELS) lo = mid;
      else hi = mid;
    }
    spacing = hi;
  }
  const dims = dimensions(spacing);
  const origin = box.lo.map((p, a) => p + (lengths[a] - (dims[a] - 1) * spacing) / 2);
  return { dims, origin, spacing };
}

// A separable squared Euclidean distance transform. Each line's lower envelope of parabolas records
// the nearest occupied voxel, including across diagonals, with only two arrays the size of the grid.
function nearestFilled(dims, weight, solid) {
  const n = weight.length, distance = new Float64Array(n), nearest = new Int32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (weight[i] || solid[i]) { nearest[i] = i; count++; }
    else { nearest[i] = -1; distance[i] = Infinity; }
  }
  if (count === n) return null;
  if (!count) throw new Error('No cells cover the voxel grid.');
  const [nx, ny] = dims, strides = [1, nx, nx * ny], length = Math.max(...dims);
  const sites = new Int32Array(length), sources = new Int32Array(length);
  const costs = new Float64Array(length), crosses = new Float64Array(length);
  for (let axis = 0; axis < 3; axis++) {
    const stride = strides[axis], size = dims[axis], block = stride * size;
    if (size === 1) continue;
    for (let i = 0; i < n; i += block) for (let j = 0; j < stride; j++) {
      const base = i + j;
      let end = -1;
      for (let q = 0, k = base; q < size; q++, k += stride) {
        const cost = distance[k];
        if (cost === Infinity) continue;
        let cross = -Infinity;
        while (end >= 0) {
          const p = sites[end];
          cross = (q + p) / 2 + (cost - costs[end]) / (2 * (q - p));
          if (cross > crosses[end]) break;
          end--;
        }
        end++;
        sites[end] = q; sources[end] = nearest[k]; costs[end] = cost;
        crosses[end] = end === 0 ? -Infinity : cross;
      }
      if (end < 0) continue;
      for (let q = 0, k = base, site = 0; q < size; q++, k += stride) {
        while (site < end && crosses[site + 1] < q) site++;
        distance[k] = costs[site] + (q - sites[site]) ** 2;
        nearest[k] = sources[site];
      }
    }
  }
  return nearest;
}

// C and V come from OpenFOAM in metres and cubic metres. Field arrays use the original cell ordering.
export function splatVolume(grid, fluid, solidCells, outlet) {
  const { dims, origin, spacing } = grid, [nx, ny, nz] = dims, n = nx * ny * nz;
  const [ox, oy, oz] = origin, U = new Float32Array(3 * n), T = new Float32Array(n), p = new Float32Array(n);
  const solid = new Uint8Array(n), weight = new Float32Array(n), solidWeight = new Float32Array(n);
  const solidT = new Float32Array(n), scale = MM / spacing;
  const splat = (cells, w, temperature, air) => {
    const { C, V, T, U: velocity, p: pressure } = cells;
    for (let c = 0, ci = 0; c < V.length; c++, ci += 3) {
      const v = V[c], half = Math.cbrt(v) * scale / 2 + 1e-9;
      const x = (C[ci] * MM - ox) / spacing, y = (C[ci + 1] * MM - oy) / spacing, z = (C[ci + 2] * MM - oz) / spacing;
      const x0 = Math.max(0, Math.ceil(x - half)), x1 = Math.min(nx - 1, Math.floor(x + half));
      const y0 = Math.max(0, Math.ceil(y - half)), y1 = Math.min(ny - 1, Math.floor(y + half));
      const z0 = Math.max(0, Math.ceil(z - half)), z1 = Math.min(nz - 1, Math.floor(z + half));
      const t = (T[c] - K0) * v;
      const ux = air ? velocity[ci] * v : 0, uy = air ? velocity[ci + 1] * v : 0, uz = air ? velocity[ci + 2] * v : 0;
      const pv = air ? (pressure[c] - outlet) * v : 0;
      for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) {
        const base = nx * (j + ny * k);
        for (let i = base + x0; i <= base + x1; i++) {
          w[i] += v; temperature[i] += t;
          if (air) { U[3 * i] += ux; U[3 * i + 1] += uy; U[3 * i + 2] += uz; p[i] += pv; }
        }
      }
    }
  };
  splat(fluid, weight, T, true);
  splat(solidCells, solidWeight, solidT, false);
  // A solid hit wins where the volume-equivalent cubes from the two regions overlap.
  for (let i = 0; i < n; i++) {
    if (solidWeight[i]) {
      solid[i] = 255; T[i] = solidT[i] / solidWeight[i];
      U[3 * i] = 0; U[3 * i + 1] = 0; U[3 * i + 2] = 0; p[i] = 0;
    } else if (weight[i]) {
      const w = weight[i];
      T[i] /= w; p[i] /= w;
      U[3 * i] /= w; U[3 * i + 1] /= w; U[3 * i + 2] /= w;
    }
  }
  // The nearest occupied voxel supplies both the material and the fields where neither splat hit.
  const nearest = nearestFilled(dims, weight, solid);
  if (nearest) for (let i = 0; i < n; i++) {
    if (weight[i] || solid[i]) continue;
    const j = nearest[i];
    T[i] = T[j]; p[i] = p[j]; solid[i] = solid[j];
    U[3 * i] = U[3 * j]; U[3 * i + 1] = U[3 * j + 1]; U[3 * i + 2] = U[3 * j + 2];
  }
  return { ...grid, U, T, p, solid };
}

const f32 = new Float32Array(1), bits32 = new Uint32Array(f32.buffer);
export function floatToHalf(value) {
  f32[0] = value;
  const bits = bits32[0], sign = (bits >>> 16) & 0x8000, exponent = (bits >>> 23) & 255, mantissa = bits & 0x7fffff;
  if (exponent === 255) return sign | (mantissa ? 0x7e00 : 0x7c00);
  if (exponent < 102) return sign;
  if (exponent > 142) return sign | 0x7c00;
  const subnormal = exponent < 113, shift = subnormal ? 126 - exponent : 13;
  const significand = mantissa + (subnormal ? 0x800000 : 0);
  const rounded = (significand + (1 << (shift - 1)) - 1 + ((significand >>> shift) & 1)) >>> shift;
  return sign | ((subnormal ? 0 : (exponent - 112) << 10) + rounded);
}

function values(field, n, name, width = 1) {
  if (ArrayBuffer.isView(field) && field.length === n * width) return field;
  if (width === 1 && Number.isFinite(field)) return new Float64Array(n).fill(field);
  if (width === 3 && Array.isArray(field) && field.length === 3 && field.every(Number.isFinite)) {
    const expanded = new Float64Array(n * width);
    for (let i = 0; i < expanded.length; i += 3) expanded.set(field, i);
    return expanded;
  }
  throw new Error(`Invalid ${name} field for ${n} OpenFOAM cells.`);
}

function readRegion(dir, T) {
  const C = readField(path.join(dir, 'C')).internal, V = readField(path.join(dir, 'V')).internal;
  const n = ArrayBuffer.isView(C) ? C.length / 3 : V?.length ?? 1;
  return { C: values(C, n, 'C', 3), V: values(V, n, 'V'), T: values(T.internal, n, 'T') };
}

function faceValues(T, patch, mesh) {
  const value = T.patches[patch.name]?.value;
  if (Number.isFinite(value)) return () => value;
  if (value?.length === patch.count) return (i) => value[i];
  if (value !== undefined) throw new Error(`Invalid field length on OpenFOAM patch ${patch.name}.`);
  if (Number.isFinite(T.internal)) return () => T.internal;
  return (i) => T.internal[mesh.faceOwner(patch.start + i)];
}

export function patchMean(field, mesh, patch) {
  const { points, faceOffset, facePoint } = mesh, at = faceValues(field, patch, mesh);
  let sum = 0, area = 0;
  for (let i = 0; i < patch.count; i++) {
    const f = patch.start + i, start = faceOffset(f), end = faceOffset(f + 1), a = 3 * facePoint(start);
    const ax = points[a], ay = points[a + 1], az = points[a + 2];
    let x = 0, y = 0, z = 0;
    for (let j = start + 1; j + 1 < end; j++) {
      const b = 3 * facePoint(j), c = 3 * facePoint(j + 1);
      const bx = points[b] - ax, by = points[b + 1] - ay, bz = points[b + 2] - az;
      const cx = points[c] - ax, cy = points[c + 1] - ay, cz = points[c + 2] - az;
      x += by * cz - bz * cy; y += bz * cx - bx * cz; z += bx * cy - by * cx;
    }
    const twiceArea = Math.hypot(x, y, z);
    sum += twiceArea * at(i); area += twiceArea;
  }
  return sum / area;
}

function pressureField(dir, fluidDir) {
  const p = path.join(fluidDir, 'p');
  if (fs.existsSync(p)) return readField(p);
  const g = parseFoam(fs.readFileSync(path.join(dir, 'constant/g'))).value?.[0];
  if (!Array.isArray(g) || g.length !== 3 || !g.every((v) => v === 0)) {
    throw new Error('Static p is required when gravity is nonzero.');
  }
  return readField(path.join(fluidDir, 'p_rgh'));
}

function readVolume(dir, fluidDir, fluidMesh, solidCells, box, surfaceCell) {
  const fluid = readRegion(fluidDir, readField(path.join(fluidDir, 'T')));
  const pressure = pressureField(dir, fluidDir), patches = readMeshPatches(fluidMesh);
  const outlet = patches.find((p) => p.name === 'outlet' && p.count);
  if (!outlet) throw new Error('The fluid mesh has no outlet faces.');
  const uniform = pressure.patches.outlet?.value;
  const mean = Number.isFinite(uniform) ? uniform : patchMean(pressure, readBoundaryMesh(fluidMesh, undefined, patches), outlet);
  if (!Number.isFinite(mean)) throw new Error('Could not calculate the outlet pressure.');
  fluid.p = values(pressure.internal, fluid.V.length, 'p');
  fluid.U = values(readField(path.join(fluidDir, 'U')).internal, fluid.V.length, 'U', 3);
  return splatVolume(volumeGrid(box, surfaceCell), fluid, solidCells, mean);
}

export function buildSurface(mesh, field) {
  const { points, patches, faceOffset, facePoint } = mesh;
  const n = points.length / 3, remap = new Int32Array(n).fill(-1);
  const sums = new Float64Array(n), counts = new Uint32Array(n);
  let vertices = 0, triangles = 0;
  for (const { start, count } of patches) {
    if (count) triangles += faceOffset(start + count) - faceOffset(start) - 2 * count;
  }
  const indices = new Uint32Array(3 * triangles);
  let k = 0;
  for (const patch of patches) {
    const at = faceValues(field, patch, mesh);
    for (let i = 0; i < patch.count; i++) {
      const f = patch.start + i, start = faceOffset(f), end = faceOffset(f + 1), t = at(i);
      for (let j = start; j < end; j++) {
        const p = facePoint(j);
        if (remap[p] < 0) remap[p] = vertices++;
        sums[p] += t; counts[p]++;
      }
      for (let j = start + 1; j + 1 < end; j++) {
        indices[k++] = remap[facePoint(start)]; indices[k++] = remap[facePoint(j)]; indices[k++] = remap[facePoint(j + 1)];
      }
    }
  }
  if (!vertices || !triangles) throw new Error('The solid mesh has no boundary triangles.');
  const positions = new Float32Array(3 * vertices), T = new Float32Array(vertices);
  for (let p = 0; p < n; p++) {
    const i = remap[p];
    if (i < 0) continue;
    for (let a = 0; a < 3; a++) positions[3 * i + a] = points[3 * p + a] * MM;
    T[i] = sums[p] / counts[p] - K0;
  }
  return { positions, indices, T };
}

function encodeSurface({ positions, indices, T }) {
  const vertices = T.length, triangles = indices.length / 3, data = Buffer.allocUnsafe(12 + 16 * vertices + 12 * triangles);
  data.write('SRF1'); data.writeUInt32LE(vertices, 4); data.writeUInt32LE(triangles, 8);
  let offset = 12, min = Infinity, max = -Infinity, hottest = 0;
  for (const p of positions) { data.writeFloatLE(p, offset); offset += 4; }
  for (const i of indices) { data.writeUInt32LE(i, offset); offset += 4; }
  for (let i = 0; i < vertices; i++, offset += 4) {
    const t = T[i];
    data.writeFloatLE(t, offset);
    min = Math.min(min, t);
    if (t > max) { max = t; hottest = i; }
  }
  const at = Array.from(positions.subarray(3 * hottest, 3 * hottest + 3));
  return { data, stats: { vertices, triangles, T: { min, max }, hottest: { at, T: max } } };
}

function encodeVolume({ dims, origin, spacing, U, T, p, solid }, Tin) {
  const n = T.length, end = 16 + 11 * n, data = Buffer.alloc(Math.ceil(end / 4) * 4);
  data.write('VOL1');
  for (let i = 0; i < 3; i++) data.writeUInt32LE(dims[i], 4 + 4 * i);
  let TMin = Infinity, TMax = -Infinity, pMin = Infinity, pMax = -Infinity, speed2 = 0;
  for (let i = 0, j = 0, at = 16; i < n; i++, j += 3, at += 8) {
    const x = U[j], y = U[j + 1], z = U[j + 2], t = T[i], pressure = p[i];
    data.writeUInt16LE(floatToHalf(x), at); data.writeUInt16LE(floatToHalf(y), at + 2);
    data.writeUInt16LE(floatToHalf(z), at + 4); data.writeUInt16LE(floatToHalf(t - Tin), at + 6);
    data.writeUInt16LE(floatToHalf(pressure), 16 + 8 * n + 2 * i);
    TMin = Math.min(TMin, t); TMax = Math.max(TMax, t);
    pMin = Math.min(pMin, pressure); pMax = Math.max(pMax, pressure);
    speed2 = Math.max(speed2, x * x + y * y + z * z);
  }
  data.set(solid, 16 + 10 * n);
  return { data, stats: { dims, origin, spacing, speed: { max: Math.sqrt(speed2) },
    T: { min: TMin, max: TMax }, p: { min: pMin, max: pMax } } };
}

function buildStreamlines(volume, box) {
  const data = encodeStreamlines(traceStreamlines(volume, { box, count: 300 }).lines);
  const lines = data.readUInt32LE(4), points = data.readUInt32LE(8);
  const times = 16 + 4 * lines + 12 * points, speeds = times + 4 * points;
  let time = 0, speed = 0;
  for (let i = 0; i < points; i++) {
    time = Math.max(time, data.readFloatLE(times + 4 * i));
    speed = Math.max(speed, data.readFloatLE(speeds + 4 * i));
  }
  return { data, stats: { lines, points, time: { max: time }, speed: { max: speed } } };
}

export async function writePartView(dir, meta, { onStage } = {}) {
  const time = latestTime(dir);
  onStage?.('sampling');
  await sampleCells(dir);
  const fluidDir = path.join(dir, time, 'fluid'), solidDir = path.join(dir, time, 'solid');
  const fluidMesh = path.join(dir, 'constant/fluid/polyMesh'), solidMesh = path.join(dir, 'constant/solid/polyMesh');
  const { Tin, U, mount, heatIn: W } = meta;
  const box = meta.box ?? bounds(readMeshPoints(fluidMesh));
  const surfaceCell = meta.surfaceCell ?? Math.min(...String(meta.size).split('x').map(Number)) / 2 ** meta.level;
  const field = readField(path.join(solidDir, 'T'));

  onStage?.('volume');
  const volume = readVolume(dir, fluidDir, fluidMesh, readRegion(solidDir, field), box, surfaceCell);
  const voxelFile = encodeVolume(volume, Tin);
  onStage?.('surface');
  const surface = encodeSurface(buildSurface(readBoundaryMesh(solidMesh), field));
  onStage?.('streamlines');
  const streamlines = buildStreamlines(volume, box);

  const view = { version: 1, Tin, U, W, mount, box, surface: surface.stats, volume: voxelFile.stats, streamlines: streamlines.stats };
  const out = path.join(dir, 'view');
  fs.mkdirSync(out, { recursive: true });
  const stage = fs.mkdtempSync(path.join(out, '.write-'));
  try {
    const files = [['surface.bin', surface.data], ['volume.bin', voxelFile.data],
      ['streamlines.bin', streamlines.data], ['view.json', JSON.stringify(view) + '\n']];
    for (const [name, data] of files) fs.writeFileSync(path.join(stage, name), data);
    for (const [name] of files) fs.renameSync(path.join(stage, name), path.join(out, name));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return view;
}
