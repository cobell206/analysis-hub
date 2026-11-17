// How the Fasteners page writes its quantities: the Beam page's writers (three significant figures, in the unit
// system picked there), with the ones a joint adds: a torque, a stiffness and a thread's small areas.
import { useMemo } from 'react';
import { num, unitsFor } from '../beam/format.js';
import { useBeam } from '../../state/beam.js';

const LBF = 4.4482216152605, IN = 25.4;

// Stored: a torque in N·m, a stiffness in N/mm, an area in mm². unit(kind): [unit, divisor] for an input.
export function jointUnits(system) {
  const U = unitsFor(system), us = system === 'us';
  return {
    ...U,
    // a small screw's torque reads in lbf·in (of: the torque whose unit this one shares, when it is a part of it)
    torque: (v, of = v) => (us ? (Math.abs(of) < 10 * LBF * 0.3048 ? `${num(v / (LBF * IN / 1000))} lbf·in` : `${num(v / (LBF * 0.3048))} lbf·ft`) : `${num(v)} N·m`),
    stiffness: (v) => (us ? `${num(v / (1000 * LBF / IN))} kip/in` : `${num(v / 1000)} kN/mm`),
    smallArea: (v) => (us ? `${num(v / (IN * IN))} in²` : `${num(v)} mm²`),
    // a check's demand or capacity, by its unit ('N' | 'MPa')
    of: (unit, v) => (unit === 'N' ? U.force(v) : U.stress(v)),
  };
}

export function useUnits() {
  const system = useBeam((s) => s.units);
  return useMemo(() => jointUnits(system), [system]);
}

export { num };
