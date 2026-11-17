// The best standard section for a beam: every size of the catalog (lib/beam/sections) solved under the design's
// own supports, loads and material, held to its two criteria (the required factor of safety against yield; the
// deflection limit, span over a number) and ranked by an objective. A beam solves in microseconds, so this is the
// whole catalog tried, not a search: the best that passes is the best there is.
// The objectives (OBJECTIVES):
//   mass        the lightest first
//   deflection  the least deflection for the mass. The least deflection alone is the largest section in the
//               catalog, so this is the trade-off: lightest first, and only the sections that deflect less than
//               every lighter one (no other section is both lighter and stiffer)
//   size        the smallest outer bounds first: depth × width, the rectangle the section fits in (the lighter of
//               two the same)
// What it does not check is what the solver does not: buckling of any kind. Lateral-torsional buckling of the
// compression flange often governs a slender I-section, so the lightest here can be one a design code would refuse.
// The ranking is the one every catalog optimization shares (lib/optimize/rank); optimize_beam (server/beam.js) is this.
import { solveBeam } from '../../engine/beam/index.js';
import { rank } from '../optimize/rank.js';
import { deflectionLimit, requiredSafety } from './design.js';
import { STANDARD_SECTIONS } from './sections.js';

export const SERIES = [...new Set(STANDARD_SECTIONS.map((s) => s.series))];
export const OBJECTIVES = ['mass', 'deflection', 'size'];

// A solved design against its criteria: its mass (kg) and per metre (kg/m), the factor of safety and what governs it,
// span over deflection (ratio) and the deflection (mm), fails (the criteria it breaks: 'safety', 'deflection') and
// used: the most of any criterion's allowance it takes up (over 1 breaks one).
export function verdict(d, r = solveBeam(d)) {
  const need = requiredSafety(d), limit = deflectionLimit(d), s = r.summary;
  const fails = [...(s.safety < need ? ['safety'] : []), ...(limit > 0 && s.ratio < limit ? ['deflection'] : [])];
  return {
    mass: s.mass, perMetre: s.mass / (d.L / 1000), safety: s.safety, governs: s.governs, ratio: s.ratio, deflection: Math.abs(r.max.v.value),
    fails, used: Math.max(need / s.safety, limit > 0 ? limit / s.ratio : 0),
  };
}

// The design with a standard section in place of its own.
export const withSection = (d, s) => ({ ...d, section: { ...d.section, shape: s.shape, h: s.h, b: s.b, tw: s.tw, tf: s.tf, r: s.r } });

// Every standard section (of the series named, default all) on the design, by an objective (default mass):
//   passing: those that meet both criteria, the best first ({ name, series, depth, width (mm), size (their product,
//            mm²), ...verdict }); for deflection, only those no lighter section is stiffer than
//   failing: the rest, the nearest to passing first
export function rankSections(design, { series, objective = 'mass' } = {}) {
  const { passing, failing } = rank(STANDARD_SECTIONS.filter((s) => !series?.length || series.includes(s.series)),
    (s) => ({ name: s.name, series: s.series, depth: s.h, width: s.b, size: s.h * s.b, ...verdict(withSection(design, s)) }),
    { cost: objective === 'size' ? (r) => [r.size, r.mass] : (r) => r.mass });
  if (objective !== 'deflection') return { passing, failing };
  let least = Infinity;
  return { passing: passing.filter((r) => (r.deflection < least ? ((least = r.deflection), true) : false)), failing };
}
