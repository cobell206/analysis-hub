// Fit simple surfaces to the points of one CAD face, using triangle normals for orientation.
export const add = (a, b) => a.map((x, i) => x + b[i]);
export const sub = (a, b) => a.map((x, i) => x - b[i]);
export const scale = (a, k) => a.map(x => x === 0 ? 0 : x * k);
export const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
export const cross = (a, b) => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
export const length = a => Math.hypot(...a);
const unit = a => scale(a, 1 / length(a));
const mean = points => scale(points.reduce(add), 1 / points.length);
const basis = [[1,0,0], [0,1,0], [0,0,1]];

// The rows include the right hand side last. Reject a missing direction instead of
// guessing a radius from points on a line or an axis from just one ring.
function solve(rows) {
  const n = rows[0].length - 1;
  const m = Array.from({ length: n }, () => new Float64Array(n + 1));
  for (const row of rows) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= n; j++) m[i][j] += row[i] * row[j];
    }
  }
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(m[j][i]) > Math.abs(m[pivot][i])) pivot = j;
    if (Math.abs(m[pivot][i]) < rows.length * 1e-13) return null;
    [m[i], m[pivot]] = [m[pivot], m[i]];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const factor = m[j][i] / m[i][i];
      for (let k = i; k <= n; k++) m[j][k] -= factor * m[i][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

// Rotate away the off-diagonal entries of a symmetric 3 by 3 matrix.
function directions(matrix) {
  const vectors = basis.map(v => [...v]);
  for (let step = 0; step < 30; step++) {
    let i = 0, j = 1;
    for (const [a, b] of [[0,2], [1,2]]) {
      if (Math.abs(matrix[a][b]) > Math.abs(matrix[i][j])) [i, j] = [a, b];
    }
    if (Math.abs(matrix[i][j]) < 1e-14) break;
    const angle = Math.atan2(2 * matrix[i][j], matrix[i][i] - matrix[j][j]) / 2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const rotate = (a, b) => [c*a + s*b, c*b - s*a];
    for (const row of matrix) [row[i], row[j]] = rotate(row[i], row[j]);
    for (let k = 0; k < 3; k++) [matrix[i][k], matrix[j][k]] = rotate(matrix[i][k], matrix[j][k]);
    for (let k = 0; k < 3; k++) [vectors[i][k], vectors[j][k]] = rotate(vectors[i][k], vectors[j][k]);
  }
  return [0,1,2].sort((a,b) => matrix[a][a] - matrix[b][b]).map(i => vectors[i]);
}

function axes(points, normals) {
  // On a surface of revolution the quadratic has two equal transverse
  // coefficients. Its smallest direction is the axis for cylinders and cones.
  const q = solve(points.map(([x,y,z]) => [x*x, y*y, z*z, 2*x*y, 2*x*z, 2*y*z, x, y, z, 1]));
  const candidates = [];
  if (q) {
    const [a,b,c,d,e,f] = q;
    candidates.push(directions([[a,d,e], [d,b,f], [e,f,c]])[0]);
  }
  // Two rings can leave the quadratic underdetermined. For a cylinder the
  // normals are perpendicular to the axis. For a cone their differences are.
  const meanNormal = mean(normals);
  for (const samples of [normals, normals.map(n => sub(n, meanNormal)), points]) {
    const matrix = basis.map((_, i) => basis.map((_, j) => samples.reduce((sum, p) => sum + p[i]*p[j], 0)));
    const dirs = directions(matrix);
    candidates.push(...(samples === points ? dirs : [dirs[0]]));
  }
  return candidates;
}

function revolution(points, axis, cone) {
  const u = unit(cross(axis, Math.abs(axis[0]) < 0.8 ? basis[0] : basis[1]));
  const v = cross(axis, u);
  const rows = points.map(p => {
    const x = dot(p,u), y = dot(p,v), z = dot(p,axis);
    return [2*x, 2*y, 1, ...(cone ? [z,z*z] : []), x*x + y*y];
  });
  const fit = solve(rows) ?? (cone && solve(rows.map(([x,y,c,z,,r]) => [x,y,c,z,r])));
  if (!fit) return null;
  const [a,b,c,d = 0] = fit;
  const origin = add(scale(u,a), scale(v,b));
  let radius = Math.sqrt(c + a*a + b*b), slope = d / (2*radius);
  if (cone && fit.length === 4) {
    // With just two heights the squared radius has no unique quadratic fit.
    const heights = rows.map(row => row[3]);
    const lo = Math.min(...heights), hi = Math.max(...heights);
    const bottom = Math.sqrt(radius*radius + d*lo), top = Math.sqrt(radius*radius + d*hi);
    slope = (top - bottom) / (hi - lo);
    radius = bottom - lo*slope;
  }
  if (!(radius > 0) || (cone && Math.abs(slope) < 1e-5)) return null;
  return { axis, origin, radius, slope };
}

export function fitFace(points, facets, centre, span) {
  const normal = unit(facets.map(t => t.vector).reduce(add));
  // STEP vertices are on the surface even when a flat triangle cuts a chord.
  // Allow 0.01% of the face span for CAD and meshing noise, with a 1 micron
  // floor for small faces. Check every point so a local cut cannot hide in a mean.
  const tolerance = Math.max(0.001, span * 1e-4) / span;
  const local = points.map(p => scale(sub(p, centre), 1 / span));
  if (local.every(p => Math.abs(dot(p, normal)) <= tolerance) &&
      facets.every(t => dot(t.normal, normal) > 0.999)) return { type: 'plane', normal };
  if (points.length < 6) return { type: 'other' };

  const candidates = axes(local, facets.map(t => t.normal));
  for (const cone of [false, true]) {
    for (const axis of candidates) {
      const fit = revolution(local, axis, cone);
      if (!fit) continue;
      const { origin, radius, slope } = fit;
      const radial = p => sub(sub(p,origin), scale(axis,dot(p,axis)));
      if (!local.every(p => Math.abs(length(radial(p)) - radius - slope*dot(p,axis)) <= tolerance)) continue;
      const signed = facets.reduce((sum, t) => sum + dot(t.vector, radial(scale(sub(t.centre,centre), 1/span))), 0);
      const direction = axis.find(x => Math.abs(x) > 1e-8) < 0 ? -1 : 1;
      return { type: cone ? 'cone' : 'cylinder', axis: scale(axis,direction), radius: radius * span,
        origin: add(centre, scale(origin,span)), concave: signed < 0, ...(cone && { slope: slope * direction }) };
    }
  }
  const sphere = solve(local.map(p => [...scale(p,2), 1, dot(p,p)]));
  if (sphere) {
    const origin = sphere.slice(0,3), radius = Math.sqrt(sphere[3] + dot(origin,origin));
    if (local.every(p => Math.abs(length(sub(p,origin)) - radius) <= tolerance)) {
      // Outward normals of a ball point away from its centre. A socket's point toward it.
      const signed = facets.reduce((sum, t) => sum + dot(t.vector, sub(scale(sub(t.centre,centre), 1/span), origin)), 0);
      return { type: 'sphere', radius: radius * span, origin: add(centre, scale(origin,span)), concave: signed < 0 };
    }
  }
  return { type: 'other' };
}
