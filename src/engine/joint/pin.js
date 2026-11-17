// The pinned joint: a pin through a tongue between two ears (double shear) or through two lapped plates (single
// shear), each failure checked on its own against yield, as a machine design text does (Shigley, chapter 8), with
// the shear planes beyond the hole of ASME BTH-1.
//
//   The pin. Shear over its section at each shear plane, τ = F / (m·A). Bending in a clevis, the tongue's load spread
//     along it and each ear's taken at the ear's middle: M = (F / 2)·(t_ear / 2 + gap + t_tongue / 4), σ = 32·M / (π·d³).
//     A slotted spring pin is checked against the double shear load it is made to carry instead (ISO 8752).
//   Each part, under the load it carries (the tongue all of it, each ear half):
//     bearing, F / (d·t), against the yield of the weaker of the part and the pin;
//     tension across the hole, F / ((w − dh)·t);
//     shear tear-out to the end on two planes, F / Av with Av = 2·t·(a + (d / 2)·(1 − cos φ)), φ = 55°·d / dh and a
//     from the hole's edge to the end (ASME BTH-1), against 0.577 of the yield.
//
// Inside: N, mm, MPa. Plain JavaScript with no dependencies: the page and Node run this file.
import { partNames, requiredSafety } from '../../lib/joint/design.js';
import { materialOf } from '../../lib/joint/materials.js';
import { springPin } from '../../lib/joint/pins.js';

const SHEAR = 1 / Math.sqrt(3);

// The solved joint. design.pin (lib/joint/design), already checked by designErrors. Returns
//   pin { d, hole, area, planes, material (a solid pin's), spring (a spring pin's row) }, load (N),
//   moment (N·mm, the pin's in a clevis, else null), parts { inner, outer }: each { name, load, material, shearArea },
//   checks, flags, unchecked.
export function solvePin(design) {
  const p = design.pin, need = requiredSafety(design), d = p.d, hole = d + p.clearance, A = Math.PI / 4 * d * d;
  const double = p.shear === 'double', m = double ? 2 : 1, F = Math.abs(p.load), names = partNames(p);
  const spring = p.kind === 'spring' ? springPin(d) : null, mat = spring ? null : materialOf(p);

  const checks = [];
  const add = (id, label, demand, capacity, unit, basis, extra) => checks.push({ id, label, demand, capacity, unit, n: demand > 0 ? capacity / demand : Infinity, required: need, basis, ...extra });

  let moment = null;
  if (spring) add('pinShear', 'Pin shear', F, spring.doubleShear * m / 2, 'N', `The load against the least ${double ? 'double' : 'single'} shear load a spring pin of this size breaks at (ISO 8752): a factor on breaking, not on yield.`);
  else {
    add('pinShear', 'Pin shear', F / (m * A), SHEAR * mat.Sy, 'MPa', `The load over the pin's section at ${double ? 'its two shear planes' : 'the shear plane'}, against 0.577 of its yield strength.`);
    if (double) {
      moment = F / 2 * (p.outer.t / 2 + p.gap + p.inner.t / 4);
      add('pinBending', 'Pin bending', 32 * moment / (Math.PI * d ** 3), mat.Sy, 'MPa', 'The pin as a beam: the tongue\'s load spread along it, each ear\'s at the ear\'s middle, against its yield strength.');
    }
  }

  const parts = {};
  for (const k of ['inner', 'outer']) {
    const q = p[k], qm = materialOf(q), load = k === 'inner' || !double ? F : F / 2, name = names[k], low = name.toLowerCase();
    const phi = 55 * d / hole * Math.PI / 180, a = q.e - hole / 2, Av = 2 * q.t * (a + d / 2 * (1 - Math.cos(phi)));
    const Sbr = mat ? Math.min(qm.Sy, mat.Sy) : qm.Sy, key = k === 'inner' ? 'Inner' : 'Outer';
    add(`bearing${key}`, `${name}: bearing`, load / (d * q.t), Sbr, 'MPa', `The load ${low} carries over the pin's diameter times its thickness, against the yield strength${mat && mat.Sy < qm.Sy ? ' of the pin, the weaker of the two' : ''}.`, { part: k });
    add(`tension${key}`, `${name}: tension at the hole`, load / ((q.w - hole) * q.t), qm.Sy, 'MPa', 'The load over the section left beside the hole, against the yield strength.', { part: k });
    add(`tearout${key}`, `${name}: tear-out`, load / Av, SHEAR * qm.Sy, 'MPa', 'The load over the two shear planes from the hole to the end (ASME BTH-1), against 0.577 of the yield strength.', { part: k });
    parts[k] = { name, load, material: qm, shearArea: Av };
  }

  const flags = [];
  if (p.gap > d / 2) flags.push('A wide gap (over half the pin\'s diameter) bends the pin: close it with washers or a spacer.');
  if (p.clearance > 0.05 * d) flags.push('A loose hole (over 5 % of the pin\'s diameter): the pin bears on a narrow strip, harder than the bearing check reads.');
  // what this model never checks (not a fault of the design: said once, not flagged)
  const unchecked = [
    'Fatigue is not checked, and neither is the stress concentration at the hole (2 to 3.5 times the tension there), which governs under a repeated load or in a brittle material.',
    'Splitting of the end beyond the hole on one plane (a lug with little material past the hole) is not checked.',
    ...(spring ? ['A spring pin\'s bending is not checked: keep the parts close together.'] : double ? [] : ['A pin in single shear tilts in its holes; the bending that puts in it depends on the fit and is not checked. Keep the plates in contact.']),
  ];

  return { kind: 'pin', pin: { d, hole, area: A, planes: m, material: mat, spring }, load: F, moment, parts, checks, flags, unchecked };
}
