// Quadratic tetrahedra and their outward-facing boundary in millimetres.
export const sub = (a, b) => a.map((v, i) => v - b[i]);
export const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
export const cross = (a, b) => [
  a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0],
];

// Gmsh's own curved-element optimiser gives up on some real parts, and its
// result varies between runs. Folded edges are straightened here instead.
export function meshScript({ size, minSize }) {
  if (![size, minSize].every(v => Number.isFinite(v) && v > 0) || minSize > size) throw Error('meshing failed');
  return `SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
v() = ShapeFromFile("source.step");
solids() = Volume{:};
Printf("Solids %g", #solids());
If (#solids() == 0)
  Exit;
EndIf
volume = 0;
For i In {0:#solids()-1}
  volume += Mass Volume{solids(i)};
EndFor
Printf("CAD volume %.16g", volume);
Mesh.MeshSizeMax = ${size};
Mesh.MeshSizeMin = ${minSize};
Mesh.MeshSizeFromCurvature = 14;
Mesh.MeshSizeExtendFromBoundary = 1;
Mesh.Algorithm3D = 1;
Mesh.Optimize = 1;
Mesh.ElementOrder = 2;
Mesh.MshFileVersion = 2.2;
Mesh.Binary = 0;
Mesh 3;
Save "part.msh";
`;
}

// Gmsh orders the last two edges as 34, 24. Keep that order until writing the deck.
const edges = [[0,1], [1,2], [2,0], [0,3], [2,3], [1,3]];
const vertices = [0,1,2,3];
const samples = [
  [0.25,0.25,0.25,0.25],
  ...vertices.map(i => vertices.map(j => Number(i === j))),
  ...edges.map(edge => vertices.map(i => edge.includes(i) ? 0.5 : 0)),
];
// The Jacobian is linear in the barycentric coordinates. Check the corners,
// edge midpoints and centre as well as the points used for integration.
for (const i of vertices) samples.push(vertices.map(j => i === j ? 0.5854101966 : 0.1381966011));
const gradients = samples.map(l => [1,2,3].map(k => {
  const d = vertices.map(i => i === k ? 1 : i === 0 ? -1 : 0);
  return [
    ...vertices.map(i => (4*l[i] - 1)*d[i]),
    ...edges.map(([a,b]) => 4*(d[a]*l[b] + l[a]*d[b])),
  ];
}));

function straighten(points, tets) {
  const changed = new Set();
  for (let pass = 0; pass < 8; pass++) {
    let repaired = false;
    for (const tet of tets) {
      const p = tet.map(n => points[n]);
      const volume = dot(cross(sub(p[1], p[0]), sub(p[2], p[0])), sub(p[3], p[0]));
      if (!(volume > 0)) throw Error('meshing failed');
      const offsets = edges.map(([a,b], k) => p[4+k].map((v,i) => v - (p[a][i] + p[b][i])/2));
      if (offsets.every(o => Math.hypot(...o) < 1e-10*Math.cbrt(volume))) continue;
      const folded = gradients.some(g => {
        const columns = g.map(d => [0,1,2].map(i => {
          let value = 0;
          for (let j = 1; j < 10; j++) value += d[j]*(p[j][i] - p[0][i]);
          return value;
        }));
        return dot(cross(columns[0], columns[1]), columns[2]) < 0.05*volume;
      });
      if (!folded) continue;
      // A shared midpoint must move for every incident element.
      edges.forEach(([a,b], k) => {
        points[tet[4+k]] = p[a].map((v,i) => (v + p[b][i])/2);
      });
      changed.add(tet);
      repaired = true;
    }
    if (!repaired) return changed.size;
  }
  throw Error('meshing failed');
}

function key(a,b,c) {
  return [a,b,c].sort((x,y) => x-y).join(',');
}

function boundary(tets, triangles) {
  const faces = new Map(triangles.map(face => [key(...face.nodes), face]));
  // The opposite corner fixes the winding even on the inside of a bore.
  for (const [a,b,c,d] of tets) {
    for (const corners of [[a,c,b], [a,b,d], [a,d,c], [b,c,d]]) {
      const face = faces.get(key(...corners));
      if (!face) continue;
      if (face.seen) {
        face.internal = true;
        continue;
      }
      face.seen = true;
      const [i,j,k,ij,jk,ki] = face.nodes;
      if (corners[(corners.indexOf(i)+1)%3] !== j) face.nodes = [i,k,j,ki,jk,ij];
    }
  }
  if (triangles.some(face => !face.seen)) throw Error('meshing failed');
  return triangles.filter(face => !face.internal);
}

export function readMesh(data) {
  const lines = data.split(/\r?\n/);
  const start = lines.indexOf('$Nodes') + 1;
  const end = lines.indexOf('$Elements') + 1;
  if (!start || !end) throw Error('meshing failed');
  const points = [null];
  const ids = new Map();
  for (let i = 1; i <= Number(lines[start]); i++) {
    const [id, ...point] = lines[start+i].trim().split(/\s+/).map(Number);
    if (point.length !== 3 || !point.every(Number.isFinite) || ids.has(id)) throw Error('meshing failed');
    ids.set(id, points.length);
    points.push(point);
  }
  const tets = [], triangles = [];
  for (let i = 1; i <= Number(lines[end]); i++) {
    const row = lines[end+i].trim().split(/\s+/).map(Number);
    const type = row[1];
    if (type === 4 || type === 2) throw Error('meshing failed');
    if (type !== 11 && type !== 9) continue;
    const nodes = row.slice(3+row[2]).map(id => ids.get(id));
    if (nodes.length !== (type === 11 ? 10 : 6) || nodes.some(n => !n)) throw Error('meshing failed');
    if (type === 11) tets.push(nodes);
    else triangles.push({ tag: row[4], nodes });
  }
  if (!tets.length || !triangles.length) throw Error('meshing failed');
  const straightened = straighten(points, tets);
  const faces = boundary(tets, triangles);
  if (!faces.length) throw Error('meshing failed');
  return { points, tets, faces, straightened };
}

export function surfaceMesh({ points, faces }) {
  const ids = new Map();
  const triangles = new Uint32Array(12*faces.length);
  const faceIds = new Uint32Array(4*faces.length);
  faces.forEach(({ nodes, tag }, i) => {
    const [a,b,c,ab,bc,ca] = nodes.map(n => {
      if (!ids.has(n)) ids.set(n, ids.size);
      return ids.get(n);
    });
    triangles.set([a,ab,ca, ab,b,bc, ca,bc,c, ab,bc,ca], 12*i);
    faceIds.fill(tag, 4*i, 4*i+4);
  });
  const positions = new Float32Array(3*ids.size);
  for (const [n,i] of ids) positions.set(points[n], 3*i);
  return { ids, positions, triangles, faceIds };
}

// Straight-edged volume. Curved faces differ from it by far less than a missing piece would.
export function meshVolume({ points, tets }) {
  let volume = 0;
  for (const [a,b,c,d] of tets) {
    volume += dot(cross(sub(points[b], points[a]), sub(points[c], points[a])), sub(points[d], points[a]))/6;
  }
  return volume;
}
