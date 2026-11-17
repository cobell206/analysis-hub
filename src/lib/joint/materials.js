// The materials of a joint's parts: the beam page's table (lib/beam/design: Young's modulus E in GPa, yield strength
// Sy in MPa, density) with each one's tensile strength Su (MPa), which a stripping thread needs. Su is the specified
// minimum for the structural steel grades and a typical value for the rest, in the temper or condition the label
// names, as Sy is.
import { MATERIALS as BASE } from '../beam/design.js';

const SU = {
  a36: 400, a572: 450, a992: 450, a500rect: 427, a500round: 427, s235: 360, s275: 410, s355: 470, s460: 540,
  st1018: 440, st1045: 625, st4140: 1020, ss304: 505, ss316: 515, ss2205: 620, ss174: 1310,
  al6061: 310, al6063: 186, al6082: 310, al5052: 228, al5083: 317, al2024: 483, al7075: 572,
  ti2: 345, ti64: 950, cu110: 290, brass360: 400, mgaz31: 290, di654512: 448,
};

export const MATERIALS = Object.fromEntries(Object.entries(BASE).map(([k, m]) => [k, k === 'custom' ? m : { ...m, Su: SU[k] }]));

// A part's material: { label, E, Sy, Su }. part: { material, E?, Sy?, Su? } (its own values when material is 'custom').
export function materialOf(part) {
  if (part?.material === 'custom') return { label: 'Custom', E: part.E, Sy: part.Sy, Su: part.Su };
  return MATERIALS[part?.material] || null;
}

// a part of a material, with the values a switch to 'custom' starts from
export const part = (material, rest = {}) => ({ material, E: 200, Sy: 250, Su: 400, ...rest });
