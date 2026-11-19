// Splits the solved duct cases' fin drag by face orientation and shows where the side friction acts.
// `node validation/cfd-general-forces.js [case dir names…]` runs serial OpenFOAM post-processing only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dict } from '../server/cfd/common.js';
import { readField } from '../server/cfd/foamField.js';
import { IMAGE, VOLUME } from '../server/cfd/run.js';

const runs = fileURLToPath(new URL('../cfd/runs/', import.meta.url));
const defaults = ['gduct-ref', 'gduct-ref-fine', 'gduct-4-L2', 'gduct-4-L3'];
const cases = process.argv.length > 2 ? process.argv.slice(2) : defaults;
const length = 100, height = 35, thickness = 1.2, fins = 10, band = 5;
const regions = ['Upstream', 'Downstream', 'Sides', 'Tips', 'Corners'];
const aligned = Math.cos(25 * Math.PI / 180);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const sci = (v) => v.toExponential(6);

// Read the saved fields through a read-only mount. Only the scratch time directory receives the stress field.
const stressDict = dict('forcesDict', `functions
{
    wallShearStress
    {
        type wallShearStress;
        libs (fieldFunctionObjects);
        patches (fins);
        wallTraction true;
        writeFields true;
    }
}
`);
const postProcess = `
. /opt/OpenFOAM/OpenFOAM-develop/etc/bashrc || exit
set -e
ln -s /input/constant /input/system .
mkdir -- "$1"
for field in U p k omega nut phi; do ln -s "/input/$1/$field" "$1/"; done
exec simpleFoam -postProcess -latestTime -dict /work/forcesDict
`;

