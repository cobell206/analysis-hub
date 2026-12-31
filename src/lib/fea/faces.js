// A part's faces as the Stress page names, matches and measures them (server/fea/faces.js finds them).
const add = (a, b) => a.map((v, i) => v + b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const number = (v, digits = 4) => String(Number(v.toPrecision(digits)));

export const facesOf = (part, ids) => { const wanted = new Set(ids); return part?.faces.filter((f) => wanted.has(f.id)) ?? []; };
export const areaOf = (faces) => faces.reduce((sum, f) => sum + f.area, 0);

// A direction in words: an axis of the part's frame, else its components.
function along(v) {
  const i = v.findIndex((x) => Math.abs(x) > 0.9998);
  return i < 0 ? v.map((x) => number(x, 2)).join(', ').replaceAll('-', '−') : `${v[i] < 0 ? '−' : ''}${'XYZ'[i]}`;
}

// Whether a cylinder goes all the way round its axis. Only an axis along the part's own can be judged by the face's
// bounds; any other is taken as whole.
function whole({ axis, radius, area, bounds }) {
  const i = axis.findIndex((x) => Math.abs(x) > 0.9998);
  return i < 0 || !bounds || area > 0.97 * 2 * Math.PI * radius * (bounds[1][i] - bounds[0][i]);
}

const NAMES = { plane: () => 'Plane', cone: (f) => f.concave ? 'Countersink' : 'Cone', sphere: (f) => f.concave ? 'Socket' : 'Ball',
  cylinder: (f) => whole(f) ? f.concave ? 'Hole' : 'Boss' : f.concave ? 'Fillet' : 'Round' };
export const faceKind = (face) => NAMES[face.type]?.(face) ?? 'Curved face';

// "Hole Ø9, along Z", "Fillet R10, along Y", "Plane, facing −X"
export function faceName(face) {
  const kind = faceKind(face), partial = kind === 'Fillet' || kind === 'Round';
  const size = face.radius && face.type !== 'cone' ? partial ? ` R${number(face.radius)}` : ` Ø${number(2 * face.radius)}` : '';
  const way = face.normal ? `, facing ${along(face.normal)}` : face.axis ? `, along ${along(face.axis)}` : '';
  return kind + size + way;
}

// With its number, which the server's notes and an agent's pictures use.
export const faceLabel = (face) => `Face ${face.id} · ${faceName(face)}`;

const sameSize = (a, b) => Math.abs(a - b) <= Math.max(0.01, 0.001 * b);
// The faces like this one: its group (same kind, size and direction), and every face of its kind and radius whichever
// way it points.
export const inGroup = (faces, face) => faces.filter((f) => f.group === face.group && faceKind(f) === faceKind(face)).map((f) => f.id);
export const sameRadius = (faces, face) => face.radius == null ? []
  : faces.filter((f) => f.radius != null && faceKind(f) === faceKind(face) && sameSize(f.radius, face.radius)).map((f) => f.id);

// Every group once, for a list: { name: "2 × Hole Ø9, along Z", ids }
export function faceGroups(faces) {
  const seen = new Set(), groups = [];
  for (const face of faces) {
    if (seen.has(face.id)) continue;
    const ids = inGroup(faces, face);
    ids.forEach((id) => seen.add(id));
    groups.push({ name: `${ids.length > 1 ? `${ids.length} × ` : ''}${faceName(face)}`, ids });
  }
  return groups;
}

// What a set of faces is, in a few words: its one group's name, else how many there are.
export function facesText(part, ids) {
  const faces = facesOf(part, ids);
  if (!faces.length) return null;
  if (faces.length === 1) return faceName(faces[0]);
  const names = new Set(faces.map(faceName));
  return names.size === 1 ? `${faces.length} × ${[...names][0]}` : `${faces.length} faces`;
}

const shared = (vectors, signed) => vectors.length && vectors.every(Boolean)
  && vectors.every((v) => (signed ? dot(v, vectors[0]) : Math.abs(dot(v, vectors[0]))) > 0.9998) ? vectors[0] : null;
// The one direction flat faces look in, and the one axis round faces share; null when there is none.
export const normalOf = (faces) => shared(faces.map((f) => f.normal), true);
export const axisOf = (faces) => shared(faces.map((f) => f.axis), false);

// Their centre, by area.
export function centreOf(faces) {
  const area = areaOf(faces);
  return faces.map((f) => f.centre.map((v) => v * f.area / area)).reduce(add, [0, 0, 0]);
}

// The arrows that show a load case on the part (lib/view3d/layers/arrows.js). A force is one arrow at its faces'
// centre, meeting a flat face it pushes and leaving anything else; a pressure is one on each flat face and four
// around each round one, into the face for a positive pressure. vectorOf(load, faces): a force's vector.
export function loadArrows(part, loads, vectorOf) {
  const arrows = [], negative = (v) => v.map((x) => -x);
  for (const load of loads) {
    const faces = facesOf(part, load.faces);
    if (!faces.length) continue;
    if (load.type === 'force') {
      const way = vectorOf(load, faces), normal = normalOf(faces);
      if (way?.some(Boolean)) arrows.push({ at: centreOf(faces), way, pulls: !normal || dot(way, normal) > 0 });
      continue;
    }
    if (!load.value) continue;
    for (const { type, normal, axis, radius, concave, centre } of faces) {
      const inward = load.value > 0;
      if (normal) arrows.push({ at: centre, way: inward ? negative(normal) : normal, pulls: !inward });
      if (type !== 'cylinder') continue;
      const i = axis.reduce((least, v, k) => Math.abs(v) < Math.abs(axis[least]) ? k : least, 0);
      const e = [0, 1, 2].map((k) => (k === i ? 1 : 0) - axis[i] * axis[k]), l = Math.hypot(...e), u = e.map((v) => v / l);
      const w = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2], axis[0] * u[1] - axis[1] * u[0]];
      for (const out of [u, w, negative(u), negative(w)]) {
        arrows.push({ at: centre.map((v, k) => v + radius * out[k]), way: concave === inward ? out : negative(out), pulls: !inward,
          ...(concave && { size: 0.8 * radius }) });
      }
    }
  }
  return arrows;
}
