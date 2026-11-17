// How the beam page writes its quantities: three significant figures, in the unit system the user picked
// (lib/beam/units) and the unit of it that keeps the number readable.
import { useMemo } from 'react';
import { fmt } from '../../lib/format.js';
import { unitFor } from '../../lib/beam/units.js';
import { useBeam } from '../../state/beam.js';

// three significant figures up to 999, whole numbers beyond
export function num(v, sign) {
  if (!Number.isFinite(v)) return '–';
  // (anything under a billionth is rounding left over from a zero)
  const a = Math.abs(v) < 1e-9 ? 0 : Math.abs(v);
  return fmt(a ? v : 0, a === 0 || a >= 100 ? 0 : Math.min(6, 2 - Math.floor(Math.log10(a))), sign);
}

// The writers of one unit system. Each takes the stored value: length mm, force N, moment N·mm, stress MPa,
// dist N/mm, mass kg, lineMass kg/m, area mm², inertia mm⁴, sectionModulus mm³, modulus GPa, density kg/m³, rigidity
// N·mm², and
// momentIn N·m (a load's moment as the design keeps it). unit(kind, max): [unit, divisor] for a plot's axis or an input.
export function unitsFor(system) {
  const unit = (kind, max) => unitFor(system, kind, max);
  const write = (kind) => (v) => { const [u, k] = unit(kind, v); return `${num(v / k)} ${u}`; };
  const U = { system, unit };
  for (const kind of ['length', 'force', 'moment', 'momentIn', 'stress', 'dist', 'mass', 'lineMass', 'area', 'inertia', 'sectionModulus', 'modulus', 'density', 'rigidity']) U[kind] = write(kind);
  return U;
}

// the page's unit system, as its writers
export function useUnits() {
  const system = useBeam((s) => s.units);
  return useMemo(() => unitsFor(system), [system]);
}
