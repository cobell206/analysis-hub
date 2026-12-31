// A stress study's set-up on the page: its materials, defaults and mesh sizes, what is still missing before it can
// run, and the form the server takes (each force as a vector).
import { axisOf, facesOf, normalOf } from './faces.js';
import { MATERIALS } from './materials.js';

// The materials offered (lib/fea/materials.js has more, which an agent's study may name).
export const OFFERED = ['a36', 's355', 'st1045', 'st4140', 'ss304', 'ss174', 'al6061', 'al6082', 'al7075', 'ti64', 'brass360', 'di654512'];
const MATERIAL_KEYS = ['E', 'nu', 'yield', 'density'];
// the list's entry with these values, or 'custom'
export const materialKey = (material) => Object.keys(MATERIALS).find((key) => MATERIALS[key].name === material.name
  && MATERIAL_KEYS.every((k) => MATERIALS[key][k] === material[k])) ?? 'custom';

export const MAX_CASES = 10, MAX_ITEMS = 20;
export const newSupport = (faces = []) => ({ name: '', faces });
// by: how a force's direction is given: 'xyz' its vector, 'normal' into a flat face, 'axis' along a round one's
export const newLoad = (faces = []) => ({ name: '', faces, type: 'force', by: 'xyz', vector: [0, 0, 0], size: 0, value: 0 });
export const newCase = (n) => ({ name: `Case ${n}`, loads: [newLoad()] });
export const DEFAULT_SETUP = { part: null, material: MATERIALS.al6061, mesh: { size: null, check: true },
  supports: [newSupport()], cases: [newCase(1)] };

export const supportTitle = (support, i) => support.name.trim() || `Support ${i + 1}`;
export const loadTitle = (load, i) => load.name.trim() || `Load ${i + 1}`;
export const caseTitle = (step, i) => step.name.trim() || `Case ${i + 1}`;

// A stored or an agent's set-up with every field the page edits.
export function withDefaults(setup) {
  const { part = null, material, mesh, supports, cases } = setup ?? {};
  return { part, material: { ...DEFAULT_SETUP.material, ...material }, mesh: { ...DEFAULT_SETUP.mesh, ...mesh },
    supports: (supports?.length ? supports : [{}]).map((s) => ({ ...newSupport(), ...s })),
    cases: (cases?.length ? cases : [{}]).map((c, i) => ({ ...newCase(i + 1), ...c, loads: (c.loads?.length ? c.loads : [{}]).map((l) => ({ ...newLoad(), ...l })) })) };
}
// The same study on another part: nothing is picked on it yet.
export const onPart = (setup, id) => ({ ...setup, part: id, mesh: { ...setup.mesh, size: null },
  supports: setup.supports.map((s) => ({ ...s, faces: [] })), cases: setup.cases.map((c) => ({ ...c, loads: c.loads.map((l) => ({ ...l, faces: [] })) })) });

// A load with its vector kept in step with its faces, size and direction, for whoever reads the saved study.
export const pointed = (load, part) => ({ ...load, vector: (load.type === 'force' && part && forceVector(load, facesOf(part, load.faces))) || load.vector });

// A force's vector in N, or null when its faces have no such direction. Into a face is against its outward normal.
export function forceVector(load, faces) {
  if (load.by === 'xyz') return load.vector;
  const way = load.by === 'normal' ? normalOf(faces)?.map((v) => -v) : axisOf(faces);
  return way ? way.map((v) => Number((v * load.size).toPrecision(10)) || 0) : null;
}

// ---- the mesh ----
export const meshSize = (setup, part) => setup.mesh.size ?? part?.mesh.suggested ?? null;

// What a size means before anything is meshed: the server's count of unknowns for it (server/fea/setup.js), about five
// to an element; how many elements lie across a typical wall (a plate's volume over half its area is its thickness);
// and how long the solves take, from a few small brackets, so an order of size and no more.
const FINER = 1.5;
export function meshEstimate(part, size, check) {
  if (!part || !(size > 0)) return null;
  const { volume, area } = part, unknowns = (h) => 37 * volume / h ** 3 + 20 * area / h ** 2;
  const seconds = (n) => 1 + 8 * (n / 85e3) ** 1.2, coarse = unknowns(size), fine = check ? unknowns(size / FINER) : 0;
  return { elements: (fine || coarse) / 5, across: 2 * volume / area / size, seconds: seconds(coarse) + (fine && seconds(fine)) };
}

// ---- what is missing ----
// The first thing that keeps the study from running, as a short label, or null.
export function missing(setup, part) {
  if (!part) return 'No STEP part';
  if (part.solids !== 1) return part.solids ? `${part.solids} solids in the part, needs one` : 'No solid in the part';
  const { E, nu } = setup.material;
  if (!(E > 0)) return 'Material has no stiffness';
  if (!(nu >= 0 && nu <= 0.49)) return "Poisson's ratio out of range";
  const size = meshSize(setup, part);
  if (!(size >= part.mesh.min)) return `Mesh finer than ${part.mesh.min} mm`;
  if (size > part.mesh.max) return `Mesh coarser than ${part.mesh.max} mm`;
  if (setup.supports.every((s) => !s.faces.length)) return 'Nothing held yet';
  for (const [i, s] of setup.supports.entries()) if (!s.faces.length) return `${supportTitle(s, i)} has no faces`;
  const held = new Set(setup.supports.flatMap((s) => s.faces));
  for (const [i, step] of setup.cases.entries()) {
    const where = setup.cases.length > 1 ? `${caseTitle(step, i)}: ` : '';
    for (const [j, load] of step.loads.entries()) {
      const name = where + loadTitle(load, j), faces = facesOf(part, load.faces);
      if (!faces.length) return step.loads.length === 1 ? `${where}nothing loaded yet`.replace(/^n/, 'N') : `${name} has no faces`;
      if (load.faces.some((id) => held.has(id))) return `${name} is on a held face`;
      if (load.type === 'pressure') { if (!load.value) return `${name} is zero`; continue; }
      const vector = forceVector(load, faces);
      if (!vector) return `${name} has no one direction`;
      if (!vector.some(Boolean)) return `${name} is zero`;
    }
  }
  return null;
}

// ---- the server's form ----
export function toRequest(setup, part) {
  const load = (l, i) => ({ name: loadTitle(l, i), faces: [...l.faces].sort((a, b) => a - b), type: l.type,
    ...(l.type === 'pressure' ? { value: l.value } : { vector: forceVector(l, facesOf(part, l.faces)) }) });
  const { name, E, nu, yield: limit, density } = setup.material;
  return { part: setup.part, material: { name, E, nu, yield: limit, density },
    mesh: { size: meshSize(setup, part), check: !!setup.mesh.check },
    supports: setup.supports.map((s, i) => ({ name: supportTitle(s, i), faces: [...s.faces].sort((a, b) => a - b) })),
    cases: setup.cases.map((c, i) => ({ name: caseTitle(c, i), loads: c.loads.map(load) })) };
}
// Whether a job solved the set-up on the page, whatever either calls its loads and cases (the server makes names unique).
const nameless = (setup, part) => JSON.stringify(toRequest(setup, part), (key, value) => (key === 'name' ? undefined : value));
export const sameStudy = (jobSetup, setup, part) => !!jobSetup && !!part && jobSetup.part === setup.part
  && nameless(withDefaults(jobSetup), part) === nameless(setup, part);
