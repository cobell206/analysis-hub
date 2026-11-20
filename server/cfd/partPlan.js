// Measures CAD gaps and walls, then sizes the duct mesh for three resolutions using the measured one-core runs.
import { readFile } from 'node:fs/promises';
import { placement, validSetup } from '../../src/lib/cfd/placement.js';
import { DEFAULT_DESIGN } from '../../src/lib/thermal/design.js';
import { coolant } from './common.js';
import { generalPartCase } from './generalPart.js';

// The span limit also controls the snapped grid around fin tips, where extrusion is sensitive to coarse cells.
const FIDELITIES = [
  { name: 'draft', gapCells: 4, wallCells: 1.6, spanCells: 68, budget: 400_000,
    layers: 1, nearCells: 1, firstCell: 0.16, layerFraction: 0.95 },
  { name: 'standard', gapCells: 5, wallCells: 2.5, spanCells: 107, budget: 1_500_000,
    layers: 5, nearCells: 2, firstCell: 0.09, layerFraction: 0.7 },
  { name: 'fine', gapCells: 6, wallCells: 4, spanCells: 120, budget: 4_000_000,
    layers: 5, nearCells: 1, firstCell: 0.09, layerFraction: 0.8 },
];
const DRAG_FIDELITIES = [
  { name: 'draft', spanCells: 116, laminarCells: 26, level: 3, nearCells: 1.2, layers: 3,
    wakeLength: 1, wakeGrow: 0.2, budget: 300_000 },
  { name: 'standard', spanCells: 200, laminarCells: 40, level: 4, nearCells: 8 / 7, layers: 6,
    wakeLength: 2, wakeGrow: 0.3, budget: 1_500_000 },
  { name: 'fine', spanCells: 260, laminarCells: 56, level: 4, nearCells: 8 / 7, layers: 6,
    wakeLength: 2, wakeGrow: 0.3, budget: 3_000_000 },
];
export const partIterations = { draft: 1500, standard: 1000, fine: 1000 };
const { rho, mu } = coolant(DEFAULT_DESIGN).pr;

async function readStl(file) {
  const source = await readFile(file, 'utf8'), vertices = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const pattern = /^[ \t]*vertex[ \t]+([^\r\n]*)/gim;
  for (let match; (match = pattern.exec(source));) {
    const coordinates = match[1].trim().split(/\s+/);
    if (coordinates.length !== 3) throw new Error('Expected three coordinates per STL vertex.');
    const x = Number(coordinates[0]), y = Number(coordinates[1]), z = Number(coordinates[2]);
    vertices.push(x, y, z);
    lo[0] = Math.min(lo[0], x); hi[0] = Math.max(hi[0], x);
    lo[1] = Math.min(lo[1], y); hi[1] = Math.max(hi[1], y);
    lo[2] = Math.min(lo[2], z); hi[2] = Math.max(hi[2], z);
  }
  if (!vertices.length || vertices.length % 9 || !lo.every(Number.isFinite) || !hi.every(Number.isFinite)) {
    throw new Error('Expected complete triangles in an ASCII STL.');
  }
  return { vertices: Float64Array.from(vertices), lo, hi };
}

