// Integrates the saved pin-channel fields to locate pressure drag, wall friction and heat transfer.
// Run with node validation/cfd-general-pins-drag.js <run dir> [...].
import fs from 'node:fs';
import path from 'node:path';
import { K0 } from '../server/cfd/common.js';
import { readField } from '../server/cfd/foamField.js';

const mm = 1e-3, pitch = 10 * mm, width = 5 * mm, baseZ = 6 * mm, midZ = 23.5 * mm, inletU = 3;
const rowCount = 10, angleStep = 10, midRows = [4, 5], heatIn = 60 / (100 * mm) ** 2 * 100 * mm * width;
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];

function meshList(file) {
  const buf = fs.readFileSync(file), head = /FoamFile\s*\{([^}]+)\}/.exec(buf.toString('latin1', 0, 4096));
  if (!head) throw new Error(`Missing mesh header in ${file}`);
  const binary = /format\s+binary;/.test(head[1]);
  if (binary && !/arch\s+"LSB;label=32;scalar=64";/.test(head[1])) throw new Error(`Unsupported mesh arch in ${file}`);
  let pos = head.index + head[0].length;
  const list = (ArrayType) => {
    const start = /^(?:\s|\/\/[^\n]*\n)*(\d+)\s*\(/.exec(buf.toString('latin1', pos, pos + 4096));
    if (!start) throw new Error(`Missing mesh list in ${file} at byte ${pos}`);
    pos += start[0].length;
    const count = +start[1];
    if (!binary) return [count, buf.toString('ascii', pos, buf.lastIndexOf(41))];
    const n = count * (ArrayType === Float64Array ? 3 : 1), out = new ArrayType(n);
    const read = ArrayType === Float64Array ? buf.readDoubleLE : buf.readInt32LE;
    for (let i = 0; i < n; i++, pos += ArrayType.BYTES_PER_ELEMENT) out[i] = read.call(buf, pos);
    if (buf[pos++] !== 41) throw new Error(`Invalid binary list length in ${file}`);
    return out;
  };
  return { binary, list };
}

function meshValues(file, ArrayType, stride = 1) {
  const { binary, list } = meshList(file), data = list(ArrayType);
  if (binary) return data;
  const [count, body] = data, values = new ArrayType(count * stride);
  let i = 0;
  for (const m of body.matchAll(/[^\s()]+/g)) values[i++] = +m[0];
  if (i !== values.length) throw new Error(`Invalid ASCII list length in ${file}`);
  return values;
}

function readMesh(dir) {
  const file = (n) => path.join(dir, 'constant/fluid/polyMesh', n);
  const boundary = fs.readFileSync(file('boundary'), 'utf8'), patches = {};
  for (const [, name, size, start] of boundary.matchAll(/^\s*(\w+)\s*\{[^}]*?nFaces\s+(\d+);\s*startFace\s+(\d+);/gm)) {
    patches[name] = { size: +size, start: +start };
  }
  const points = meshValues(file('points'), Float64Array, 3);
  const owners = meshValues(file('owner'), Int32Array), neighbours = meshValues(file('neighbour'), Int32Array);
  const { binary, list } = meshList(file('faces'));
  let offsets, labels;
  if (binary) {
    offsets = list(Int32Array);
    labels = list(Int32Array);
  } else {
    const [count, body] = list(Int32Array);
    offsets = new Int32Array(count + 1);
    labels = new Int32Array(Math.ceil(body.length / 2));
    let f = 0, k = 0;
    for (const [, n, ids] of body.matchAll(/(\d+)\s*\(([^)]*)\)/g)) {
      offsets[f++] = k;
      const start = k;
      for (const m of ids.matchAll(/\d+/g)) labels[k++] = +m[0];
      if (k - start !== +n) throw new Error(`Invalid point count in face ${f - 1}`);
    }
    offsets[f] = k;
    if (f !== count) throw new Error('Invalid ASCII face list length');
    labels = labels.subarray(0, k);
  }
  if (offsets.length !== owners.length + 1 || offsets.at(-1) !== labels.length) throw new Error('Invalid face addressing');
  return { patches, owners, neighbours, offsets, labels, points };
}

function polygon(mesh, f) {
  const poly = [];
  for (let j = mesh.offsets[f]; j < mesh.offsets[f + 1]; j++) {
    const i = 3 * mesh.labels[j], p = mesh.points;
    poly.push([p[i], p[i + 1], p[i + 2]]);
  }
  return poly;
}

