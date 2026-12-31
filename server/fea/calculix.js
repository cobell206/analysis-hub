// Consistent surface loads, linear static steps and CalculiX results.
import { cross, dot, sub, surfaceMesh } from './mesh.js';

export const balanceMessage = 'reactions do not balance the loads';
const zero = () => [0,0,0];
const scale = (a, k) => a.map(v => v*k);
const add = (a, b, k = 1) => {
  for (let i = 0; i < 3; i++) a[i] += k*b[i];
};
const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const token = name => String(name).replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);

function select(faces, tags) {
  const wanted = new Set(tags);
  const selected = faces.filter(f => wanted.has(f.tag));
  if (!selected.length || new Set(selected.map(f => f.tag)).size !== wanted.size) throw Error('surface not found');
  return selected;
}

// A fixed patch must prevent all six rigid motions of each separate solid.
function supports({ points, tets, faces }, groups) {
  const fixed = new Set();
  for (const group of groups) {
    if (group.type !== 'fixed') throw Error('invalid support');
    for (const { nodes } of select(faces, group.tags)) for (const n of nodes) fixed.add(n);
  }
  const parent = points.map((_,i) => i);
  function root(n) {
    while (parent[n] !== n) {
      parent[n] = parent[parent[n]];
      n = parent[n];
    }
    return n;
  }
  for (const tet of tets) {
    for (const n of tet) parent[root(n)] = root(tet[0]);
  }
  const bodies = new Map();
  for (const tet of tets) bodies.set(root(tet[0]), []);
  for (const n of fixed) bodies.get(root(n)).push(n);
  for (const nodes of bodies.values()) {
    const origin = points[nodes[0]];
    const axis = nodes.length > 1 && sub(points[nodes[1]], origin);
    if (!axis || !nodes.some(n => Math.hypot(...cross(axis, sub(points[n], origin))) > 0)) {
      throw Error('unsupported part (free to move)');
    }
  }
  return fixed;
}

// Six points integrate quartics exactly, including the product of a quadratic
// shape function and a linear force field on a straight-sided triangle.
const quadrature = [
  [0.445948490915965, 0.223381589678011],
  [0.091576213509771, 0.109951743655322],
].flatMap(([a, weight]) => [0,1,2].map(k => {
  const l = [0,1,2].map(i => i === k ? 1-2*a : a);
  const shape = l => {
    const [a,b,c] = l;
    return [a*(2*a-1), b*(2*b-1), c*(2*c-1), 4*a*b, 4*b*c, 4*c*a];
  };
  const gradient = d => {
    const [a,b,c] = l, [x,y,z] = d;
    return [(4*a-1)*x, (4*b-1)*y, (4*c-1)*z, 4*(a*y+b*x), 4*(b*z+c*y), 4*(c*x+a*z)];
  };
  return { weight, basis: shape(l), dr: gradient([-1,1,0]), ds: gradient([-1,0,1]) };
}));

function integrate(points, faces, visit) {
  for (const { nodes } of faces) {
    const p = nodes.map(n => points[n]);
    function interpolate(weights) {
      const v = zero();
      weights.forEach((w,i) => add(v, p[i], w));
      return v;
    }
    for (const { weight, basis, dr, ds } of quadrature) {
      const normal = scale(cross(interpolate(dr), interpolate(ds)), weight/2);
      visit(nodes, basis, interpolate(basis), normal, Math.hypot(...normal));
    }
  }
}

function rotation(points, faces, centre, torque) {
  // For traction w × r the torque is the area inertia tensor times w.
  const inertia = [zero(), zero(), zero()];
  integrate(points, faces, (_nodes, _basis, p, _normal, area) => {
    const r = sub(p, centre);
    for (let i = 0; i < 3; i++) {
      inertia[i][i] += area*dot(r,r);
      add(inertia[i], r, -area*r[i]);
    }
  });
  const [a,b,c] = inertia;
  const rows = [cross(b,c), cross(c,a), cross(a,b)];
  const det = dot(a, rows[0]);
  if (!(det > 0)) throw Error('invalid moment surface');
  return rows.map(row => dot(row, torque)/det);
}