function indexSurface(vertices, keepAreas) {
  const count = vertices.length / 9, order = new Uint32Array(count);
  // Per-triangle minima, maxima and centroids let the BVH partition without revisiting the vertices.
  const bounds = new Float64Array(vertices.length), normals = new Float64Array(count * 3);
  const cumulative = new Float64Array(count), triangleAreas = keepAreas ? new Float64Array(count) : null;
  let area = 0, volume = 0;
  for (let t = 0; t < count; t++) {
    const i = t * 9, j = t * 3;
    order[t] = t;
    for (let k = 0; k < 3; k++) {
      const a = vertices[i + k], b = vertices[i + k + 3], c = vertices[i + k + 6];
      bounds[i + k] = Math.min(a, b, c);
      bounds[i + k + 3] = Math.max(a, b, c);
      bounds[i + k + 6] = (a + b + c) / 3;
    }
    const ux = vertices[i + 3] - vertices[i], uy = vertices[i + 4] - vertices[i + 1],
      uz = vertices[i + 5] - vertices[i + 2];
    const vx = vertices[i + 6] - vertices[i], vy = vertices[i + 7] - vertices[i + 1],
      vz = vertices[i + 8] - vertices[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const norm = Math.sqrt(nx * nx + ny * ny + nz * nz) || 0;
    volume += ((vertices[i + 2] - vertices[2]) + (vertices[i + 5] - vertices[2])
      + (vertices[i + 8] - vertices[2])) * nz / 6;
    if (norm) {
      normals[j] = nx / norm; normals[j + 1] = ny / norm; normals[j + 2] = nz / norm;
    }
    const triangleArea = norm / 2;
    if (triangleAreas) triangleAreas[t] = triangleArea;
    area += triangleArea;
    cumulative[t] = area;
  }
  if (!(Number.isFinite(area) && area > 0 && Number.isFinite(volume) && volume !== 0)) {
    throw new Error('The STL must enclose a nonzero volume.');
  }

  function build(start, end) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const minCentre = lo.slice(), maxCentre = hi.slice();
    for (let i = start; i < end; i++) {
      const t = order[i] * 9;
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], bounds[t + k]);
        hi[k] = Math.max(hi[k], bounds[t + k + 3]);
        minCentre[k] = Math.min(minCentre[k], bounds[t + k + 6]);
        maxCentre[k] = Math.max(maxCentre[k], bounds[t + k + 6]);
      }
    }
    if (end - start <= 8) return { lo, hi, start, end };
    const span = maxCentre.map((v, k) => v - minCentre[k]), axis = span.indexOf(Math.max(...span));
    const middle = (start + end) >>> 1;
    select(order, start, end - 1, middle, bounds, axis + 6);
    return { lo, hi, left: build(start, middle), right: build(middle, end) };
  }
  return { vertices, order, normals, cumulative, area, triangleAreas, sign: Math.sign(volume), tree: build(0, count) };
}

// Partition in place around the median centroid, including triangles that share a centroid.
function select(order, first, last, middle, bounds, axis) {
  while (first < last) {
    const pivot = bounds[order[(first + last) >>> 1] * 9 + axis];
    let i = first, j = last;
    while (i <= j) {
      while (bounds[order[i] * 9 + axis] < pivot) i++;
      while (bounds[order[j] * 9 + axis] > pivot) j--;
      if (i <= j) {
        const t = order[i];
        order[i++] = order[j]; order[j--] = t;
      }
    }
    if (middle <= j) last = j;
    else if (middle >= i) first = i;
    else return;
  }
}

function crossesBox({ lo, hi }, origin, inv, near, far) {
  for (let k = 0; k < 3; k++) {
    const x = origin[k];
    if (!inv[k]) {
      if (x < lo[k] || x > hi[k]) return false;
    } else {
      const a = (lo[k] - x) * inv[k], b = (hi[k] - x) * inv[k];
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if (far < near) return false;
    }
  }
  return true;
}

function rayTriangle(v, i, [x, y, z], [dx, dy, dz]) {
  const ux = v[i + 3] - v[i], uy = v[i + 4] - v[i + 1], uz = v[i + 5] - v[i + 2];
  const vx = v[i + 6] - v[i], vy = v[i + 7] - v[i + 1], vz = v[i + 8] - v[i + 2];
  const hx = dy * vz - dz * vy, hy = dz * vx - dx * vz, hz = dx * vy - dy * vx;
  const det = ux * hx + uy * hy + uz * hz;
  if (!det) return Infinity;
  const sx = x - v[i], sy = y - v[i + 1], sz = z - v[i + 2];
  const u = (sx * hx + sy * hy + sz * hz) / det, tol = 1e-10;
  if (u < -tol || u > 1 + tol) return Infinity;
  const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
  const w = (dx * qx + dy * qy + dz * qz) / det;
  if (w < -tol || u + w > 1 + tol) return Infinity;
  return (vx * qx + vy * qy + vz * qz) / det;
}