// Use the oriented area and area-weighted centre of the triangles about the mean vertex position.
function faceGeometry(poly) {
  const avg = poly[0].map((_, i) => sum(poly, (p) => p[i]) / poly.length);
  const centre = [0, 0, 0], s = [0, 0, 0];
  let weight = 0, a = poly.at(-1);
  for (const b of poly) {
    const v = cross(sub(a, avg), sub(b, avg)), w = Math.hypot(...v);
    for (let j = 0; j < 3; j++) {
      s[j] += v[j] / 2;
      centre[j] += w * (a[j] + b[j] + avg[j]);
    }
    weight += w;
    a = b;
  }
  return { s, centre: centre.map((v) => v / (3 * weight)), area: Math.hypot(...s) };
}

const scalar = (field, i) => typeof field === 'number' ? field : field[i];
const component = (field, i, j) => field.length === 3 ? field[j] : field[3 * i + j];
const vector = (field, i) => [field[3 * i], field[3 * i + 1], field[3 * i + 2]];
const boundaryValue = (field, patch) => {
  const bc = field.patches[patch];
  if (bc?.type === 'noSlip') return [0, 0, 0];
  if (bc?.value === undefined) throw new Error(`Missing boundary value on ${patch}`);
  return bc.value;
};

function cellCentres(dir, time, mesh, count) {
  for (const t of [time, '0']) {
    const file = path.join(dir, t, 'fluid/C');
    if (fs.existsSync(file)) {
      const c = readField(file).internal;
      if (c.length === 3 * count) return c;
    }
  }
  // Use a first estimate from the face centres, then volume-weight the pyramids based at each face.
  const { owners, neighbours } = mesh, faces = new Float64Array(6 * owners.length);
  const estimate = new Float64Array(3 * count), nFaces = new Int32Array(count);
  for (let f = 0; f < owners.length; f++) {
    const { s, centre } = faceGeometry(polygon(mesh, f));
    faces.set(centre, 6 * f);
    faces.set(s, 6 * f + 3);
    for (const c of [owners[f], neighbours[f]]) {
      if (c === undefined) continue;
      for (let j = 0; j < 3; j++) estimate[3 * c + j] += centre[j];
      nFaces[c]++;
    }
  }
  for (let i = 0; i < estimate.length; i++) estimate[i] /= nFaces[Math.floor(i / 3)];
  const centres = new Float64Array(estimate.length), volumes = new Float64Array(count);
  for (let f = 0; f < owners.length; f++) {
    for (const [c, sign] of [[owners[f], 1], [neighbours[f], -1]]) {
      if (c === undefined) continue;
      let volume3 = 0;
      for (let j = 0; j < 3; j++) volume3 += faces[6 * f + 3 + j] * (faces[6 * f + j] - estimate[3 * c + j]);
      volume3 *= sign;
      volumes[c] += volume3;
      for (let j = 0; j < 3; j++) centres[3 * c + j] += volume3 * (3 * faces[6 * f + j] + estimate[3 * c + j]) / 4;
    }
  }
  for (let i = 0; i < centres.length; i++) centres[i] /= volumes[Math.floor(i / 3)];
  return centres;
}

function patchFaces(mesh, name) {
  const p = mesh.patches[name];
  if (!p?.size) throw new Error(`Missing or empty fluid patch ${name}`);
  return Array.from({ length: p.size }, (_, i) => {
    const f = p.start + i, poly = polygon(mesh, f);
    return { poly, ...faceGeometry(poly), cell: mesh.owners[f] };
  });
}

function flowEnd(faces, p, rho, u, phi, t, cp, pOut) {
  const out = { pressure: 0, momentum: 0, heat: 0, mass: 0, area: 0, rhoArea: 0 };
  for (const [i, { s, area }] of faces.entries()) {
    const flux = scalar(phi, i);
    out.pressure -= (scalar(p, i) - pOut) * s[0];
    out.momentum += flux * component(u, i, 0);
    out.heat += flux * cp * (scalar(t, i) - 298.15);
    out.mass += flux;
    out.area += area;
    out.rhoArea += area * scalar(rho, i);
  }
  return out;
}

