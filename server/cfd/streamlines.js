// Trace the flow through a duct or a drag view's focus box. Each line is an array of
// { x, y, z, time, speed, T } points in mm, seconds, m/s and °C. STR1 stores those points in separate arrays.

const step = 0.5;
const dragWakeSpeed = 0.3;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
const voxel = (v) => Math.floor(v + 0.5);
const lerp = (a, b, f) => a + (b - a) * f;

function field({ dims: [nx, ny, nz], U, T, solid }) {
  const slab = nx * ny;
  const index = (i, j, k) => clamp(i, 0, nx - 1) + nx * clamp(j, 0, ny - 1) + slab * clamp(k, 0, nz - 1);
  const cell = (x, y, z) => index(voxel(x), voxel(y), voxel(z));

  // Extend the outermost centres to the duct faces. Solid neighbours contribute zero to velocity.
  function sample(x, y, z, out, temperature = false) {
    if (solid[cell(x, y, z)] === 255) return 0;
    x = clamp(x, 0, nx - 1); y = clamp(y, 0, ny - 1); z = clamp(z, 0, nz - 1);
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const fx = x - i, fy = y - j, fz = z - k;
    let u = 0, v = 0, w = 0, t = 0;
    for (let dz = 0; dz <= 1; dz++) {
      const wz = dz ? fz : 1 - fz;
      if (!wz) continue;
      for (let dy = 0; dy <= 1; dy++) {
        const wyz = (dy ? fy : 1 - fy) * wz;
        if (!wyz) continue;
        const row = i + nx * (j + dy) + slab * (k + dz);
        for (let dx = 0; dx <= 1; dx++) {
          const weight = (dx ? fx : 1 - fx) * wyz, q = row + dx;
          if (!weight) continue;
          if (solid[q] !== 255) {
            u += weight * U[3 * q]; v += weight * U[3 * q + 1]; w += weight * U[3 * q + 2];
          }
          if (temperature) t += weight * T[q];
        }
      }
    }
    out[0] = u; out[1] = v; out[2] = w; out[3] = t;
    return Math.sqrt(u * u + v * v + w * w);
  }

  // Walk the segment's voxel faces in order so even a short chord cannot cut through a solid corner.
  function clear(a, b) {
    let i = voxel(a.x), j = voxel(a.y), k = voxel(a.z);
    const endI = voxel(b.x), endJ = voxel(b.y), endK = voxel(b.z);
    if (i === endI && j === endJ && k === endK) return true;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const si = Math.sign(dx), sj = Math.sign(dy), sk = Math.sign(dz);
    let tx = i === endI ? Infinity : (i + si / 2 - a.x) / dx;
    let ty = j === endJ ? Infinity : (j + sj / 2 - a.y) / dy;
    let tz = k === endK ? Infinity : (k + sk / 2 - a.z) / dz;
    while (i !== endI || j !== endJ || k !== endK) {
      const next = Math.min(tx, ty, tz);
      if (tx === next) { i += si; tx = i === endI ? Infinity : (i + si / 2 - a.x) / dx; }
      if (ty === next) { j += sj; ty = j === endJ ? Infinity : (j + sj / 2 - a.y) / dy; }
      if (tz === next) { k += sk; tz = k === endK ? Infinity : (k + sk / 2 - a.z) / dz; }
      if (solid[index(i, j, k)] === 255) return false;
    }
    return true;
  }
  return { sample, clear, cell };
}

function partShadow({ dims: [nx, ny, nz], solid }, first, last) {
  const shadow = new Uint8Array(ny * nz);
  let rear = -1, bottom = nz, top = -1, left = ny, right = -1;
  for (let z = first[2]; z <= last[2]; z++) for (let y = first[1]; y <= last[1]; y++) {
    const yz = y + ny * z, row = nx * yz;
    for (let x = last[0]; x >= first[0]; x--) {
      if (solid[row + x] !== 255) continue;
      shadow[yz] = 1;
      rear = Math.max(rear, x); bottom = Math.min(bottom, z); top = Math.max(top, z);
      left = Math.min(left, y); right = Math.max(right, y);
      break;
    }
  }
  return rear < 0 ? null : { shadow, rear, bottom, top, left, right, height: top - bottom + 1 };
}