function raycast({ vertices, order, tree }, origin, direction, near, far, skip = -1, any = false) {
  const inv = direction.map((v) => v ? 1 / v : 0), stack = [tree];
  let closest = far;
  while (stack.length) {
    const node = stack.pop();
    if (!crossesBox(node, origin, inv, near, closest)) continue;
    if (node.left) {
      stack.push(node.left, node.right);
      continue;
    }
    for (let i = node.start; i < node.end; i++) {
      const t = order[i];
      if (t === skip) continue;
      const distance = rayTriangle(vertices, t * 9, origin, direction);
      if (distance > near && distance < closest) {
        if (any) return distance;
        closest = distance;
      }
    }
  }
  return closest < far ? closest : null;
}

function measure(surface, place) {
  const { vertices, normals, cumulative, area, sign } = surface, { rows, centre, dimensions, box } = place;
  const z = rows[2].findIndex(Boolean), zSign = rows[2][z];
  const gap = [], thickness = [], samples = 4096, limit = Math.max(...dimensions) / 2, epsilon = limit * 1e-8;
  let t = 0, wetted = 0;
  for (let i = 0; i < samples; i++) {
    // Stratify by area and spread sample points within each triangle using two irrational rotations.
    const target = (i + 0.5) * area / samples;
    while (cumulative[t] < target) t++;
    const a = (i + 1) * 0.618033988749895 % 1, b = (i + 1) * 0.414213562373095 % 1;
    const u = Math.sqrt(a) * (1 - b), v = Math.sqrt(a) * b, j = t * 9;
    const origin = [0, 1, 2].map((k) => {
      const start = vertices[j + k];
      return start + u * (vertices[j + k + 3] - start) + v * (vertices[j + k + 6] - start);
    });
    if (zSign * (origin[z] - centre[z]) > box.lo[2]) wetted++;
    const normal = [0, 1, 2].map((k) => sign * normals[t * 3 + k]);
    const air = raycast(surface, origin, normal, epsilon, limit, t);
    const solid = raycast(surface, origin, normal.map((n) => -n), epsilon, limit, t);
    if (air !== null) gap.push(air);
    if (solid !== null) thickness.push(solid);
  }
  const low = (hits) => hits.sort((a, b) => a - b)[Math.floor((hits.length - 1) * 0.1)] ?? null;
  return { feature: { gap: low(gap), thickness: low(thickness) }, wettedArea: area * wetted / samples };
}

function blockage(surface, { dimensions: [length, width, height], box, rows, centre, sink }) {
  const ductArea = (box.hi[1] - box.lo[1]) * (box.hi[2] - box.lo[2]);
  const partHeight = height - sink, upperBound = width * partHeight / ductArea;
  if (upperBound <= 0.6) return upperBound;
  // Project the actual silhouette, including holes and the loss of area below the heater plane.
  const resolution = 96, axes = rows.map((row) => row.findIndex(Boolean));
  const direction = rows[0], origin = centre.slice(), [x, y, z] = axes;
  origin[x] += direction[x] * box.lo[0];
  let hits = 0;
  for (let i = 0; i < resolution; i++) {
    origin[y] = centre[y] + rows[1][y] * width * ((i + 0.5) / resolution - 0.5);
    for (let j = 0; j < resolution; j++) {
      origin[z] = centre[z] + rows[2][z] * (height / 2 - partHeight * (j + 0.5) / resolution);
      if (raycast(surface, origin, direction, 0, length / 2 - box.lo[0] + length * 1e-8, -1, true) !== null) hits++;
    }
  }
  return upperBound * hits / resolution ** 2;
}