// The SIMPLE velocity correction reconstructs the pressure gradient from the face-normal gradients.
// Its volume integral can differ from the surface pressure force, especially on non-orthogonal cells.
function reconstructedPressure(mesh, cells, p, pOut) {
  const { owners, neighbours, patches } = mesh, internal = neighbours.length, count = cells.length / 3;
  const boundary = new Float64Array(owners.length - internal);
  for (const [name, { start, size }] of Object.entries(patches)) {
    const v = p.patches[name].value;
    for (let i = 0; i < size; i++) {
      boundary[start + i - internal] = (v === undefined ? p.internal[owners[start + i]] : scalar(v, i)) - pOut;
    }
  }
  const value = (c) => p.internal[c] - pOut;
  const geometry = new Float64Array(8 * owners.length), vol = new Float64Array(count);
  const grad = new Float64Array(3 * count), min = p.internal.slice(), max = p.internal.slice();
  for (let f = 0; f < owners.length; f++) {
    const o = owners[f], nb = neighbours[f], { s, centre, area } = faceGeometry(polygon(mesh, f));
    const dO = sub(centre, vector(cells, o)), dN = nb === undefined ? null : sub(centre, vector(cells, nb));
    const aO = dot(s, dO), aN = dN ? dot(s, dN) : 0;
    const w = dN ? Math.abs(aN) / (Math.abs(aO) + Math.abs(aN)) : 1;
    const pf = dN ? w * value(o) + (1 - w) * value(nb) : boundary[f - internal];
    geometry.set([...s, ...centre, area, w], 8 * f);
    for (const [cell, a, sign, other] of [[o, aO, 1, nb], [nb, aN, -1, o]]) {
      if (cell === undefined) continue;
      vol[cell] += sign * a / 3;
      for (let j = 0; j < 3; j++) grad[3 * cell + j] += sign * pf * s[j];
      const pn = other === undefined ? pf + pOut : p.internal[other];
      min[cell] = Math.min(min[cell], pn);
      max[cell] = Math.max(max[cell], pn);
    }
  }
  // cellLimited Gauss linear 1 bounds each extrapolated face value by the neighbouring values.
  const limiter = new Float64Array(count).fill(1);
  for (let i = 0; i < grad.length; i++) grad[i] /= vol[Math.floor(i / 3)];
  for (let f = 0; f < owners.length; f++) {
    const i = 8 * f, centre = [geometry[i + 3], geometry[i + 4], geometry[i + 5]];
    for (const c of [owners[f], neighbours[f]]) {
      if (c === undefined) continue;
      const change = dot(vector(grad, c), sub(centre, vector(cells, c)));
      if (change > 0) limiter[c] = Math.min(limiter[c], (max[c] - p.internal[c]) / change);
      if (change < 0) limiter[c] = Math.min(limiter[c], (min[c] - p.internal[c]) / change);
    }
  }
  for (let i = 0; i < grad.length; i++) grad[i] *= limiter[Math.floor(i / 3)];
  const mat = new Float64Array(6 * count), rhs = new Float64Array(3 * count);
  for (let f = 0; f < owners.length; f++) {
    const o = owners[f], nb = neighbours[f], i = 8 * f;
    const [sx, sy, sz, x, y, z, area, w] = geometry.subarray(i, i + 8);
    const n = [sx / area, sy / area, sz / area];
    const d = sub(nb === undefined ? [x, y, z] : vector(cells, nb), vector(cells, o));
    const inv = 1 / Math.max(dot(n, d), 0.05 * Math.hypot(...d));
    let sn = ((nb === undefined ? boundary[f - internal] : value(nb)) - value(o)) * inv;
    // Only the internal faces receive the corrected snGrad term in this uncoupled fluid mesh.
    if (nb !== undefined) {
      const gf = n.map((_, j) => w * grad[3 * o + j] + (1 - w) * grad[3 * nb + j]);
      sn += dot(n.map((v, j) => v - inv * d[j]), gf);
    }
    const [a, b, c] = n, tensor = [a * a, a * b, a * c, b * b, b * c, c * c];
    for (const cell of [o, nb]) {
      if (cell === undefined) continue;
      for (let j = 0; j < 6; j++) mat[6 * cell + j] += area * tensor[j];
      for (let j = 0; j < 3; j++) rhs[3 * cell + j] += area * n[j] * sn;
    }
  }
  let force = 0;
  for (let i = 0; i < count; i++) {
    const [a, b, c, d, e, f] = mat.subarray(6 * i, 6 * i + 6);
    const x = d * f - e * e, y = c * e - b * f, z = b * e - c * d;
    force -= vol[i] * dot([x, y, z], vector(rhs, i)) / (a * x + b * y + c * z);
  }
  return force;
}