function wallTraction(dir, time) {
  const work = fs.mkdtempSync(path.join(runs, 'forces-'));
  try {
    fs.writeFileSync(path.join(work, 'forcesDict'), stressDict);
    const run = spawnSync('docker', ['run', '--rm', '--cpus=1', '-v', `${VOLUME}:/opt/OpenFOAM:ro`,
      '-v', `${dir}:/input:ro`, '-v', `${work}:/work`, '-w', '/work', IMAGE, 'bash', '-c', postProcess, 'bash', time],
    { encoding: 'utf8' });
    if (run.error) throw run.error;
    const file = path.join(work, time, 'wallShearStress');
    if (run.status !== 0 || !fs.existsSync(file)) throw new Error(run.stdout + run.stderr);
    return readField(file).patches.fins?.value;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Binary polyMesh lists here are little-endian, with 32-bit labels and 64-bit coordinates.
// A faceCompactList stores two label lists, the face offsets (with a sentinel) and the packed point labels.
function binaryLists(file, cls, widths) {
  const buf = fs.readFileSync(file), head = /FoamFile\s*\{([^}]+)\}/.exec(buf.toString('latin1', 0, 4096));
  if (!head || !/format\s+binary;/.test(head[1]) || !/arch\s+"LSB;label=32;scalar=64";/.test(head[1])
    || !new RegExp(`class\\s+${cls};`).test(head[1])) throw new Error(`Unsupported mesh file: ${file}`);
  let pos = head.index + head[0].length;
  return widths.map((width) => {
    const list = /^(?:\s|\/\/[^\n]*\n)*(\d+)\s*\(/.exec(buf.toString('latin1', pos, pos + 4096));
    if (!list) throw new Error(`Missing binary list in ${file} at byte ${pos}`);
    const n = +list[1], start = pos + list[0].length;
    pos = start + n * width;
    if (buf[pos++] !== 41) throw new Error(`Invalid binary list length in ${file}`);
    return buf.subarray(start, pos - 1);
  });
}

function finMesh(dir) {
  const mesh = path.join(dir, 'constant/polyMesh'), file = (name) => path.join(mesh, name);
  const patch = /^\s*fins\s*\{([^}]+)\}/m.exec(fs.readFileSync(file('boundary'), 'utf8'))?.[1] ?? '';
  const start = +/\bstartFace\s+(\d+);/.exec(patch)?.[1], count = +/\bnFaces\s+(\d+);/.exec(patch)?.[1];
  if (!Number.isInteger(start) || !(count > 0)) throw new Error('Missing fins patch in polyMesh/boundary');
  const [points] = binaryLists(file('points'), 'vectorField', [24]);
  const [offsets, labels] = binaryLists(file('faces'), 'faceCompactList', [4, 4]);
  const [owners] = binaryLists(file('owner'), 'labelList', [4]);
  const offset = (i) => offsets.readInt32LE(4 * i);
  const polygon = (i) => {
    const out = [], end = offset(i + 1);
    for (let j = offset(i); j < end; j++) {
      const k = labels.readInt32LE(4 * j) * 24;
      out.push([points.readDoubleLE(k), points.readDoubleLE(k + 8), points.readDoubleLE(k + 16)]);
    }
    return out;
  };
  return { start, count, polygon, owner: (i) => owners.readInt32LE(4 * i) };
}

// The face order in polyMesh gives the fluid's outward area vector by summing the triangle area vectors.
function areaVector(poly) {
  const [x, y, z] = poly[0], s = [0, 0, 0];
  for (let i = 1; i < poly.length - 1; i++) {
    const [ax, ay, az] = poly[i], [bx, by, bz] = poly[i + 1];
    s[0] += ((ay - y) * (bz - z) - (az - z) * (by - y)) / 2;
    s[1] += ((az - z) * (bx - x) - (ax - x) * (bz - z)) / 2;
    s[2] += ((ax - x) * (by - y) - (ay - y) * (bx - x)) / 2;
  }
  return s;
}

// Clip the side polygon projected onto x-z at each band edge and use the overlapping area fraction.
function clip(poly, axis, edge, sign) {
  const other = 1 - axis, out = [];
  let a = poly.at(-1), da = sign * (a[axis] - edge);
  for (const b of poly) {
    const db = sign * (b[axis] - edge);
    if ((da < 0) !== (db < 0)) {
      const q = [];
      q[axis] = edge;
      q[other] = a[other] + (b[other] - a[other]) * da / (da - db);
      out.push(q);
    }
    if (db >= 0) out.push(b);
    a = b; da = db;
  }
  return out;
}

function addBands(bins, poly, axis, projectedArea, force) {
  const coords = poly.map((p) => p[axis]), step = band * 1e-3;
  const index = (v) => Math.min(bins.length - 1, Math.max(0, Math.floor(v / step)));
  const first = index(Math.min(...coords)), last = index(Math.max(...coords));
  if (first === last) { bins[first] += force; return; }
  for (let i = first; i <= last; i++) {
    const lower = i === first ? poly : clip(poly, axis, i * step, 1);
    const part = i === last || !lower.length ? lower : clip(lower, axis, (i + 1) * step, -1);
    if (part.length < 3) continue;
    const [x, z] = part[0];
    let twice = 0;
    for (let j = 1; j < part.length - 1; j++) {
      const [ax, az] = part[j], [bx, bz] = part[j + 1];
      twice += (ax - x) * (bz - z) - (az - z) * (bx - x);
    }
    bins[i] += force * Math.abs(twice / 2) / projectedArea;
  }
}

function integrate(dir, time, rho, pRef) {
  const mesh = finMesh(dir), p = readField(path.join(dir, time, 'p'));
  const patch = p.patches.fins, field = patch?.value;
  if (patch?.type !== 'zeroGradient' && typeof field !== 'number' && field?.length !== mesh.count) {
    throw new Error('Missing or unsupported pressure on fins');
  }
  const traction = wallTraction(dir, time);
  if (traction?.length !== 3 * mesh.count) throw new Error('Missing or incorrectly sized wallShearStress on fins');
  const rows = regions.map(() => ({ n: 0, area: 0, pressure: 0, viscous: 0, pArea: 0, shearArea: 0 }));
  const xBins = Array(length / band).fill(0), zBins = Array(height / band).fill(0);
  for (let i = 0; i < mesh.count; i++) {
    const face = mesh.start + i, poly = mesh.polygon(face), [sx, sy, sz] = areaVector(poly);
    const area = Math.hypot(sx, sy, sz);
    if (!(area > 0)) throw new Error(`Invalid area on fin face ${face}`);
    const nx = sx / area, ny = sy / area, nz = sz / area;
    const side = Math.abs(ny) >= aligned, tip = Math.abs(nz) >= aligned;
    const row = rows[nx >= aligned ? 0 : nx <= -aligned ? 1 : side ? 2 : tip ? 3 : 4];
    // zeroGradient pressure is the owner cell's p. OpenFOAM's wall traction uses the inward normal.
    const pFace = patch.type === 'zeroGradient'
      ? (typeof p.internal === 'number' ? p.internal : p.internal[mesh.owner(face)])
      : (typeof field === 'number' ? field : field[i]);
    const tx = traction[3 * i], ty = traction[3 * i + 1], tz = traction[3 * i + 2];
    const normal = tx * nx + ty * ny + tz * nz;
    const viscous = -rho * tx * area;
    row.n++;
    row.area += area;
    row.pressure += (rho * pFace - pRef) * sx;
    row.viscous += viscous;
    row.pArea += pFace * area;
    row.shearArea += rho * area * Math.hypot(tx - normal * nx, ty - normal * ny, tz - normal * nz);
    if (side) {
      const xz = poly.map(([x, , z]) => [x, z]);
      addBands(xBins, xz, 0, Math.abs(sy), viscous);
      addBands(zBins, xz, 1, Math.abs(sy), viscous);
    }
  }
  return { rows, xBins, zBins };
}

// The function object writes every ten steps; use its latest sample at or before the saved fields.
function recordedForce(dir, time) {
  const root = path.join(dir, 'postProcessing/sinkForce'), samples = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name, 'force.dat');
    if (!entry.isDirectory() || !fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const r = t.replace(/[()]/g, ' ').trim().split(/\s+/).map(Number);
      if (r.length >= 10 && [r[0], r[1], r[4], r[7]].every(Number.isFinite) && r[0] <= +time) samples.push(r);
    }
  }
  const last = samples.sort((a, b) => b[0] - a[0])[0];
  if (!last) throw new Error(`No sinkForce sample at or before time ${time}`);
  return { time: last[0], forces: [last[4], last[7], last[1]] };
}