function heatShadow({ shadow, rear, bottom, top, left, right, height }, first, last, ny) {
  const near = new Uint8Array(shadow.length), growY = 2, growZ = 2;
  const y0 = Math.max(first[1], left - growY), y1 = Math.min(last[1], right + growY);
  const z0 = Math.max(first[2], bottom - growZ), z1 = Math.min(last[2], top + growZ);
  // Grow the projected silhouette in two passes, visiting each newly covered column once per pass.
  const across = new Uint8Array(shadow.length);
  for (let z = bottom; z <= top; z++) {
    let next = y0;
    for (let y = left; y <= right; y++) {
      if (!shadow[y + ny * z]) continue;
      const end = Math.min(y1, y + growY) + 1;
      across.fill(1, ny * z + Math.max(next, y - growY), ny * z + end);
      next = end;
    }
  }
  for (let y = y0; y <= y1; y++) {
    let next = z0;
    for (let z = bottom; z <= top; z++) {
      if (!across[y + ny * z]) continue;
      const end = Math.min(z1, z + growZ) + 1;
      for (let k = Math.max(next, z - growZ); k < end; k++) near[y + ny * k] = 1;
      next = end;
    }
  }
  const columns = [];
  for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
    if (near[y + ny * z]) columns.push(y + ny * z);
  }
  return { near, columns, y0, y1, z0, z1, rear, height };
}

function dragShadow({ shadow, rear, bottom, top, left, right, height }, first, last, ny, mount) {
  const grow = Math.round(0.15 * height), diagonal = Math.SQRT2;
  const y0 = Math.max(first[1], left - grow), y1 = Math.min(last[1], right + grow);
  const z0 = Math.max(first[2], bottom - grow), z1 = Math.min(last[2], top + grow);
  const distance = new Float32Array(shadow.length).fill(Infinity);
  for (let z = bottom; z <= top; z++) for (let y = left; y <= right; y++) {
    const q = y + ny * z;
    if (shadow[q] && (y === left || y === right || z === bottom || z === top
      || !shadow[q - 1] || !shadow[q + 1] || !shadow[q - ny] || !shadow[q + ny])) distance[q] = 0;
  }
  // Two sweeps approximate distance to the silhouette edge, including the edges of any holes.
  for (const sign of [1, -1]) {
    const startY = sign > 0 ? y0 : y1, endY = sign > 0 ? y1 : y0;
    const startZ = sign > 0 ? z0 : z1, endZ = sign > 0 ? z1 : z0;
    for (let z = startZ; z !== endZ + sign; z += sign) for (let y = startY; y !== endY + sign; y += sign) {
      const q = y + ny * z, row = q - sign * ny;
      let d = distance[q];
      if (y !== startY) d = Math.min(d, distance[q - sign] + 1);
      if (z !== startZ) {
        d = Math.min(d, distance[row] + 1);
        if (y !== startY) d = Math.min(d, distance[row - sign] + diagonal);
        if (y !== endY) d = Math.min(d, distance[row + sign] + diagonal);
      }
      distance[q] = d;
    }
  }
  const columns = [];
  for (let y = y0; y <= y1; y++) {
    let low = z1 + 1;
    for (let z = z0; z <= z1; z++) {
      const q = y + ny * z;
      if (!shadow[q] && distance[q] > grow) continue;
      low = Math.min(low, z);
      columns.push(q);
    }
    if (mount === 'floor' && low <= z1) for (let z = first[2]; z < low; z++) columns.push(y + ny * z);
  }
  return { columns, distance, grow, rear, height };
}