function wallStats() {
  return { area: 0, p: 0, visc: 0, q: 0, t: 0, d: 0, yPlus: 0, maxYPlus: 0 };
}

function addWall(r, area, s, p, visc, q, t, d, yPlus) {
  r.area += area;
  r.p += p * s[0];
  r.visc += visc * area;
  r.q += q * area;
  r.t += t * area;
  r.d += d * area;
  r.yPlus += yPlus * area;
  r.maxYPlus = Math.max(r.maxYPlus, yPlus);
}

function angleAt(point, xPin, yPin, side) {
  // Snap roundoff on a symmetry plane must map to the front or rear, according to x.
  const across = Math.max(0, side * (point[1] - yPin));
  return Math.atan2(across, xPin - point[0]) * 180 / Math.PI;
}

function addAngle(bins, poly, centre, row, area, cp, traction, q, t) {
  const xPin = (row + 0.5) * pitch, yPin = row % 2 * width, side = row % 2 ? -1 : 1;
  const angles = poly.map((p) => angleAt(p, xPin, yPin, side));
  const lo = Math.min(...angles), hi = Math.max(...angles);
  const theta = angleAt(centre, xPin, yPin, side), rad = theta * Math.PI / 180;
  const shear = traction[0] * Math.sin(rad) + traction[1] * side * Math.cos(rad);
  // Apportion each face by its angular span so meshes with coarse azimuthal spacing cover the same bins.
  for (const [i, b] of bins.entries()) {
    const span = Math.min(hi, (i + 1) * angleStep) - Math.max(lo, i * angleStep);
    const a = hi > lo ? area * Math.max(0, span) / (hi - lo)
      : i === Math.min(bins.length - 1, Math.floor(theta / angleStep)) ? area : 0;
    b.area += a;
    b.cp += a * cp;
    b.shear += a * shear;
    b.q += a * q;
    b.t += a * t;
  }
}

function separation(bins) {
  let prev;
  for (const [i, b] of bins.entries()) {
    if (!b.area || !b.shear) continue;
    const point = { theta: (i + 0.5) * angleStep, shear: b.shear / b.area };
    if (prev && prev.shear * point.shear < 0) {
      const theta = prev.theta + (point.theta - prev.theta) * prev.shear / (prev.shear - point.shear);
      return { theta, lo: prev.theta, hi: point.theta, reversal: prev.shear > 0 ? '+ to −' : '− to +' };
    }
    prev = point;
  }
  return null;
}

// Intersect the mesh with a line parallel to y. Average the four one-sided limits if the line lies on a cell edge.
function gapProfile(mesh, u) {
  const eps = 1e-8, xMid = 5 * pitch;
  const lines = [-eps, eps].flatMap((dx) => [-eps, eps].map((dz) => ({ x: xMid + dx, z: midZ + dz, hits: [] })));
  for (let f = 0; f < mesh.owners.length; f++) {
    const first = mesh.offsets[f], last = mesh.offsets[f + 1];
    let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
    for (let j = first; j < last; j++) {
      const k = 3 * mesh.labels[j], x = mesh.points[k], z = mesh.points[k + 2];
      xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
    }
    if (xmin > xMid + eps || xmax < xMid - eps || zmin > midZ + eps || zmax < midZ - eps) continue;
    const poly = polygon(mesh, f), a = poly[0];
    for (let j = 1; j + 1 < poly.length; j++) {
      const b = sub(poly[j], a), c = sub(poly[j + 1], a), det = b[0] * c[2] - b[2] * c[0];
      if (!det) continue;
      const cell = det < 0 ? mesh.neighbours[f] : mesh.owners[f];
      for (const { x, z, hits } of lines) {
        const dx = x - a[0], dz = z - a[2];
        const v = (dx * c[2] - dz * c[0]) / det, w = (b[0] * dz - b[2] * dx) / det;
        if (v >= 0 && w >= 0 && v + w <= 1) hits.push({ y: a[1] + v * b[1] + w * c[1], cell });
      }
    }
  }
  const bins = Array.from({ length: 10 }, () => ({ span: 0, ux: 0 })), step = width / bins.length;
  for (const { hits } of lines) {
    hits.sort((a, b) => a.y - b.y);
    for (let j = 0; j + 1 < hits.length; j++) {
      const { y, cell } = hits[j];
      if (cell === undefined) continue;
      const ux = component(u, cell, 0);
      for (const [i, b] of bins.entries()) {
        const span = Math.min(hits[j + 1].y, (i + 1) * step) - Math.max(y, i * step);
        if (span <= 0) continue;
        b.span += span;
        b.ux += span * ux;
      }
    }
  }
  if (bins.some((b) => Math.abs(b.span - lines.length * step) > 1e-7)) {
    throw new Error('Mid-height gap profile does not cover the full width');
  }
  return bins.map((b) => b.ux / b.span);
}

