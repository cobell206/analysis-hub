// The beam design: its length, how it is held, its cross-section, material and loads, in the units the inputs use
// (mm, N, kN/m, N·m). Loads act downward when positive; a moment is clockwise when positive.
import { SHAPES, sectionErrors } from '../../engine/beam/section.js';

// How the beam is held. Each gives the supports along it: a pin holds the height, a fixed end the height and the slope.
export const SUPPORTS = [
  { value: 'simple', label: 'Simply supported', short: 'Simple' },
  { value: 'cantilever', label: 'Cantilever', short: 'Cantilever' },
  { value: 'fixed', label: 'Fixed at both ends', short: 'Fixed' },
  { value: 'propped', label: 'Propped cantilever', short: 'Propped' },
  { value: 'overhang', label: 'Overhanging', short: 'Overhang' },
];

// Room-temperature values: Young's modulus E (GPa), yield strength Sy (MPa), density rho (kg/m³). Sy is the specified
// minimum for the structural steel grades (ASTM, EN) and a typical value for the rest, in the temper or condition
// named: a part's own certificate or the governing code's value replaces it for design.
export const MATERIALS = {
  a36: { label: 'Steel A36', E: 200, Sy: 250, rho: 7850 },
  a572: { label: 'Steel A572 Gr 50', E: 200, Sy: 345, rho: 7850 },
  a992: { label: 'Steel A992', E: 200, Sy: 345, rho: 7850 },
  a500rect: { label: 'Steel A500 Gr C, rectangular tube', E: 200, Sy: 345, rho: 7850 },
  a500round: { label: 'Steel A500 Gr C, round tube', E: 200, Sy: 317, rho: 7850 },
  s235: { label: 'Steel S235', E: 210, Sy: 235, rho: 7850 },
  s275: { label: 'Steel S275', E: 210, Sy: 275, rho: 7850 },
  s355: { label: 'Steel S355', E: 210, Sy: 355, rho: 7850 },
  s460: { label: 'Steel S460', E: 210, Sy: 460, rho: 7850 },
  st1018: { label: 'Steel 1018, cold drawn', E: 205, Sy: 370, rho: 7870 },
  st1045: { label: 'Steel 1045, cold drawn', E: 205, Sy: 530, rho: 7850 },
  st4140: { label: 'Steel 4140, normalized', E: 205, Sy: 655, rho: 7850 },
  ss304: { label: 'Stainless 304', E: 193, Sy: 215, rho: 8000 },
  ss316: { label: 'Stainless 316', E: 193, Sy: 205, rho: 8000 },
  ss2205: { label: 'Stainless duplex 2205', E: 200, Sy: 450, rho: 7800 },
  ss174: { label: 'Stainless 17-4 PH, H900', E: 197, Sy: 1170, rho: 7800 },
  al6061: { label: 'Aluminium 6061-T6', E: 68.9, Sy: 276, rho: 2700 },
  al6063: { label: 'Aluminium 6063-T5', E: 68.9, Sy: 145, rho: 2700 },
  al6082: { label: 'Aluminium 6082-T6', E: 70, Sy: 260, rho: 2700 },
  al5052: { label: 'Aluminium 5052-H32', E: 70.3, Sy: 193, rho: 2680 },
  al5083: { label: 'Aluminium 5083-H116', E: 71, Sy: 228, rho: 2660 },
  al2024: { label: 'Aluminium 2024-T3', E: 73.1, Sy: 345, rho: 2780 },
  al7075: { label: 'Aluminium 7075-T6', E: 71.7, Sy: 503, rho: 2810 },
  ti2: { label: 'Titanium Grade 2', E: 103, Sy: 275, rho: 4510 },
  ti64: { label: 'Titanium Ti-6Al-4V', E: 113.8, Sy: 880, rho: 4430 },
  cu110: { label: 'Copper C110, half hard', E: 115, Sy: 250, rho: 8940 },
  brass360: { label: 'Brass C360, half hard', E: 97, Sy: 310, rho: 8500 },
  mgaz31: { label: 'Magnesium AZ31B-H24', E: 45, Sy: 220, rho: 1770 },
  di654512: { label: 'Ductile iron 65-45-12', E: 169, Sy: 310, rho: 7100 },
  custom: { label: 'Custom' },
};

export const LOAD_KINDS = [
  { value: 'point', label: 'Point' },
  { value: 'dist', label: 'Distributed' },
  { value: 'moment', label: 'Moment' },
];

// the required safety factor of a design that names none
export const SAFETY = 1.5;
export const requiredSafety = (d) => d.safety ?? SAFETY;
// and its deflection limit: the span over this number (0: no limit)
export const DEFLECTION_LIMIT = 360;
export const deflectionLimit = (d) => d.deflectionLimit ?? DEFLECTION_LIMIT;

export const DEFAULT_DESIGN = {
  L: 2000,
  support: 'simple',
  // the two supports of an overhanging beam, from the left end
  a: 400, b: 1600,
  // every shape's sizes are kept, so switching shape and back loses nothing
  section: { shape: 'rect', b: 40, h: 80, d: 60, t: 4, tf: 8, tw: 5, r: 0 },
  material: 'a36',
  // the safety factor the beam must have against yield
  safety: SAFETY,
  // the most it may deflect: its length over this (0: no limit)
  deflectionLimit: DEFLECTION_LIMIT,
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

// Whether the beam carries anything: its own weight, or a load that isn't zero.
export const isLoaded = (d) => !!d.selfWeight || (d.loads || []).some((l) => (l.kind === 'dist' ? l.w0 !== 0 || l.w1 !== 0 : l.kind === 'moment' ? l.M !== 0 : l.P !== 0));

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
  if (d.safety !== undefined && !(d.safety >= 1 && d.safety <= 20)) e.push('The required safety factor must be 1–20.');
  if (d.deflectionLimit !== undefined && !(d.deflectionLimit >= 0 && d.deflectionLimit <= 10000)) e.push('The deflection limit must be the length over 0 (none) to 10000.');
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