function bodyDistance({ dims: [nx, ny, nz], solid }, radius) {
  const slab = nx * ny, distance = new Uint16Array(solid.length), queue = new Int32Array(solid.length);
  let head = 0, tail = 0;
  for (let q = 0; q < solid.length; q++) if (solid[q] === 255) {
    distance[q] = 1;
    queue[tail++] = q;
  }
  // Spread outward through voxel faces only as far as the distance used to screen incident paths.
  function visit(q, d) {
    if (distance[q]) return;
    distance[q] = d;
    queue[tail++] = q;
  }
  while (head < tail) {
    const q = queue[head++], d = distance[q] + 1;
    if (d > radius + 1) break;
    const x = q % nx, y = Math.floor(q / nx) % ny, z = Math.floor(q / slab);
    if (x > 0) visit(q - 1, d);
    if (x < nx - 1) visit(q + 1, d);
    if (y > 0) visit(q - nx, d);
    if (y < ny - 1) visit(q + nx, d);
    if (z > 0) visit(q - slab, d);
    if (z < nz - 1) visit(q + slab, d);
  }
  return distance;
}

function randomSource() {
  let state = 0x6d2b79f5;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function jitterGrid(x, y0, y1, z0, z1, count, random) {
  if (!count) return [];
  const rows = clamp(Math.round(Math.sqrt(count * (z1 - z0) / (y1 - y0))), 1, count), seeds = [];
  for (let row = 0; row < rows; row++) {
    const cols = Math.floor((row + 1) * count / rows) - Math.floor(row * count / rows);
    for (let col = 0; col < cols; col++) {
      const y = lerp(y0, y1, (col + 0.15 + 0.7 * random()) / cols);
      const z = lerp(z0, z1, (row + 0.15 + 0.7 * random()) / rows);
      seeds.push({ x, y, z, time: 0 });
    }
  }
  return seeds;
}

function inletSeeds(lo, hi, ny, part, count, random) {
  const focus = part ? Math.round(0.7 * count) : 0;
  const seeds = [];
  if (focus) {
    const { near, columns, y0, y1, z0, z1 } = part;
    const area = (y1 - y0 + 1) * (z1 - z0 + 1);
    const trials = Math.ceil(focus * Math.min(8, 1.25 * area / columns.length));
    const inside = jitterGrid(lo[0], Math.max(lo[1], y0 - 0.5), Math.min(hi[1], y1 + 0.5),
      Math.max(lo[2], z0 - 0.5), Math.min(hi[2], z1 + 0.5), trials, random)
      .filter(({ y, z }) => near[clamp(voxel(y), y0, y1) + ny * clamp(voxel(z), z0, z1)]);
    const take = Math.min(inside.length, focus);
    for (let n = 0; n < take; n++) seeds.push(inside[Math.floor((n + random()) * inside.length / take)]);
    const remaining = focus - take;
    for (let n = 0; n < remaining; n++) {
      const q = columns[Math.floor((n + random()) * columns.length / remaining)];
      const y = q % ny, z = Math.floor(q / ny);
      seeds.push(...jitterGrid(lo[0], Math.max(lo[1], y - 0.5), Math.min(hi[1], y + 0.5),
        Math.max(lo[2], z - 0.5), Math.min(hi[2], z + 0.5), 1, random));
    }
  }
  return seeds.concat(jitterGrid(lo[0], lo[1], hi[1], lo[2], hi[2], count - focus, random));
}

// Farthest-point sampling keeps seeds apart. A higher weight spends more of the seed budget near the outline.
function* spreadSeeds(candidates, random) {
  const nearest = new Float64Array(candidates.length).fill(Infinity);
  let index = Math.floor(random() * candidates.length);
  while (index >= 0 && index < candidates.length) {
    const seed = candidates[index];
    nearest[index] = 0;
    yield seed;
    index = -1;
    let farthest = 0;
    for (let i = 0; i < candidates.length; i++) {
      const { x, y, z, weight = 1 } = candidates[i];
      nearest[i] = Math.min(nearest[i], (x - seed.x) ** 2 + (y - seed.y) ** 2 + (z - seed.z) ** 2);
      const score = weight * nearest[i];
      if (score > farthest) { farthest = score; index = i; }
    }
  }
}

function dragInletSeeds(lo, hi, ny, { columns, distance, grow }, count, random) {
  const cells = Math.min(columns.length, 12 * count), perCell = Math.ceil(12 * count / cells);
  const candidates = [];
  for (let i = 0; i < cells; i++) {
    const q = columns[Math.floor((i + random()) * columns.length / cells)];
    const y = q % ny, z = Math.floor(q / ny), weight = 1 + 3 * Math.max(0, 1 - distance[q] / (grow + 1));
    for (const seed of jitterGrid(lo[0], Math.max(lo[1], y - 0.5), Math.min(hi[1], y + 0.5),
      Math.max(lo[2], z - 0.5), Math.min(hi[2], z + 0.5), perCell, random)) candidates.push({ ...seed, weight });
  }
  return spreadSeeds(candidates, random);
}

function speedSquared(U, q) {
  const u = U[3 * q], v = U[3 * q + 1], w = U[3 * q + 2];
  return u * u + v * v + w * w;
}

function* dragInletPaths(volume, seeds, part, grid, speed, count, trace, random) {
  const { dims: [nx], U } = volume, { columns, rear, height, grow } = part;
  const distance = bodyDistance(volume, Math.max(1, grow)), wakeColumns = new Set(columns), paths = [];
  const close = 1 + Math.max(1, Math.round(0.06 * height)), slow = (dragWakeSpeed * speed) ** 2;
  // Inlet flow can bend well clear of the part even when the seed projects onto its silhouette.
  for (const seed of seeds) {
    const path = trace(seed);
    if (path.length < 2) continue;
    let nearest = Infinity, inWake = false;
    for (const { x, y, z } of path) {
      const q = grid.cell(x, y, z), i = q % nx;
      if (distance[q]) nearest = Math.min(nearest, distance[q]);
      if (i > rear && i <= rear + height && wakeColumns.has(Math.floor(q / nx)) && speedSquared(U, q) < slow) inWake = true;
    }
    if (!Number.isFinite(nearest) && !inWake) continue;
    const weight = seed.weight * (nearest <= close || inWake ? 3 : 1) * (path.at(-1).x >= rear ? 1.5 : 1);
    paths.push({ ...seed, path, weight });
    if (paths.length === 2 * count) break;
  }
  for (const { path } of spreadSeeds(paths, random)) yield path;
}

function inletSpeed(grid, solid, lo, hi, first, last) {
  const velocity = [];
  let sum = 0, samples = 0;
  for (let j = first[1]; j <= last[1]; j++) for (let k = first[2]; k <= last[2]; k++) {
    const y = clamp(j, lo[1], hi[1]), z = clamp(k, lo[2], hi[2]);
    if (solid[grid.cell(lo[0], y, z)] === 255) continue;
    const speed = grid.sample(lo[0], y, z, velocity);
    if (Number.isFinite(speed)) { sum += speed; samples++; }
  }
  return samples ? sum / samples : 0;
}

function wakeSeeds({ dims: [nx, ny], U, solid }, part, lo, hi, speed, count, random, limit) {
  const { rear, height, columns } = part, seeds = [];
  const last = Math.min(nx - 1, Math.floor(hi[0]), rear + height);
  const min = (0.002 * speed) ** 2, max = (limit * speed) ** 2;
  let seen = 0;
  // A bounded reservoir spreads candidate seeds through the slow air behind the projected part.
  for (const yz of columns) {
    const y = yz % ny, z = Math.floor(yz / ny);
    if (y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) continue;
    for (let x = rear + 1; x <= last; x++) {
      const q = x + nx * yz;
      if (solid[q] === 255) continue;
      const s2 = speedSquared(U, q);
      if (!(s2 >= min && s2 < max)) continue;
      const slot = seen < count ? seen : Math.floor(random() * (seen + 1));
      seen++;
      if (slot < count) seeds[slot] = { x, y, z, time: 0 };
    }
  }
  return seeds;
}

function tracer(grid, lo, hi, metres, minSpeed, hasPart) {
  const velocity = [];
  return (seed, direction, maxPoints, timeLimit) => {
    const path = [seed];
    while (path.length < maxPoints) {
      const a = path.at(-1), { x, y, z, time } = a;
      const s1 = grid.sample(x, y, z, velocity);
      if (!(s1 >= minSpeed)) break;
      const kx1 = velocity[0] / s1, ky1 = velocity[1] / s1, kz1 = velocity[2] / s1;
      let next, fraction;
      // Integrate the unit tangent and dt/ds together with RK4. Near a wall or stagnation point, shorten the step.
      for (let h = step; h >= step / 128; h /= 2) {
        const half = direction * h / 2, full = direction * h;
        const s2 = grid.sample(x + half * kx1, y + half * ky1, z + half * kz1, velocity);
        if (!(s2 >= minSpeed)) continue;
        const kx2 = velocity[0] / s2, ky2 = velocity[1] / s2, kz2 = velocity[2] / s2;
        const s3 = grid.sample(x + half * kx2, y + half * ky2, z + half * kz2, velocity);
        if (!(s3 >= minSpeed)) continue;
        const kx3 = velocity[0] / s3, ky3 = velocity[1] / s3, kz3 = velocity[2] / s3;
        const s4 = grid.sample(x + full * kx3, y + full * ky3, z + full * kz3, velocity);
        if (!(s4 >= minSpeed)) continue;
        const dx = full / 6 * (kx1 + 2 * (kx2 + kx3) + velocity[0] / s4);
        const dy = full / 6 * (ky1 + 2 * (ky2 + ky3) + velocity[1] / s4);
        const dz = full / 6 * (kz1 + 2 * (kz2 + kz3) + velocity[2] / s4);
        // Opposing stage tangents can cancel across a reversal, hiding the still air between them.
        if (dx * dx + dy * dy + dz * dz < (0.75 * h) ** 2) continue;
        const dt = metres * h / 6 * (1 / s1 + 2 / s2 + 2 / s3 + 1 / s4);
        fraction = Math.min(1, (timeLimit - time) / dt,
          dx ? ((dx > 0 ? hi[0] : lo[0]) - x) / dx : Infinity,
          dy ? ((dy > 0 ? hi[1] : lo[1]) - y) / dy : Infinity,
          dz ? ((dz > 0 ? hi[2] : lo[2]) - z) / dz : Infinity);
        if (fraction * h < 1e-8) break;
        const b = { x: clamp(x + fraction * dx, lo[0], hi[0]), y: clamp(y + fraction * dy, lo[1], hi[1]),
          z: clamp(z + fraction * dz, lo[2], hi[2]), time: time + fraction * dt };
        if (hasPart && !grid.clear(a, b)) continue;
        if (!(grid.sample(b.x, b.y, b.z, velocity) >= minSpeed)) continue;
        next = b;
        break;
      }
      if (!next) break;
      path.push(next);
      if (fraction < 1) break;
    }
    return path;
  };
}

function thinner(lo, hi, count) {
  const edge = Math.max(0.5, 0.55 * Math.sqrt((hi[1] - lo[1]) * (hi[2] - lo[2]) / count));
  const nx = 1 + Math.floor((hi[0] - lo[0]) / edge), ny = 1 + Math.floor((hi[1] - lo[1]) / edge);
  const occupied = new Set();
  return (path) => {
    const cells = path.map(({ x, y, z }) => Math.floor((x - lo[0]) / edge) + nx *
      (Math.floor((y - lo[1]) / edge) + ny * Math.floor((z - lo[2]) / edge)));
    let shared = 0;
    for (const cell of cells) if (occupied.has(cell)) shared++;
    if (shared >= 0.75 * cells.length) return false;
    for (const cell of cells) occupied.add(cell);
    return true;
  };
}

function resample(path, grid, minSpeed, hasPart) {
  // Equal steps in weighted arc length concentrate points where the tangent changes more quickly.
  const end = path.length - 1, distance = new Float64Array(path.length), turn = new Float64Array(path.length);
  let ux = 0, uy = 0, uz = 0;
  for (let i = 1; i <= end; i++) {
    const a = path[i - 1], b = path[i], dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const length = Math.hypot(dx, dy, dz), x = dx / length, y = dy / length, z = dz / length;
    distance[i] = length;
    if (i > 1) turn[i - 1] = Math.hypot(x - ux, y - uy, z - uz);
    ux = x; uy = y; uz = z;
  }
  for (let i = 1; i <= end; i++) distance[i] = distance[i - 1] + distance[i] * (1 + 2 * Math.max(turn[i - 1], turn[i]));
  const points = [path[0]], velocity = [];
  let i = 1;
  for (let n = 1; n < end; n++) {
    const at = n * distance[end] / end;
    while (distance[i] < at) i++;
    const a = path[i - 1], b = path[i], f = (at - distance[i - 1]) / (distance[i] - distance[i - 1]);
    const p = { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f), time: lerp(a.time, b.time, f) };
    if (!(grid.sample(p.x, p.y, p.z, velocity) >= minSpeed) || (hasPart && !grid.clear(points.at(-1), p))) return path;
    points.push(p);
  }
  if (hasPart && !grid.clear(points.at(-1), path[end])) return path;
  points.push(path[end]);
  return points;
}