function measure(dir) {
  const time = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()
    && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(e.name))
    .map((e) => e.name).sort((a, b) => +b - +a)[0];
  if (!time || +time === 0) throw new Error('No saved solution time');
  const mesh = readMesh(dir), fieldPath = (name) => path.join(dir, time, 'fluid', name);
  const constant = path.join(dir, 'constant/fluid');
  const turbulence = fs.readFileSync(path.join(constant, 'turbulenceProperties'), 'utf8');
  const laminar = /\bsimulationType\s+laminar;/.test(turbulence);
  const field = (name) => readField(fieldPath(name));
  const [U, p, T, rho, phi] = ['U', 'p', 'T', 'rho', 'phi'].map(field);
  const [nut, alphat] = laminar ? [null, null] : ['nut', 'alphat'].map(field);
  const thermo = fs.readFileSync(path.join(constant, 'thermophysicalProperties'), 'utf8');
  const coeff = (name) => +new RegExp(`\\b${name}\\s+([^;\\s]+);`).exec(thermo)?.[1];
  const mu = coeff('mu'), pr = coeff('Pr'), cp = coeff('Cp');
  if (![mu, pr, cp].every((v) => v > 0)) throw new Error('Missing mu, Pr or Cp in fluid thermophysicalProperties');
  const count = U.internal.length / 3, cells = cellCentres(dir, time, mesh, count);
  const inFaces = patchFaces(mesh, 'inlet'), outFaces = patchFaces(mesh, 'outlet');
  const pOutlet = boundaryValue(p, 'outlet');
  const pOut = outFaces.reduce((v, f, i) => v + f.area * scalar(pOutlet, i), 0) / sum(outFaces, (f) => f.area);
  const ends = ['inlet', 'outlet'].map((name, i) => flowEnd(i ? outFaces : inFaces,
    ...[p, rho, U, phi, T].map((field) => boundaryValue(field, name)), cp, pOut));
  const rhoIn = ends[0].rhoArea / ends[0].area, dynamicP = 0.5 * rhoIn * inletU ** 2;
  const rows = Array.from({ length: rowCount }, wallStats), base = wallStats(), top = wallStats(), pins = wallStats();
  const angles = midRows.map(() => Array.from({ length: 180 / angleStep },
    () => ({ area: 0, cp: 0, shear: 0, q: 0, t: 0 })));
  for (const name of ['fluid_to_solid', 'top']) {
    const isTop = name === 'top', pWall = boundaryValue(p, name), rhoWall = boundaryValue(rho, name);
    const uWall = boundaryValue(U, name), tWall = isTop ? null : boundaryValue(T, name);
    const nutWall = nut ? boundaryValue(nut, name) : 0, alphaWall = alphat ? boundaryValue(alphat, name) : 0;
    for (const [i, { poly, s, centre, area, cell }] of patchFaces(mesh, name).entries()) {
      const n = s.map((v) => v / area), delta = centre.map((v, j) => v - cells[3 * cell + j]), d = dot(delta, n);
      if (!(d > 0)) throw new Error(`Invalid wall-normal distance on ${name} face ${i}`);
      const rhow = scalar(rhoWall, i), muEff = mu + rhow * scalar(nutWall, i);
      const u = n.map((_, j) => component(U.internal, cell, j) - component(uWall, i, j));
      const un = dot(n, u), shear = u.map((v, j) => muEff * (v - un * n[j]) / d);
      // The wall-normal velocity derivative also contributes to the deviatoric normal stress.
      const visc = shear[0] + (4 / 3) * muEff * un / d * n[0];
      const tw = isTop ? scalar(T.internal, cell) : scalar(tWall, i);
      // Sensible enthalpy has constant Cp here. The saved wall alphat has mass diffusivity units.
      const q = isTop ? 0 : cp * (mu / pr + scalar(alphaWall, i)) * (tw - scalar(T.internal, cell)) / d;
      const yPlus = d * Math.sqrt(Math.hypot(...shear) / rhow) / (mu / rhow), pw = scalar(pWall, i) - pOut;
      const row = Math.floor(centre[0] / pitch);
      const dest = isTop ? top : poly.every((v) => Math.abs(v[2] - baseZ) < 1e-7) ? base : rows[row];
      if (!dest) throw new Error(`Pin face ${i} falls outside the ten rows`);
      addWall(dest, area, s, pw, visc, q, tw, d, yPlus);
      if (dest === rows[row]) {
        addWall(pins, area, s, pw, visc, q, tw, d, yPlus);
        const mid = midRows.indexOf(row);
        if (mid >= 0 && Math.abs(centre[2] - midZ) <= 3 * mm) {
          addAngle(angles[mid], poly, centre, row, area, pw / dynamicP, shear, q, tw);
        }
      }
    }
  }
  if (![base, pins, top, ...rows].every((r) => r.area > 0)) throw new Error('Missing base, top or pin row');
  const pressure = sum(ends, (e) => e.pressure), momentum = sum(ends, (e) => e.momentum);
  const walls = [pins, base, top], visc = sum(walls, (r) => r.visc);
  const surfacePressure = pressure - sum(walls, (r) => r.p), drag = sum(walls, (r) => r.p) + visc;
  const heat = pins.q + base.q;
  const xResidual = 100 * (pressure - momentum - drag) / pressure, heatResidual = 100 * (heat - heatIn) / heatIn;
  const discretePressure = reconstructedPressure(mesh, cells, field('p_rgh'), pOut);
  const discreteResidual = 100 * (discretePressure - momentum - visc) / pressure;
  const profile = gapProfile(mesh, U.internal);
  return { dir, time, rows, pins, base, top, angles, rhoIn, pressure, momentum, drag, heat, ends, xResidual,
    surfacePressure, discretePressure, discreteResidual, heatResidual, profile };
}