function estimateCells({ box, dimensions }, area, surfaceCell, level, near, layers, layerFraction) {
  const size = surfaceCell * 2 ** level;
  const duct = box.hi.map((hi, i) => hi - box.lo[i]);
  let cells = duct.reduce((count, d) => count * Math.max(1, Math.round(d / size)), 1);
  for (let k = 1; k <= level; k++) {
    const edge = size / 2 ** k, distance = Math.max(2 * edge, near * 4 ** (level - k));
    const boundsVolume = dimensions.reduce((volume, d, i) => volume
      * (Math.min(box.hi[i], d / 2 + distance) - Math.max(box.lo[i], -d / 2 - distance)), 1);
    // Surface intersections refine a parent cell even outside the distance band. The box cap accounts for
    // overlap between nearby walls, with room left at the corners outside the refinement shell.
    const shell = Math.min(2 * area * distance, 0.9 * boundsVolume);
    cells += shell * (1 - 1 / 8) / edge ** 3;
  }
  // Snappy truncates some stacks even where the wall retains a layer. Count the fraction of added cells.
  return cells + layerFraction * layers * area / surfaceCell ** 2;
}

function chooseMesh(place, area, feature, fidelity, previous) {
  const { gapCells, wallCells, spanCells, layers, nearCells, layerFraction } = fidelity;
  const length = Math.max(...place.dimensions);
  const wall = (feature.thickness ?? Infinity) / wallCells, gap = (feature.gap ?? Infinity) / gapCells;
  const span = Math.min(length / spanCells, previous * 0.98), target = Math.min(span, wall, gap);
  // Ignore the last digits of STL widths when they would split otherwise identical block grids.
  const cell = Number(target.toPrecision(4)), near = nearCells * cell;
  const grids = [1, 2, 3].map((level) => ({
    cell, near, level, cells: estimateCells(place, area, cell, level, near, layers, layerFraction),
  }));
  const best = grids.reduce((best, grid) => grid.cells < best.cells ? grid : best);
  const reason = target === wall ? `to hold ${Number(feature.thickness.toPrecision(2))} mm walls`
    : target === gap ? `to resolve ${Number(feature.gap.toPrecision(2))} mm gaps` : 'for this surface resolution';
  return { ...best, reason };
}

// The share of the rear-facing surface that joins the front-facing surface without a sharp edge (faces under 20°
// apart count as one smooth patch). There the boundary layer chooses where the flow separates, and the turbulence
// model assumes it is turbulent: a sphere at Re 100,000 read Cd 0.28 against a measured 0.47 on two agreeing meshes.
function smoothAftPercent({ lo, hi }, { vertices, normals, triangleAreas, sign }, flow) {
  const count = triangleAreas.length, vertexCount = count * 3;
  const tolerance = Math.hypot(...hi.map((v, k) => v - lo[k])) * 1e-6;
  const welded = new Map(), edges = new Map();
  const first = new Int32Array(vertexCount), second = new Int32Array(vertexCount);
  const parents = new Int32Array(count).fill(-1);
  const weld = (i) => {
    const x = Math.round((vertices[i] - lo[0]) / tolerance);
    const y = Math.round((vertices[i + 1] - lo[1]) / tolerance);
    const z = Math.round((vertices[i + 2] - lo[2]) / tolerance);
    const key = `${x},${y},${z}`, id = welded.get(key);
    if (id !== undefined) return id;
    const next = welded.size;
    welded.set(key, next);
    return next;
  };
  const edge = (a, b, t) => {
    if (a === b) return;
    const key = Math.min(a, b) * vertexCount + Math.max(a, b), e = edges.get(key);
    if (e === undefined) {
      first[edges.size] = t;
      edges.set(key, edges.size);
    } else if (first[e] !== t && second[e] !== t + 1) {
      // An edge shared by more than two faces has no unique surface neighbour.
      second[e] = second[e] === 0 ? t + 1 : -1;
    }
  };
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
    parents[x] += parents[y];
    parents[y] = x;
  };

  for (let t = 0; t < count; t++) {
    if (!triangleAreas[t]) continue;
    const i = t * 9, a = weld(i), b = weld(i + 3), c = weld(i + 6);
    edge(a, b, t); edge(b, c, t); edge(c, a, t);
  }
  const smooth = Math.cos(20 * Math.PI / 180);
  for (let e = 0; e < edges.size; e++) {
    if (second[e] <= 0) continue;
    const a = first[e], b = second[e] - 1, i = a * 3, j = b * 3;
    const dot = normals[i] * normals[j] + normals[i + 1] * normals[j + 1] + normals[i + 2] * normals[j + 2];
    if (dot > smooth) join(a, b);
  }

  // Use outward normals even when the STL winding is reversed.
  const axis = flow.findIndex(Boolean), direction = sign * flow[axis];
  const front = new Float64Array(count), rear = new Float64Array(count);
  let totalRear = 0;
  for (let t = 0; t < count; t++) {
    const c = normals[t * 3 + axis] * direction;
    if (c < -0.2) front[root(t)] += triangleAreas[t] * -c;
    if (c > 0.2) {
      const weight = triangleAreas[t] * c;
      rear[root(t)] += weight;
      totalRear += weight;
    }
  }
  if (!totalRear) return 0;
  const threshold = 0.05 * totalRear;
  let wrappingRear = 0;
  for (let t = 0; t < count; t++) {
    if (front[t] >= threshold && rear[t] >= threshold) wrappingRear += rear[t];
  }
  return Math.round(1000 * (wrappingRear / totalRear)) / 10;
}

