// The two unit systems the beam page shows. The design and the solver stay in one set of units (mm, N, kN/m = N/mm,
// N·m for a load's moment, N·mm for a result's, MPa, GPa, kg/m³, kg); a system only says how a quantity is written
// and typed: [unit, how many of the stored unit make one of it]. The agents' tools (server/beam.js) are metric only.
// (the hand calculation, features/beam/BeamEquations, writes its numbers in lbf, in and psi)
export const LBF = 4.4482216152605, IN = 25.4, PSI = LBF / (IN * IN);
const FT = 304.8, LB = 0.45359237;

export const SYSTEMS = {
  si: {
    label: 'Metric',
    length: ['mm', 1], force: ['N', 1], forceBig: ['kN', 1e3], dist: ['kN/m', 1],
    // a moment as a load is stored in N·m, as a result in N·mm
    momentIn: ['N·m', 1], moment: ['N·m', 1e3], momentBig: ['kN·m', 1e6],
    stress: ['MPa', 1], modulus: ['GPa', 1], density: ['kg/m³', 1],
    area: ['cm²', 1e2], inertia: ['cm⁴', 1e4], sectionModulus: ['cm³', 1e3], mass: ['kg', 1], lineMass: ['kg/m', 1],
    // flexural rigidity EI is kept in N·mm²
    rigidity: ['kN·m²', 1e9],
  },
  us: {
    label: 'US',
    length: ['in', IN], force: ['lbf', LBF], forceBig: ['kip', 1e3 * LBF], dist: ['lbf/ft', LBF / FT],
    momentIn: ['lbf·ft', LBF * FT / 1e3], moment: ['lbf·ft', LBF * FT], momentBig: ['kip·ft', 1e3 * LBF * FT],
    stress: ['ksi', 1e3 * PSI], stressSmall: ['psi', PSI], modulus: ['Msi', 1e3 * PSI], density: ['lb/ft³', LB / (FT / 1e3) ** 3],
    area: ['in²', IN ** 2], inertia: ['in⁴', IN ** 4], sectionModulus: ['in³', IN ** 3], mass: ['lb', LB], lineMass: ['lb/ft', LB / (FT / 1e3)],
    rigidity: ['kip·ft²', 1e3 * LBF * FT * FT],
  },
};

// The unit a quantity is written in, for values up to `max` (stored units): forces and moments go to the thousands
// unit from 10 000, a US stress under 1 ksi to psi. [unit, divisor]
export function unitFor(system, kind, max = 0) {
  const s = SYSTEMS[system] || SYSTEMS.si, base = s[kind], big = s[`${kind}Big`], small = s[`${kind}Small`];
  if (big && Math.abs(max) / base[1] >= 1e4) return big;
  if (small && Math.abs(max) / base[1] < 1) return small;
  return base;
}