const num = (v, digits = 3) => Number.isFinite(v) ? v.toFixed(digits) : '—';
const table = (heads, lines) => {
  console.log(`| ${heads.join(' | ')} |\n| ${heads.map(() => '---').join(' | ')} |`);
  for (const row of lines) console.log(`| ${row.join(' | ')} |`);
};
const wallValues = (r) => [num(r.area / mm ** 2, 2), num(r.p * 1000), num(r.visc * 1000),
  num(r.q, 5), num(r.t / r.area - K0, 2)];
const wallHeaders = ['Wall', 'Area (mm²)', 'Pressure x (mN)', 'Viscous x (mN)', 'Heat to fluid (W)', 'Mean wall T (°C)'];
const angleValues = (b) => [num(b.cp / b.area), num(b.shear / b.area, 4),
  num(b.q / b.area, 1), num(b.t / b.area - K0, 2)];
const angleLabel = (i) => `${i * angleStep}–${(i + 1) * angleStep}°`;
const gapLabel = (i) => `${num(i / 2, 1)}–${num((i + 1) / 2, 1)}`;
const sepLabel = (bins) => {
  const s = separation(bins);
  return s ? `${num(s.theta, 1)}° (${s.lo}–${s.hi}°, ${s.reversal})` : 'No sign change';
};