export function nodalLoads({ points, faces }, loads) {
  const forces = new Map();
  for (const load of loads) {
    const selected = select(faces, load.tags);
    const { type, value, vector: target, about } = load;
    if (type === 'pressure' ? !Number.isFinite(value) :
      !['force','moment'].includes(type) || !vector(target) || (type === 'moment' && !vector(about))) {
      throw Error('invalid load');
    }
    let area = 0;
    const centre = zero();
    integrate(points, selected, (_nodes, _basis, p, _normal, da) => {
      area += da;
      add(centre, p, da);
    });
    if (!(area > 0)) throw Error('invalid load surface');
    const centroid = scale(centre, 1/area);
    // A couple has the same moment about every point, including the requested origin.
    const w = type === 'moment' && rotation(points, selected, centroid, target);
    integrate(points, selected, (nodes, basis, p, normal, da) => {
      const force = type === 'pressure' ? scale(normal, -value) :
        type === 'force' ? scale(target, da/area) : scale(cross(w, sub(p, centroid)), da);
      nodes.forEach((n,i) => {
        if (!forces.has(n)) forces.set(n, zero());
        add(forces.get(n), force, basis[i]);
      });
    });
  }
  return forces;
}

export function writeDeck(mesh, request, solver) {
  const { E, nu, name } = request.material;
  if (!Number.isFinite(E) || E <= 0 || !Number.isFinite(nu) || nu <= -1 || nu >= 0.5) throw Error('invalid material');
  if (!['direct','iterative'].includes(solver)) throw Error('invalid solver');
  if (!request.cases.length) throw Error('no load cases');
  const fixed = supports(mesh, request.supports);
  const material = 'MAT_' + token(name);
  const lines = ['*NODE'];
  for (let n = 1; n < mesh.points.length; n++) lines.push([n, ...mesh.points[n].map(v => v.toExponential(11))].join(', '));
  lines.push('*ELEMENT, TYPE=C3D10, ELSET=BODY');
  mesh.tets.forEach((tet,i) => {
    if (tet.length !== 10) throw Error('meshing failed');
    lines.push([i+1, ...tet.slice(0,8), tet[9], tet[8]].join(', '));
  });
  lines.push('*NSET, NSET=FIX');
  for (const n of fixed) lines.push(String(n));
  lines.push('*MATERIAL, NAME=' + material, '*ELASTIC', E + ', ' + nu,
    '*SOLID SECTION, ELSET=BODY, MATERIAL=' + material, '*BOUNDARY', 'FIX, 1, 3');
  const cases = request.cases.map(({ name, loads }, i) => {
    const forces = nodalLoads(mesh, loads);
    lines.push('** CASE_' + (i+1) + '_' + token(name), '*STEP',
      '*STATIC, SOLVER=' + (solver === 'direct' ? 'SPOOLES' : 'ITERATIVE CHOLESKY'), '*CLOAD, OP=NEW');
    for (const [n, force] of forces) {
      force.forEach((v,k) => {
        if (v) lines.push([n, k+1, v.toExponential(11)].join(', '));
      });
    }
    lines.push('*NODE FILE', 'U', '*EL FILE', 'S', '*NODE PRINT, NSET=FIX', 'RF', '*END STEP');
    return { name, forces };
  });
  return { deck: lines.join('\n') + '\n', fixed, cases };
}

