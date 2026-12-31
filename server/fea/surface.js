// Turn tagged triangles into a face table and an outward-facing drawing surface.
import { add, cross, dot, fitFace, length, scale, sub } from './fit.js';

function bounds(points) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  }
  return [lo, hi];
}

// A closed shell surrounds a point if its triangles cover the whole sky from
// that point. This also handles a void inside a solid, where winding reverses.
function contains(shell, point) {
  let angle = 0;
  for (const t of shell) {
    const [a,b,c] = t.points.map(p => sub(p,point));
    const x = length(a), y = length(b), z = length(c);
    angle += Math.atan2(dot(a,cross(b,c)), x*y*z + dot(a,b)*z + dot(a,c)*y + dot(b,c)*x);
  }
  return Math.abs(angle) > Math.PI;
}

function orient(facets, problems) {
  const edges = new Map(), shells = [];
  for (const t of facets) {
    t.links = [];
    for (let i = 0; i < 3; i++) {
      const a = t.ids[i], b = t.ids[(i+1)%3], key = a < b ? a+','+b : b+','+a;
      const edge = edges.get(key);
      if (!edge) edges.set(key, { t, a, count: 1 });
      else {
        const sign = a === edge.a ? -1 : 1;
        t.links.push([edge.t, sign]);
        edge.t.links.push([t, sign]);
        edge.count++;
      }
    }
  }
  let open = false;
  for (const first of facets) {
    if (first.sign) continue;
    const shell = [first], origin = first.points[0];
    let volume = 0, closed = true;
    first.sign = 1;
    for (const t of shell) {
      volume += t.sign * dot(sub(t.centre,origin), t.vector) / 6;
      if (t.links.length !== 3) closed = false;
      for (const [other, sign] of t.links) {
        if (!other.sign) {
          other.sign = t.sign * sign;
          shell.push(other);
        } else if (other.sign !== t.sign) closed = false;
      }
    }
    if (closed) shells.push({ shell, volume, box: bounds(shell.flatMap(t => t.points)) });
    else open = true;
  }
  if (open || [...edges.values()].some(e => e.count !== 2)) problems.push('The mesh does not form a closed solid');
  let volume = 0;
  for (const part of shells) {
    const point = part.shell[0].points[0];
    const depth = shells.filter(other => other !== part &&
      point.every((x,i) => x >= other.box[0][i] && x <= other.box[1][i]) && contains(other.shell, point)).length;
    const sign = depth % 2 ? -1 : 1;
    volume += sign * Math.abs(part.volume);
    if (sign * part.volume < 0) for (const t of part.shell) t.sign *= -1;
  }
  for (const t of facets) {
    if (t.sign < 0) {
      [t.ids[1],t.ids[2]] = [t.ids[2],t.ids[1]];
      t.vector = scale(t.vector,-1);
    }
    t.normal = scale(t.vector, 1 / (2*t.area));
  }
  return volume;
}

function measure(tags, facets, metrics) {
  const vertices = new Set(facets.flatMap(t => t.points));
  const box = bounds(vertices), span = length(sub(...box));
  const area = facets.reduce((sum,t) => sum + t.area, 0);
  const centre = scale(facets.map(t => scale(t.centre,t.area)).reduce(add), 1/area);
  const shape = fitFace([...vertices], facets, centre, span);
  const cad = tags.map(tag => metrics.get(tag));
  const face = { tags, area, centre, bounds: box, ...shape };
  if (cad.every(Boolean)) {
    face.area = cad.reduce((sum,f) => sum + f.area, 0);
    face.centre = scale(cad.map(f => scale(f.centre,f.area)).reduce(add), 1/face.area);
    if (face.type === 'cone') face.radius += face.slope * dot(sub(face.centre,centre), face.axis);
  }
  return { face, facets, vertices };
}

function sameWall(a, b) {
  const f = a.face, g = b.face;
  if (f.concave !== g.concave || length(cross(f.axis,g.axis)) > 1e-4) return false;
  const tolerance = Math.max(0.001, f.radius * 1e-4);
  if (Math.abs(f.radius-g.radius) > tolerance || length(cross(sub(f.origin,g.origin),f.axis)) > tolerance) return false;
  // A rim, square or oblique, is not a seam: only a shared mesh edge that runs
  // along the axis joins two pieces of one wall.
  const edges = b.edges ??= edgeKeys(b.facets);
  for (const [p,q,key] of edgeList(a.facets)) {
    if (!edges.has(key)) continue;
    const along = sub(q,p), size = length(along);
    if (size > 0 && length(cross(along,f.axis)) <= 1e-3*size) return true;
  }
  return false;
}

function* edgeList(facets) {
  for (const t of facets) {
    for (let i = 0; i < 3; i++) {
      const a = t.ids[i], b = t.ids[(i+1)%3];
      yield [t.points[i], t.points[(i+1)%3], a < b ? a+','+b : b+','+a];
    }
  }
}

const edgeKeys = facets => new Set(Array.from(edgeList(facets), edge => edge[2]));

