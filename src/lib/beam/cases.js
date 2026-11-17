// The textbook cases: one load on a standard beam, where the reactions, the largest moment and the largest deflection
// have closed forms (Roark's Formulas for Stress and Strain, Table 8.1; AISC Steel Construction Manual, Table 3-23).
// The page shows the case's formulas with the design's numbers in them, and the tests hold the solver to them.
// Units as the solver's: N, mm, N·mm; EI in N·mm². a is the load's distance from the left end, b the rest of the span.
import { supportsOf } from './design.js';

// The design's textbook case, or null when it isn't one (several loads, self-weight, a partial or sloping load,
// an overhang). { id, P or w, L, a, b, values: { name: number } } with the values the case's formulas give.
export function standardCase(d, EI) {
  if (d.selfWeight || (d.loads || []).length !== 1 || !['simple', 'cantilever', 'fixed', 'propped'].includes(d.support)) return null;
  if (supportsOf(d).length === 0) return null;
  const l = d.loads[0], L = d.L;
  if (l.kind === 'dist') {
    if (l.x0 !== 0 || l.x1 !== L || l.w0 !== l.w1 || !(l.w0 > 0)) return null;
    const w = l.w0, id = `${d.support}-udl`;
    const values = {
      'simple-udl': { R: w * L / 2, M: w * L * L / 8, delta: 5 * w * L ** 4 / (384 * EI) },
      'cantilever-udl': { R: w * L, M: w * L * L / 2, delta: w * L ** 4 / (8 * EI) },
      'fixed-udl': { R: w * L / 2, Mend: w * L * L / 12, Mmid: w * L * L / 24, delta: w * L ** 4 / (384 * EI) },
      // fixed at the left, propped at the right: the largest deflection is (1 + √33)/16 of the span from the prop
      'propped-udl': (() => { const x = L * (1 + Math.sqrt(33)) / 16; return { Rprop: 3 * w * L / 8, Rfix: 5 * w * L / 8, Mfix: w * L * L / 8, Mspan: 9 * w * L * L / 128, delta: w * x * (L ** 3 - 3 * L * x * x + 2 * x ** 3) / (48 * EI) }; })(),
    }[id];
    return { id, w, L, values };
  }
  if (l.kind !== 'point' || !(l.P > 0)) return null;
  const P = l.P, a = l.x, b = L - a;
  if (d.support === 'cantilever') {
    if (!(a > 0)) return null;
    return { id: 'cantilever-point', P, L, a, b, values: { R: P, M: P * a, delta: P * a * a * (3 * L - a) / (6 * EI) } };
  }
  if (!(a > 0 && b > 0)) return null;
  // the longer side of the load: the largest deflection is on it
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (d.support === 'simple') {
    return { id: 'simple-point', P, L, a, b, values: { R1: P * b / L, R2: P * a / L, M: P * a * b / L, delta: P * lo * (L * L - lo * lo) ** 1.5 / (9 * Math.sqrt(3) * L * EI) } };
  }
  if (d.support === 'fixed') {
    return { id: 'fixed-point', P, L, a, b, values: {
      R1: P * b * b * (3 * a + b) / L ** 3, R2: P * a * a * (a + 3 * b) / L ** 3,
      M1: P * a * b * b / (L * L), M2: P * a * a * b / (L * L), Mload: 2 * P * a * a * b * b / L ** 3,
      delta: 2 * P * hi ** 3 * lo * lo / (3 * EI * (3 * hi + lo) ** 2),
    } };
  }
  // fixed at the left, propped at the right
  const Rprop = P * a * a * (3 * L - a) / (2 * L ** 3);
  return { id: 'propped-point', P, L, a, b, values: { Rprop, Rfix: P - Rprop, Mfix: P * a * b * (L + b) / (2 * L * L), Mload: Rprop * b, deltaLoad: P * a ** 3 * b * b * (3 * L + b) / (12 * EI * L ** 3) } };
}