export function traceStreamlines(volume, { box, physics = 'heat', count = physics === 'drag' ? 160 : 300,
  maxPoints = 600, Tin, U, mount }) {
  const { origin, spacing, dims, solid } = volume;
  const lines = [];
  if (count < 1 || maxPoints < 2) return { lines };
  const lo = box.lo.map((v, i) => (v - origin[i]) / spacing), hi = box.hi.map((v, i) => (v - origin[i]) / spacing);
  const first = lo.map((v, i) => clamp(voxel(v), 0, dims[i] - 1));
  const last = hi.map((v, i) => clamp(Math.ceil(v + 0.5) - 1, first[i], dims[i] - 1));
  const grid = field(volume), drag = physics === 'drag';
  const speed = drag && U > 0 ? U : inletSpeed(grid, solid, lo, hi, first, last);
  if (!(speed > 0)) return { lines };
  const silhouette = partShadow(volume, first, last), ny = dims[1], random = randomSource();
  if (drag && !silhouette) return { lines };
  const part = silhouette && (drag ? dragShadow(silhouette, first, last, ny, mount) : heatShadow(silhouette, first, last, ny));
  const minSpeed = 0.002 * speed, metres = spacing * 0.001;
  const timeLimit = 10 * Math.max(hi[0] - lo[0], step * (maxPoints - 1)) * metres / speed;
  const trace = tracer(grid, lo, hi, metres, minSpeed, Boolean(part)), keep = thinner(lo, hi, count), velocity = [];
  const position = (v, i) => clamp(origin[i] + spacing * v, box.lo[i], box.hi[i]);
  function add(path, thin = true) {
    if (path.length < 2 || (thin && !keep(path))) return false;
    const points = resample(path, grid, minSpeed, Boolean(part));
    lines.push(points.map(({ x, y, z, time }) => {
      const speed = grid.sample(x, y, z, velocity, !drag);
      return { x: position(x, 0), y: position(y, 1), z: position(z, 2), time, speed, T: drag ? Tin : velocity[3] };
    }));
    return true;
  }

  const downstream = (seed) => trace(seed, 1, maxPoints, timeLimit);
  if (drag) {
    const seeds = dragInletSeeds(lo, hi, ny, part, count, random);
    for (const path of dragInletPaths(volume, seeds, part, grid, speed, count, downstream, random)) {
      add(path, false);
      if (lines.length === count) break;
    }
  } else {
    for (const seed of inletSeeds(lo, hi, ny, part, count, random)) add(downstream(seed));
  }
  if (part) {
    const extras = drag ? 26 : Math.min(12, Math.ceil(count * 0.05));
    const candidates = wakeSeeds(volume, part, lo, hi, speed, 8 * extras, random, drag ? dragWakeSpeed : 0.15);
    // Prefer reverse flow so slow air at the floor leaves room for seeds in the recirculating wake.
    if (drag) for (const seed of candidates) seed.weight = volume.U[3 * grid.cell(seed.x, seed.y, seed.z)] < 0 ? 4 : 1;
    // Keep the wake traces local so their recirculation stays visible among the incident lines.
    const budget = drag ? Math.min(maxPoints, 8 * part.height + 1) : maxPoints;
    let added = 0;
    for (const seed of drag ? spreadSeeds(candidates, random) : candidates) {
      const back = trace(seed, -1, Math.ceil(budget / 2), timeLimit / 2), elapsed = back.at(-1).time;
      const forward = trace(seed, 1, budget - back.length + 1, timeLimit - elapsed);
      const path = back.reverse().map((p) => ({ ...p, time: elapsed - p.time }));
      for (let i = 1; i < forward.length; i++) path.push({ ...forward[i], time: elapsed + forward[i].time });
      if (add(path, !drag) && ++added === extras) break;
    }
  }
  return { lines };
}