function mergeWalls(parts, metrics) {
  const result = [], used = new Set();
  for (const part of parts) {
    if (used.has(part)) continue;
    const joined = [part];
    if (part.face.type === 'cylinder') {
      for (const wall of joined) {
        for (const other of parts) {
          if (other === part || used.has(other) || other.face.type !== 'cylinder') continue;
          if (sameWall(wall,other)) {
            joined.push(other);
            used.add(other);
          }
        }
      }
    }
    if (joined.length === 1) result.push(part);
    else {
      const tags = joined.map(p => p.face.tags[0]).sort((a,b) => a-b);
      result.push(measure(tags, joined.flatMap(p => p.facets), metrics));
    }
  }
  return result;
}

function groupFaces(faces) {
  const groups = new Map();
  for (const face of faces) {
    const { type, normal, axis, radius, concave } = face;
    const direction = axis ?? normal;
    const index = direction?.findIndex(x => Math.abs(x) > 0.99985);
    const along = index >= 0 ? (normal && normal[index] < 0 ? '-' : '') + 'xyz'[index]
      : direction?.map(x => +x.toFixed(3)).join(', ');
    const name = type === 'cylinder' ? (concave ? 'hole' : 'boss') : type === 'sphere' ? (concave ? 'socket' : 'ball')
      : type === 'other' ? 'other face' : type;
    const detail = [radius && 'Ø'+ +(radius*2).toPrecision(5), along && (normal ? 'facing ' : 'along ')+along]
      .filter(Boolean).join(', ');
    const key = name + ':' + detail;
    if (!groups.has(key)) groups.set(key, { name, detail, members: [] });
    groups.get(key).members.push(face);
  }
  for (const { name, detail, members } of groups.values()) {
    const count = members.length, plural = count === 1 ? '' : name === 'boss' ? 'es' : 's';
    for (const face of members) face.group = count+' '+name+plural+(detail ? ', '+detail : '');
  }
}

const WELD = 1e-8;

// The drawing surface holds single precision positions. Their spacing at the
// part's largest coordinate must stay below the fit tolerance (0.01% of the size).
function precisionProblem(box, size) {
  const reach = Math.max(...box.flat().map(Math.abs));
  const step = reach > 0 ? 2 ** (Math.floor(Math.log2(reach)) - 23) : 0;
  return step > 1e-4 * length(size) ? 'The part is so far from the origin that the drawing loses detail. Move it nearer the origin' : null;
}

// Input faceIds are CAD tags. Output faceIds index the merged faces by their
// one-based ids. Keep doubles until the fit is done, even for a part far from zero.
export function describeMesh({ positions, triangles, faceIds }, { solids = 1, volume, metrics = new Map() } = {}) {
  const problems = [];
  if (!solids) problems.push('No solid in the STEP file');
  if (solids > 1) problems.push('The STEP file contains more than one solid');
  const points = [], indices = new Map(), facets = [], byTag = new Map(), vertexIds = new Map();
  const vertex = index => {
    if (vertexIds.has(index)) return vertexIds.get(index);
    const p = Array.from(positions.slice(3*index, 3*index+3));
    // The two ends of a periodic curve can differ by a few rounding errors, and
    // those can fall either side of a cell edge: look in the neighbouring cells too.
    const cell = p.map(x => Math.floor(x / WELD));
    let id;
    for (let i = -1; i <= 1 && id === undefined; i++) {
      for (let j = -1; j <= 1 && id === undefined; j++) {
        for (let k = -1; k <= 1 && id === undefined; k++) {
          id = (indices.get((cell[0]+i)+','+(cell[1]+j)+','+(cell[2]+k)) ?? [])
            .find(other => points[other].every((x,n) => Math.abs(x-p[n]) <= WELD));
        }
      }
    }
    if (id === undefined) {
      id = points.length;
      const key = cell.join(',');
      if (!indices.has(key)) indices.set(key, []);
      indices.get(key).push(id);
      points.push(p);
    }
    vertexIds.set(index,id);
    return id;
  };
  for (let i = 0; i < faceIds.length; i++) {
    const tag = faceIds[i], ids = Array.from(triangles.slice(3*i,3*i+3),vertex);
    const [a,b,c] = ids.map(id => points[id]);
    const vector = cross(sub(b,a),sub(c,a)), area = length(vector)/2;
    if (!area) continue;
    const facet = { ids, points: [a,b,c], vector, area, centre: scale(add(add(a,b),c),1/3) };
    facets.push(facet);
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(facet);
  }
  const tags = new Set(faceIds);
  for (const tag of metrics.keys()) tags.add(tag);
  for (const tag of tags) {
    if (!byTag.has(tag)) problems.push('Face '+tag+' did not mesh');
  }
  const estimated = orient(facets, problems);
  const parts = [...byTag].sort(([a],[b]) => a-b).map(([tag,ts]) => measure([tag],ts,metrics));
  const merged = mergeWalls(parts,metrics);
  const faces = merged.map(({ face, facets: ts }, i) => {
    face.id = i+1;
    for (const t of ts) t.id = face.id;
    return face;
  });
  groupFaces(faces);
  const box = points.length ? bounds(points) : [[0,0,0],[0,0,0]];
  const far = precisionProblem(box, sub(box[1],box[0]));
  if (far) problems.push(far);
  const surface = {
    positions: Float32Array.from(points.flat()), triangles: Uint32Array.from(facets.flatMap(t => t.ids)),
    faceIds: Uint32Array.from(facets, t => t.id), stress: new Float32Array(points.length),
    displacement: new Float32Array(3*points.length)
  };
  return { size: sub(box[1],box[0]), bounds: box, solids, volume: volume ?? estimated, faces, problems, surface };
}