function report(r) {
  const { dir, time, rows, pins, base, top, angles, ends } = r;
  console.log(`\n${dir}, time ${time}, inlet mean density ${num(r.rhoIn, 5)} kg/m³`);
  table(wallHeaders, [...rows.map((row, i) => [i, ...wallValues(row)]), ['Pins', ...wallValues(pins)],
    ['Base top', ...wallValues(base)], ['Shroud', ...wallValues(top).slice(0, 4), '—']]);
  console.log(`Pressure drive ${num(r.pressure * 1000)} mN, net outward x-momentum flux ${num(r.momentum * 1000)} mN, `
    + `wall drag ${num(r.drag * 1000)} mN, x-momentum residual ${num(r.xResidual)}%.`);
  for (const [i, e] of ends.entries()) {
    console.log(`${i ? 'Outlet' : 'Inlet'} pressure drive ${num(e.pressure * 1000)} mN, `
      + `outward x-momentum flux ${num(e.momentum * 1000)} mN, mass flux ${num(e.mass * 1000)} g/s.`);
  }
  console.log(`Net pressure force ${num(r.surfacePressure * 1000)} mN by the surface integral and `
    + `${num(r.discretePressure * 1000)} mN by volume reconstruction, reconstructed residual ${num(r.discreteResidual)}%.`);
  console.log(`Wall heat ${num(r.heat, 5)} W vs ${num(heatIn)} W input, heat residual ${num(r.heatResidual, 5)}%, `
    + `net sensible enthalpy out ${num(sum(ends, (e) => e.heat), 5)} W.`);
  console.log(`Pin mean wall-normal centre distance ${num(pins.d / pins.area / mm, 5)} mm, `
    + `y+ mean ${num(pins.yPlus / pins.area)}, max ${num(pins.maxYPlus)}.`);
  for (const [i, bins] of angles.entries()) {
    console.log(`\nRow ${midRows[i]}, separation ${sepLabel(bins)}`);
    table(['Angle', 'Cp', 'Tangential shear (Pa)', 'Heat flux to fluid (W/m²)', 'Wall T (°C)'],
      bins.map((b, j) => [angleLabel(j), ...angleValues(b)]));
  }
  console.log('\nuₓ across the gap at x = 50 mm, z = 23.5 mm');
  table(['y (mm)', 'Mean uₓ (m/s)'], r.profile.map((v, i) => [gapLabel(i), num(v)]));
}

function comparison(results) {
  const names = results.map((r) => path.basename(r.dir)), head = (label) => [label, ...names];
  const line = (label, fn) => [label, ...results.map(fn)];
  console.log('\nSide by side');
  table(head('Metric'), [
    line('Pin pressure (mN)', (r) => num(r.pins.p * 1000)),
    line('Pin viscous (mN)', (r) => num(r.pins.visc * 1000)),
    line('Base viscous (mN)', (r) => num(r.base.visc * 1000)),
    line('Shroud viscous (mN)', (r) => num(r.top.visc * 1000)),
    line('Wall drag (mN)', (r) => num(r.drag * 1000)),
    line('Pins / base heat (W)', (r) => [r.pins.q, r.base.q].map((q) => num(q, 5)).join(' / ')),
    line('Momentum / heat residual (%)', (r) => [num(r.xResidual), num(r.heatResidual, 5)].join(' / ')),
    line('Reconstructed momentum residual (%)', (r) => num(r.discreteResidual)),
    line('Wall-normal distance (mm)', (r) => num(r.pins.d / r.pins.area / mm, 5)),
    line('y+ mean / max', (r) => [r.pins.yPlus / r.pins.area, r.pins.maxYPlus].map((v) => num(v)).join(' / ')),
  ]);
  console.log('\nPin rows (area mm² / pressure mN / viscous mN / heat W / wall T °C)');
  table(head('Row'), results[0].rows.map((_, i) => line(i, (r) => wallValues(r.rows[i]).join(' / '))));
  for (const [i, row] of midRows.entries()) {
    console.log(`\nRow ${row} (Cp / shear Pa / heat flux W/m² / wall T °C)`);
    table(head('Angle'), [...results[0].angles[i].map((_, j) => line(angleLabel(j),
      (r) => angleValues(r.angles[i][j]).join(' / '))), line('Separation', (r) => sepLabel(r.angles[i]))]);
  }
  console.log('\nuₓ (m/s) at x = 50 mm, z = 23.5 mm');
  table(head('y (mm)'), results[0].profile.map((_, i) => line(gapLabel(i), (r) => num(r.profile[i]))));
}

const args = process.argv.slice(2), results = [];
if (!args.length) {
  console.error('Usage: node validation/cfd-general-pins-drag.js <run dir> [...]');
  process.exitCode = 1;
}
console.log('Forces are on the walls, positive downstream. Wall means are area-weighted.');
console.log('Cp uses outlet area-mean p and inlet area-mean rho at 3 m/s. Thermal flux is positive into the fluid.');
console.log('Both momentum residuals are scaled by the inlet-to-outlet pressure force.');
console.log('Angle bins apportion face area by angular overlap. The gap profile averages cell-centred uₓ along y.');
for (const dir of args) {
  try {
    const result = measure(dir);
    report(result);
    results.push(result);
  } catch (error) {
    console.error(`${dir}: ${error.message}`);
    process.exitCode = 1;
  }
}
if (results.length > 1) comparison(results);