function readForces(dat, fixed) {
  const steps = [];
  let forces;
  for (const line of dat.split(/\r?\n/)) {
    if (/^\s*forces?\s*\(.*\bFIX\b/i.test(line)) {
      forces = new Map();
      steps.push(forces);
    } else if (/[a-df-z]/i.test(line)) {
      // Each step starts with its own heading, which ends the table before it.
      forces = null;
    } else if (forces && line.trim()) {
      const [n, ...f] = line.trim().split(/\s+/).map(Number);
      if (!fixed.has(n) || !vector(f) || forces.has(n)) throw Error('invalid reactions');
      forces.set(n, f);
    }
  }
  if (steps.some(step => step.size !== fixed.size)) throw Error('missing reactions');
  return steps;
}

function balance(points, appliedLoads, external) {
  const applied = zero(), reactions = zero(), torque = zero();
  const origin = points[external.keys().next().value];
  let forceScale = 0, torqueScale = 0;
  for (const [n, f] of appliedLoads) {
    add(applied, f);
    const m = cross(sub(points[n], origin), f);
    add(torque, m);
    forceScale += Math.hypot(...f);
    torqueScale += Math.hypot(...m);
  }
  // RF includes the applied force at a constrained node.
  const appliedTorque = Math.hypot(...torque);
  for (const [n, f] of external) {
    const reaction = sub(f, appliedLoads.get(n) ?? zero());
    add(reactions, reaction);
    add(torque, cross(sub(points[n], origin), reaction));
  }
  const residual = Math.hypot(...sub(reactions, scale(applied,-1)));
  // Roundoff in a self-balanced load is not a meaningful reference force.
  const net = Math.hypot(...applied);
  const forceReference = net > 1e-10*forceScale ? net : forceScale;
  // Reactions are printed to seven digits. A load whose line of action nearly
  // passes through the reference node has almost no moment to compare with, so
  // the moment also gets a floor of the force scale times the part size.
  let low = points[1], high = points[1];
  for (const p of points.slice(1)) {
    low = low.map((v,i) => Math.min(v, p[i]));
    high = high.map((v,i) => Math.max(v, p[i]));
  }
  const floor = 1e-3*forceScale*Math.hypot(...sub(high, low));
  const torqueReference = Math.max(appliedTorque > 1e-10*torqueScale ? appliedTorque : torqueScale, floor);
  const imbalance = Math.max(residual/(forceReference || 1), Math.hypot(...torque)/(torqueReference || forceScale || 1));
  if (!(imbalance <= 0.01)) throw Object.assign(Error(balanceMessage), { imbalance });
  return { applied, reactions, imbalance };
}

function vonMises([xx,yy,zz,xy,yz,zx]) {
  return Math.sqrt(((xx-yy)**2 + (yy-zz)**2 + (zz-xx)**2)/2 + 3*(xy**2 + yz**2 + zx**2));
}

// Nodes on edges where two faces meet at a sharp inside corner. Linear stress
// has no limit there: it climbs with every finer mesh, so it is never a result.
function insideCorners({ points, faces }) {
  const edges = new Map(), sharp = new Set();
  for (const { nodes: [a,b,c,ab,bc,ca] } of faces) {
    const n = cross(sub(points[b], points[a]), sub(points[c], points[a]));
    const normal = scale(n, 1/(Math.hypot(...n) || 1));
    for (const [from, to, middle, other] of [[a,b,ab,c], [b,c,bc,a], [c,a,ca,b]]) {
      const first = edges.get(middle);
      if (!first) {
        edges.set(middle, { normal, from });
        continue;
      }
      // Meshed curves turn by under 26 degrees a facet, so 40 is a real corner.
      const turned = dot(first.normal, normal) < Math.cos(40*Math.PI/180);
      const inside = dot(first.normal, sub(points[other], points[first.from])) > 0;
      if (turned && inside) for (const n of [from, to, middle]) sharp.add(n);
    }
  }
  return sharp;
}

export function peaks(mesh, stress, fixed, size, corners) {
  const near = new Set(fixed), sharp = new Set(corners);
  for (const tet of mesh.tets) {
    if (tet.some(n => fixed.has(n))) for (const n of tet) near.add(n);
    if (tet.some(n => corners.has(n))) for (const n of tet) sharp.add(n);
  }
  const ranked = mesh.points.slice(1).map((_,i) => i+1).sort((a,b) => stress[b] - stress[a]);
  // Supports and corners take three places at most: a part held by many bolt holes would otherwise show nothing else.
  // Those left out still keep their neighbours from passing as peaks of their own.
  const found = [], open = 5, flagged = 3;
  let opens = 0, flags = 0;
  for (const n of ranked) {
    const at = mesh.points[n];
    if (found.some(p => Math.hypot(...sub(p.at, at)) < 3*size)) continue;
    const peak = { stress: stress[n], at, nearSupport: near.has(n), sharpCorner: sharp.has(n) };
    const spoiled = peak.nearSupport || peak.sharpCorner;
    found.push({ ...peak, listed: spoiled ? ++flags <= flagged : ++opens <= open });
    if (opens === open) break;
  }
  return found.filter(p => p.listed).map(({ listed, ...peak }) => peak);
}

// Reads the .frd one line at a time: feed each line to `line`, then call `finish`.
export function resultsReader(mesh, job, dat, size, onStress) {
  const { ids, positions, triangles, faceIds } = surfaceMesh(mesh);
  const forces = readForces(dat, job.fixed), corners = insideCorners(mesh);
  const cases = [], fields = [];
  const count = mesh.points.length;
  let mode, displacement, stress, seen, maximum;
  return {
    line(line) {
      if (line.startsWith(' -4')) {
        mode = line.slice(5,13).trim();
        if (mode === 'DISP') {
          displacement = new Float32Array(positions.length);
          maximum = 0;
        }
        if (mode === 'STRESS') stress = new Float64Array(count);
        seen = new Set();
      } else if (line.startsWith(' -1') && ['DISP','STRESS'].includes(mode)) {
        const n = Number(line.slice(3,13));
        const values = [];
        for (let i = 0; i < (mode === 'DISP' ? 3 : 6); i++) {
          const field = line.slice(13+12*i, 25+12*i).trim();
          values.push(field ? Number(field) : NaN);
        }
        if (!mesh.points[n] || seen.has(n) || !values.every(Number.isFinite)) throw Error('invalid solver results');
        seen.add(n);
        if (mode === 'DISP') {
          maximum = Math.max(maximum, Math.hypot(...values));
          if (ids.has(n)) displacement.set(values, 3*ids.get(n));
        } else {
          stress[n] = vonMises(values);
          // Allow component checks without keeping six more arrays per case.
          onStress?.(mesh.points[n], values, cases.length);
        }
      } else if (line.startsWith(' -3') && ['DISP','STRESS'].includes(mode)) {
        if (seen.size !== count-1) throw Error('missing solver results');
        if (mode === 'STRESS') {
          const step = job.cases[cases.length];
          if (!step || !displacement || !forces[cases.length]) throw Error('missing solver results');
          const top = peaks(mesh, stress, job.fixed, size, corners);
          cases.push({ name: step.name, maxStress: top[0].stress, maxDisplacement: maximum, peaks: top,
            ...balance(mesh.points, step.forces, forces[cases.length]) });
          const surfaceStress = new Float32Array(ids.size);
          for (const [n,i] of ids) surfaceStress[i] = stress[n];
          fields.push({ stress: surfaceStress, displacement });
          displacement = null;
        }
        mode = null;
      }
    },
    finish() {
      if (cases.length !== job.cases.length || cases.length !== forces.length) throw Error('missing solver results');
      return { cases, surface: { positions, triangles, faceIds, cases: fields } };
    },
  };
}

export function readResults(mesh, job, frd, dat, size, onStress) {
  const reader = resultsReader(mesh, job, dat, size, onStress);
  for (const line of frd.split(/\r?\n/)) reader.line(line);
  return reader.finish();
}
