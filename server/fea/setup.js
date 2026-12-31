// A study's setup, checked against its part and turned into the solver's request (server/fea/solve.js).
//   { part, material { name, E, nu, yield, density }, mesh { size, check }, supports [{ name, faces }],
//     cases [{ name, loads [{ name, faces, type: 'force', vector } | { …, type: 'pressure', value }] }] }
// Units: mm, N, MPa, g/cm³. Face ids are the part's own (server/fea/faces.js).
const LIMITS = { name: 60, supports: 20, cases: 10, loads: 20 };
// The second mesh is this much finer: a sharp corner's stress then grows by over 12%, well past the 5% that counts as settled.
export const FINER = 1.5;
// Unknowns: what the iterative solver can hold in the container's memory, and the range a first solve is suggested in.
const MOST = 2.5e6, SUGGESTED = [25e3, 100e3];

// An error meant for the caller: a plain sentence and its HTTP status.
export const bad = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });
const refuse = (message) => { throw bad(message); };
const finite = Number.isFinite;
const show = (v) => String(Number(v.toPrecision(3)));

// Measured on small brackets and plates: the inside of the solid, plus what its skin and curves add.
export const unknowns = ({ volume, area }, size) => 37 * volume / size ** 3 + 20 * area / size ** 2;
function sizeFor(part, count) {
  let low = 1e-6, high = 1e6;
  for (let i = 0; i < 100; i++) {
    const middle = Math.sqrt(low * high);
    if (unknowns(part, middle) > count) low = middle; else high = middle;
  }
  return high;
}
const rounded = (v, round) => { const step = 10 ** (Math.floor(Math.log10(v)) - 1); return Number((round(v / step + (round === Math.ceil ? -1e-9 : 0)) * step).toPrecision(2)); };

// Element sizes for a part, mm: suggested (about two across its mean wall, within a quick solve's reach), and the least
// and the most it may be given.
export function meshLimits(part) {
  const wall = 2 * part.volume / part.area, longest = Math.max(...part.size);
  const [fewest, most] = SUGGESTED.map((n) => sizeFor(part, n));
  const min = rounded(FINER * sizeFor(part, MOST), Math.ceil), max = rounded(longest, Math.floor);
  return { suggested: Math.max(min, Math.min(max, rounded(Math.min(fewest, Math.max(most, 0.6 * wall)), Math.round))), min, max };
}

const list = (value, most, what) => {
  if (!Array.isArray(value) || !value.length) refuse(`Add at least one ${what}.`);
  if (value.length > most) refuse(`A study takes at most ${most} ${what}s.`);
  if (value.some((item) => !item || typeof item !== 'object')) refuse(`A ${what} could not be read.`);
  return value;
};
function named(items, fallback) {
  const used = new Set();
  return items.map((item, i) => {
    const base = (typeof item.name === 'string' ? item.name.trim().slice(0, LIMITS.name) : '') || `${fallback} ${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    used.add(name.toLowerCase());
    return { ...item, name };
  });
}

function checkMaterial(m) {
  if (!m || typeof m !== 'object') refuse('Choose a material.');
  const { E, nu, yield: limit = null, density = null } = m;
  if (!finite(E) || E < 1 || E > 2e6) refuse('The material needs a Young\'s modulus in MPa, from 1 to 2,000,000 (steel is 200,000).');
  if (!finite(nu) || nu < 0 || nu > 0.49) refuse('The material needs a Poisson\'s ratio from 0 to 0.49.');
  if (limit !== null && !(finite(limit) && limit > 0)) refuse('The yield strength must be above 0 MPa, or left out.');
  if (density !== null && !(finite(density) && density > 0 && density < 30)) refuse('The density must be in g/cm³ (steel is 7.85), or left out.');
  return { name: (typeof m.name === 'string' && m.name.trim().slice(0, LIMITS.name)) || 'Custom', E, nu, yield: limit, density };
}

// → the setup in the contract's form alone, every name filled in and no two alike.
export function checkSetup(setup, part) {
  if (!setup || typeof setup !== 'object') refuse('The setup is missing.');
  if (part.solids !== 1) refuse(`The STEP file holds ${part.solids} solids. A study takes one solid: join them in CAD, or export one.`);
  const faces = new Map(part.faces.map((f) => [f.id, f]));
  const chosen = (item) => {
    if (!Array.isArray(item.faces) || !item.faces.length) refuse(`${item.name}: choose at least one face.`);
    for (const id of item.faces) if (!faces.has(id)) refuse(`${item.name}: the part has no face ${String(id).slice(0, 20)}. Its faces are 1 to ${part.faces.length}.`);
    return [...new Set(item.faces)];
  };
  const material = checkMaterial(setup.material), size = setup.mesh?.size;
  if (!finite(size) || size <= 0) refuse(`Choose a mesh size in mm (${part.mesh.suggested} is suggested for this part).`);
  if (size < part.mesh.min) refuse(`A mesh size of ${show(size)} mm would need more memory than a solve may use. Use ${part.mesh.min} mm or more for this part.`);
  if (size > part.mesh.max) refuse(`A mesh size of ${show(size)} mm is larger than the part. Use ${part.mesh.suggested} mm or so.`);
  const supports = named(list(setup.supports, LIMITS.supports, 'support'), 'Support').map((s) => ({ name: s.name, faces: chosen(s) }));
  const held = new Map(supports.flatMap((s) => s.faces.map((id) => [id, s.name])));
  const cases = named(list(setup.cases, LIMITS.cases, 'load case'), 'Case').map((c) => ({ name: c.name,
    loads: named(list(c.loads, LIMITS.loads, 'load'), 'Load').map((load) => {
      const { name, type, vector, value } = load, ids = chosen(load), fixed = ids.find((id) => held.has(id));
      if (fixed !== undefined) refuse(`${name}: face ${fixed} is held by ${held.get(fixed)}, so a load on it would do nothing.`);
      if (type === 'force') {
        if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(finite)) refuse(`${name}: a force needs its x, y and z parts in N.`);
        if (!vector.some(Boolean)) refuse(`${name}: the force is zero.`);
        return { name, faces: ids, type, vector };
      }
      if (type !== 'pressure') refuse(`${name}: a load is a force or a pressure.`);
      if (!finite(value) || !value) refuse(`${name}: a pressure needs a value in MPa, not zero.`);
      return { name, faces: ids, type, value };
    }) }));
  return { part: part.id, material, mesh: { size, check: setup.mesh.check !== false }, supports, cases };
}

// The solver's request for one mesh of a checked setup. finer: how many times finer than the setup asks.
export function solverRequest(setup, part, finer = 1) {
  const tags = new Map(part.faces.map((f) => [f.id, f.tags])), of = (ids) => ids.flatMap((id) => tags.get(id));
  const size = setup.mesh.size / finer;
  return { source: 'source.step', material: setup.material, solver: 'auto',
    mesh: { size, minSize: size / 4, curve: Math.round(14 * finer) },
    supports: setup.supports.map((s) => ({ name: s.name, type: 'fixed', tags: of(s.faces) })),
    cases: setup.cases.map((c) => ({ name: c.name, loads: c.loads.map(({ name, faces, type, vector, value }) =>
      ({ name, type, tags: of(faces), ...(type === 'force' ? { vector } : { value }) })) })) };
}