export function encodeStreamlines(lines) {
  const nl = lines.length, np = lines.reduce((sum, line) => sum + line.length, 0);
  const positions = 12 + 4 * (nl + 1), times = positions + 12 * np, speeds = times + 4 * np, temperatures = speeds + 4 * np;
  const buffer = Buffer.allocUnsafe(temperatures + 4 * np);
  buffer.write('STR1', 0, 4, 'ascii'); buffer.writeUInt32LE(nl, 4); buffer.writeUInt32LE(np, 8);
  let n = 0;
  for (let i = 0; i < nl; i++) {
    buffer.writeUInt32LE(n, 12 + 4 * i);
    for (const { x, y, z, time, speed, T } of lines[i]) {
      buffer.writeFloatLE(x, positions + 12 * n); buffer.writeFloatLE(y, positions + 12 * n + 4);
      buffer.writeFloatLE(z, positions + 12 * n + 8); buffer.writeFloatLE(time, times + 4 * n);
      buffer.writeFloatLE(speed, speeds + 4 * n); buffer.writeFloatLE(T, temperatures + 4 * n);
      n++;
    }
  }
  buffer.writeUInt32LE(np, 12 + 4 * nl);
  return buffer;
}

export function decodeStreamlines(buffer) {
  if (buffer.length < 16 || buffer.toString('ascii', 0, 4) !== 'STR1') throw new Error('Invalid STR1 header.');
  const nl = buffer.readUInt32LE(4), np = buffer.readUInt32LE(8);
  const positions = 12 + 4 * (nl + 1), times = positions + 12 * np, speeds = times + 4 * np, temperatures = speeds + 4 * np;
  if (buffer.length !== temperatures + 4 * np || buffer.readUInt32LE(12) !== 0 || buffer.readUInt32LE(positions - 4) !== np) {
    throw new Error('Invalid STR1 length or offsets.');
  }
  const lines = [];
  let n = 0;
  for (let i = 0; i < nl; i++) {
    const end = buffer.readUInt32LE(16 + 4 * i), line = [];
    if (end < n || end > np) throw new Error('Invalid STR1 offsets.');
    for (; n < end; n++) line.push({
      x: buffer.readFloatLE(positions + 12 * n), y: buffer.readFloatLE(positions + 12 * n + 4),
      z: buffer.readFloatLE(positions + 12 * n + 8), time: buffer.readFloatLE(times + 4 * n),
      speed: buffer.readFloatLE(speeds + 4 * n), T: buffer.readFloatLE(temperatures + 4 * n),
    });
    lines.push(line);
  }
  return lines;
}