function dragLevel(place, meta, reynolds, fidelity) {
  const { box, dimensions } = place, [length, width, height] = dimensions;
  const { level, nearCells, wakeLength, wakeGrow, budget } = fidelity;
  const laminar = reynolds < 2000, span = Math.min(length, 3 * Math.max(width, height));
  const spanCells = laminar ? fidelity.laminarCells : fidelity.spanCells;
  const reScale = laminar ? Math.max(0.55, Math.min(1.5, (100 / reynolds) ** 0.2)) : 1;
  const n = laminar ? Math.min(5, fidelity.layers) : fidelity.layers, ratio = laminar ? 1.3 : 1.4;
  // Keep the first cell thick enough for extrusion, with a larger fraction at lower Reynolds numbers.
  const firstCell = laminar ? 0.2 : Math.max(0.1, Math.min(0.14, 0.1 * (2.6e6 / reynolds) ** 0.1));
  const wake = { length: wakeLength * length, level: level - 1, grow: wakeGrow * Math.max(width, height) };
  const duct = box.hi.map((hi, i) => hi - box.lo[i]);
  const wakeVolume = dimensions.reduce((volume, d, i) => volume
    * (Math.min(box.hi[i], d / 2 + (i === 0 ? wake.length : wake.grow))
      - Math.max(box.lo[i], -d / 2 - wake.grow)), 1) - meta.exactSolidVolume * 1e9;
  const estimate = (size) => {
    const surfaceCell = size / 2 ** level;
    const near = Number(((laminar ? 2 : nearCells) * surfaceCell).toPrecision(3));
    const background = duct.reduce((count, d) => count * Math.max(1, Math.round(d / size)), 1);
    const faces = meta.exactWettedArea * 1e6 / surfaceCell ** 2;
    // Count the wake at its own spacing and the extra cells in the surface bands and layers.
    const wakeCells = wakeVolume / (size / 2 ** wake.level) ** 3;
    const cells = Math.round(background + wakeCells + faces * (1.4 + near / surfaceCell + 0.9 * n));
    return { size, surfaceCell, near, cells };
  };
  let mesh = estimate(Number((span * reScale * 2 ** level / spanCells).toPrecision(2)));
  const limited = mesh.cells > budget;
  while (mesh.cells > budget) {
    mesh = estimate(mesh.size * Math.max(1.01, Math.cbrt(mesh.cells / budget)));
  }
  const { size, surfaceCell, near, cells } = mesh;
  const layers = { n, first: Number((firstCell * surfaceCell).toPrecision(3)), ratio };
  // Fit meshing time from the Ahmed runs. The half-body solve spent 7.05 min on 414 iterations;
  // project 500 on one core with linear cell scaling.
  const minutes = 0.27 + 0.68 * cells / 1e6 + 7.05 * (500 / 414) * (cells / 707_419);
  const warnings = limited ? [`Stopped at the ${budget.toLocaleString('en-US')}-cell budget.`] : [];
  return { surfaceCell, cells, minutes, opts: { size, level, near, wake, layers }, warnings };
}

