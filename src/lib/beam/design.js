// The beam design: its length, how it is held, its cross-section, material and loads, in the units the inputs use
// (mm, N, kN/m, N·m). Loads act downward when positive; a moment is clockwise when positive.
import { SHAPES, sectionErrors } from '../../engine/beam/section.js';

// How the beam is held. Each gives the supports along it: a pin holds the height, a fixed end the height and the slope.
export const SUPPORTS = [
  { value: 'simple', label: 'Simply supported', short: 'Simple' },
  { value: 'cantilever', label: 'Cantilever', short: 'Cantilever' },
  { value: 'fixed', label: 'Fixed both ends', short: 'Fixed' },
  { value: 'propped', label: 'Fixed and propped', short: 'Propped' },
  { value: 'overhang', label: 'Overhanging', short: 'Overhang' },
];

// Typical room-temperature values: Young's modulus E (GPa), yield strength Sy (MPa, the specified minimum where the
// grade has one), density rho (kg/m³).
export const MATERIALS = {
  a36: { label: 'Steel A36', E: 200, Sy: 250, rho: 7850 },
  a992: { label: 'Steel A992', E: 200, Sy: 345, rho: 7850 },
  s235: { label: 'Steel S235', E: 210, Sy: 235, rho: 7850 },
  s355: { label: 'Steel S355', E: 210, Sy: 355, rho: 7850 },
  ss304: { label: 'Stainless 304', E: 193, Sy: 215, rho: 8000 },
  ss316: { label: 'Stainless 316', E: 193, Sy: 205, rho: 8000 },
  al6061: { label: 'Aluminium 6061-T6', E: 68.9, Sy: 276, rho: 2700 },
  al6063: { label: 'Aluminium 6063-T5', E: 68.9, Sy: 145, rho: 2700 },
  al7075: { label: 'Aluminium 7075-T6', E: 71.7, Sy: 503, rho: 2810 },
  ti64: { label: 'Titanium Ti-6Al-4V', E: 113.8, Sy: 880, rho: 4430 },
  custom: { label: 'Custom' },
};

export const LOAD_KINDS = [
  { value: 'point', label: 'Point' },
  { value: 'dist', label: 'Distributed' },
  { value: 'moment', label: 'Moment' },
];

export const DEFAULT_DESIGN = {
  L: 2000,
  support: 'simple',
  // the two supports of an overhanging beam, from the left end
  a: 400, b: 1600,
  // every shape's sizes are kept, so switching shape and back loses nothing
  section: { shape: 'rect', b: 40, h: 80, d: 60, t: 4, tf: 8, tw: 5, r: 0 },
  material: 'a36',
  custom: { E: 200, Sy: 250, rho: 7850 },
  selfWeight: false,
  loads: [{ id: 1, kind: 'point', x: 1000, P: 1000 }],
};

// a new load of a kind, placed on a beam of length L
export function newLoad(kind, L, id) {
  if (kind === 'dist') return { id, kind, x0: 0, x1: L, w0: 1, w1: 1 };
  if (kind === 'moment') return { id, kind, x: L / 2, M: 100 };
  return { id, kind: 'point', x: L / 2, P: 1000 };
}

export const materialOf = (d) => (d.material === 'custom' ? { label: 'Custom', ...d.custom } : MATERIALS[d.material]);

// [{ x, kind: 'pin' | 'fixed' }] along the beam. support 'custom' takes the design's own list (any number of spans).
export function supportsOf(d) {
  switch (d.support) {
    case 'simple': return [{ x: 0, kind: 'pin' }, { x: d.L, kind: 'pin' }];
    case 'cantilever': return [{ x: 0, kind: 'fixed' }];
    case 'fixed': return [{ x: 0, kind: 'fixed' }, { x: d.L, kind: 'fixed' }];
    case 'propped': return [{ x: 0, kind: 'fixed' }, { x: d.L, kind: 'pin' }];
    case 'overhang': return [{ x: d.a, kind: 'pin' }, { x: d.b, kind: 'pin' }];
    case 'custom': return d.supports || [];
    default: return [];
  }
}

// What stops the design being solved, as sentences (none: it can be).
export function designErrors(d) {
  const e = [];
  if (!(d.L > 0)) return ['The length must be more than zero.'];
  if (!SHAPES.some((s) => s.value === d.section?.shape)) e.push('Unknown section shape.'); else e.push(...sectionErrors(d.section));
  const m = materialOf(d);
  if (!m || !(m.E > 0)) e.push('The material needs a Young\'s modulus.');
  const sup = supportsOf(d);
  if (!sup.length) e.push('The beam has no supports.');
  if (sup.some((s) => !(s.x >= 0 && s.x <= d.L))) e.push('A support is off the beam.');
  if (d.support === 'overhang' && !(d.b > d.a)) e.push('The second support must be right of the first.');
  for (const [i, l] of (d.loads || []).entries()) {
    const n = `Load ${i + 1}`;
    if (l.kind === 'dist') {
      if (!(l.x1 > l.x0)) e.push(`${n} must end right of its start.`);
      else if (l.x0 < 0 || l.x1 > d.L) e.push(`${n} runs off the beam.`);
    } else if (!(l.x >= 0 && l.x <= d.L)) e.push(`${n} is off the beam.`);
  }
  return e;
}