function report(name) {
  if (!/^[\w-][\w.-]*$/.test(name)) throw new Error(`Expected a case directory name under cfd/runs: ${name}`);
  const dir = path.join(runs, name);
  const time = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()
    && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(e.name)).map((e) => e.name).sort((a, b) => +b - +a)[0];
  if (!time) throw new Error('No saved time directory');
  const control = fs.readFileSync(path.join(dir, 'system/controlDict'), 'utf8');
  const sink = /\bsinkForce\s*\{([^}]+)\}/.exec(control)?.[1] ?? '';
  const rho = +/\brhoInf\s+([^;\s]+)/.exec(sink)?.[1], pRef = +(/\bpRef\s+([^;\s]+)/.exec(sink)?.[1] ?? 0);
  if (!(rho > 0) || !Number.isFinite(rho) || !Number.isFinite(pRef)) {
    throw new Error('Invalid sinkForce rhoInf or pRef');
  }
  const ref = recordedForce(dir, time), { rows, xBins, zBins } = integrate(dir, time, rho, pRef);
  const pressure = sum(rows.map((r) => r.pressure)), viscous = sum(rows.map((r) => r.viscous));
  const totals = [pressure, viscous, pressure + viscous];
  const errors = totals.map((v, i) => Math.abs(v - ref.forces[i]) / Math.max(Math.abs(ref.forces[i]), 1e-12));
  const percent = errors.map((e) => `${(100 * e).toFixed(5)}%`).join(' / ');
  const check = `Check (pressure / viscous / total, N): ${totals.map(sci).join(' / ')} vs `
    + `${ref.forces.map(sci).join(' / ')} at t=${ref.time} (relative errors ${percent})`;
  if (errors.some((e) => !Number.isFinite(e) || e > 0.01)) throw new Error(check);
  const sideForce = rows[2].viscous;
  if ([xBins, zBins].some((b) => Math.abs(sum(b) - sideForce) > 1e-9)) {
    throw new Error('Side profiles do not sum to side drag');
  }

  console.log(`\n${name} (fields at t=${time})`);
  console.log('| Region | Area (mm²) | Faces | Pressure x (N) | Viscous x (N) | Total x (N) |'
    + ' Mean shear magnitude (Pa) | Mean p (m²/s²) |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const [i, r] of rows.entries()) {
    const shear = (i === 2 || i === 3) && r.area ? sci(r.shearArea / r.area) : '—';
    const p = i < 2 && r.area ? sci(r.pArea / r.area) : '—';
    console.log(`| ${regions[i]} | ${(r.area * 1e6).toFixed(3)} | ${r.n} | ${sci(r.pressure)} | ${sci(r.viscous)} | `
      + `${sci(r.pressure + r.viscous)} | ${shear} | ${p} |`);
  }
  console.log(check);
  console.log('\n| Band (mm) | Side viscous x-force by x (N) | Side viscous x-force by z (N) |');
  console.log('|---|---:|---:|');
  for (const [i, f] of xBins.entries()) {
    console.log(`| ${i * band}–${(i + 1) * band} | ${sci(f)} | ${i < zBins.length ? sci(zBins[i]) : '—'} |`);
  }
}

console.log('Fluid outward normals (within 25°): upstream +x, downstream −x, sides ±y, tips ±z. Others are corners.');
console.log('Side profiles split faces by projected area and include snap excursions in the first and last bands.');
console.log(`Exact area per fin (mm²): ${thickness * height} per end, ${length * height} per side, `
  + `${thickness * length} tip.`);
console.log(`Exact half-domain area (mm², ${fins} fins): ${fins * thickness * height} per end, `
  + `${2 * fins * length * height} sides, ${fins * thickness * length} tips.`);
for (const name of cases) {
  try { report(name); } catch (error) { console.error(`${name}: ${error.message}`); process.exitCode = 1; }
}