async function dragPlan(stlPath, { flow, up, mount, U }, place, feature, stl, surface) {
  const opts = { flow, up, mount, U, margins: place.margins, sink: place.sink, solid: false, half: false,
    walls: 'slip', floor: mount === 'floor' ? 'wall' : 'slip' };
  const [length, width, height] = place.dimensions, Re = U * length * 1e-3 * rho / mu;
  const tune = { procs: 1, endTime: 3000, rans: Re < 2000 ? null : { length: 0.06 * Math.min(width, height), intensity: 0.01 } };
  // Use the force monitor's reference area, including the floor cut and gaps in the projected silhouette.
  const { meta } = await generalPartCase(stlPath, opts, tune), { area } = meta;
  const { lo, hi } = place.box, blockagePct = 100 * area / ((hi[1] - lo[1]) * (hi[2] - lo[2]));
  const reference = { area, length, Re, blockagePct, smoothAftPct: smoothAftPercent(stl, surface, place.rows[0]) };
  const levels = {};
  for (const fidelity of DRAG_FIDELITIES) {
    const level = dragLevel(place, meta, Re, fidelity);
    levels[fidelity.name] = { ...level, opts: { ...opts, ...level.opts }, tune };
  }
  const warnings = blockagePct > 5 ? [`The part blocks ${Number(blockagePct.toPrecision(2))}% of the duct.`] : [];
  return { physics: 'drag', feature, place, levels, warnings, reference };
}

export async function partPlan(stlPath, setup) {
  const problem = validSetup(setup);
  if (problem) throw new Error(problem);
  const { physics = 'heat', flow, up, mount, U, W, margins } = setup;
  const stl = await readStl(stlPath), place = placement(stl, { physics, flow, up, mount, U, margins });
  const surface = indexSurface(stl.vertices, physics === 'drag'), { feature, wettedArea } = measure(surface, place);
  if (physics === 'drag') return dragPlan(stlPath, setup, place, feature, stl, surface);
  const levels = {}, warnings = [];
  let previous = Infinity;
  for (const fidelity of FIDELITIES) {
    const { name, budget, layers: n, firstCell } = fidelity;
    const { cell: surfaceCell, level, near, cells: estimate, reason } = chooseMesh(place, wettedArea, feature, fidelity, previous);
    const size = surfaceCell * 2 ** level, cells = Math.round(estimate), ratio = 1.3;
    const growth = (ratio ** n - 1) / (ratio - 1);
    // A first cell too thin for its snapped neighbour fails the interface interpolation weight check.
    const first = Math.min(firstCell * surfaceCell, (feature.gap ?? Infinity) / (4 * growth));
    const opts = { flow, up, mount, U, W, margins: place.margins, sink: place.sink, size, level, near,
      layers: { n, first, ratio }, solid: true };
    // The one-core solves used 32–36 min per million cells per 1,000 iterations. Multi-layer meshing takes longer.
    const millions = cells / 1e6, meshMinutes = 0.1 + (n === 1 ? 1 : 2.4) * millions;
    const minutes = meshMinutes + 34 * millions * partIterations[name] / 1000;
    const levelWarnings = cells > 2 * budget ? [`Needs about ${Number(millions.toPrecision(2))} M cells ${reason}`] : [];
    levels[name] = { surfaceCell, cells, minutes, opts, tune: { procs: 1 }, warnings: levelWarnings };
    previous = surfaceCell;
  }
  const blocked = blockage(surface, place);
  if (blocked > 0.6) warnings.push(`The part blocks ${Math.round(blocked * 100)}% of the duct.`);
  const reynolds = U * place.dimensions[0] * 1e-3 * rho / mu;
  if (reynolds < 500) warnings.push(`Reynolds number ${Number(reynolds.toPrecision(2))} is low for k-omega SST.`);
  return { physics: 'heat', feature, place, levels, warnings };
}
