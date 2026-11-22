// The hand calculation: the textbook formulas that give the page's numbers, worked with this beam's values, so the
// results can be checked on paper, in one tile. First what is given: the load case and each symbol's value, in one
// consistent set of units. Then a line for each quantity: its formula, the same with the numbers in it, the result. One load on
// a standard beam is a textbook case with closed forms (lib/beam/cases); the stresses and the factor of safety follow
// from the largest moment and shear whatever the loads; with other loads the lines before them are the relations the
// solver integrates, which have no numbers to put in.
// Laid out by the one hand calculation component (components/calc/HandCalc), as the Fasteners page's is.
import { HandCalc } from '../../components/calc/HandCalc.jsx';
import { frac, mi, mn, mo, numberText, par, pow, row, sqrt, sub } from '../../components/ui/math.jsx';
import { standardCase } from '../../lib/beam/cases.js';
import { SUPPORTS, materialOf } from '../../lib/beam/design.js';
import { IN, LBF, PSI } from '../../lib/beam/units.js';
import { num, useUnits } from './format.js';

// The symbols a formula may name, as they are written
const SYMBOLS = {
  P: mi('P'), w: mi('w'), L: mi('L'), a: mi('a'), b: mi('b'), E: mi('E'), I: mi('I'), c: mi('c'), Qt: par(mi('Q'), mo('/'), mi('t')),
  Sy: sub('S', 'y'), M: sub('M', 'max'), V: sub('V', 'max'), sigma: sub('σ', 'max'), tau: sub('τ', 'max'),
};

// what each of a case's values is, by its key; a case names its own where it differs
const NAMES = {
  R: 'Support reaction', R1: 'Reaction at left support', R2: 'Reaction at right support', Rprop: 'Reaction at simple support', Rfix: 'Reaction at fixed support',
  M: 'Maximum bending moment', M1: 'Fixed-end moment, left', M2: 'Fixed-end moment, right', Mend: 'Fixed-end moment', Mmid: 'Midspan moment', Mfix: 'Fixed-end moment',
  delta: 'Maximum deflection', deltaLoad: 'Deflection at the load',
};
const EACH = 'Support reactions';

// Each case: [left side, formula, the value's key in the case, the kind of quantity it is (a writer of format.js),
// its name if not NAMES']. c: the case (which side of the load is longer decides some forms).
const CASES = {
  'simple-point': (c) => {
    // the largest deflection is on the longer side, written with the shorter one
    const k = c.a <= c.b ? 'a' : 'b';
    return [
      [sub('R', '1'), ({ s, x }) => frac(x(s('P'), s('b')), s('L')), 'R1', 'force'], [sub('R', '2'), ({ s, x }) => frac(x(s('P'), s('a')), s('L')), 'R2', 'force'],
      [sub('M', 'max'), ({ s, x }) => frac(x(s('P'), s('a'), s('b')), s('L')), 'M', 'moment'],
      [sub('δ', 'max'), ({ s, x }) => frac(x(s('P'), s(k), pow(par(pow(s('L'), 2), mo('−'), pow(s(k), 2)), frac(mn(3), mn(2)))), x(mn(9), sqrt(mn(3)), s('L'), s('E'), s('I'))), 'delta', 'length'],
    ];
  },
  'simple-udl': () => [
    [mi('R'), ({ s, x }) => frac(x(s('w'), s('L')), mn(2)), 'R', 'force', EACH], [sub('M', 'max'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 2)), mn(8)), 'M', 'moment'],
    [sub('δ', 'max'), ({ s, x }) => frac(x(mn(5), s('w'), pow(s('L'), 4)), x(mn(384), s('E'), s('I'))), 'delta', 'length'],
  ],
  'cantilever-point': () => [
    [mi('R'), ({ s }) => s('P'), 'R', 'force'], [sub('M', 'max'), ({ s, x }) => x(s('P'), s('a')), 'M', 'moment'],
    [sub('δ', 'max'), ({ s, x }) => frac(x(s('P'), pow(s('a'), 2), par(x(mn(3), s('L')), mo('−'), s('a'))), x(mn(6), s('E'), s('I'))), 'delta', 'length'],
  ],
  'cantilever-udl': () => [
    [mi('R'), ({ s, x }) => x(s('w'), s('L')), 'R', 'force'], [sub('M', 'max'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 2)), mn(2)), 'M', 'moment'],
    [sub('δ', 'max'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 4)), x(mn(8), s('E'), s('I'))), 'delta', 'length'],
  ],
  'fixed-point': (c) => {
    const [p, q] = c.a >= c.b ? ['a', 'b'] : ['b', 'a'];
    return [
      [sub('R', '1'), ({ s, x }) => frac(x(s('P'), pow(s('b'), 2), par(x(mn(3), s('a')), mo('+'), s('b'))), pow(s('L'), 3)), 'R1', 'force'],
      [sub('R', '2'), ({ s, x }) => frac(x(s('P'), pow(s('a'), 2), par(s('a'), mo('+'), x(mn(3), s('b')))), pow(s('L'), 3)), 'R2', 'force'],
      [sub('M', '1'), ({ s, x }) => frac(x(s('P'), s('a'), pow(s('b'), 2)), pow(s('L'), 2)), 'M1', 'moment'], [sub('M', '2'), ({ s, x }) => frac(x(s('P'), pow(s('a'), 2), s('b')), pow(s('L'), 2)), 'M2', 'moment'],
      [sub('δ', 'max'), ({ s, x }) => frac(x(mn(2), s('P'), pow(s(p), 3), pow(s(q), 2)), x(mn(3), s('E'), s('I'), pow(par(x(mn(3), s(p)), mo('+'), s(q)), 2))), 'delta', 'length'],
    ];
  },
  'fixed-udl': () => [
    [mi('R'), ({ s, x }) => frac(x(s('w'), s('L')), mn(2)), 'R', 'force', EACH], [sub('M', 'end'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 2)), mn(12)), 'Mend', 'moment'],
    [sub('M', 'mid'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 2)), mn(24)), 'Mmid', 'moment'], [sub('δ', 'max'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 4)), x(mn(384), s('E'), s('I'))), 'delta', 'length'],
  ],
  'propped-udl': () => [
    [sub('R', 'prop'), ({ s, x }) => frac(x(mn(3), s('w'), s('L')), mn(8)), 'Rprop', 'force'], [sub('R', 'fixed'), ({ s, x }) => frac(x(mn(5), s('w'), s('L')), mn(8)), 'Rfix', 'force'],
    [sub('M', 'fixed'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 2)), mn(8)), 'Mfix', 'moment'], [sub('δ', 'max'), ({ s, x }) => frac(x(s('w'), pow(s('L'), 4)), x(mn('184.6'), s('E'), s('I'))), 'delta', 'length'],
  ],
  'propped-point': () => [
    [sub('R', 'prop'), ({ s, x }) => frac(x(s('P'), pow(s('a'), 2), par(x(mn(3), s('L')), mo('−'), s('a'))), x(mn(2), pow(s('L'), 3))), 'Rprop', 'force'],
    [sub('M', 'fixed'), ({ s, x }) => frac(x(s('P'), s('a'), s('b'), par(s('L'), mo('+'), s('b'))), x(mn(2), pow(s('L'), 2))), 'Mfix', 'moment'],
    [sub('δ', 'load'), ({ s, x }) => frac(x(s('P'), pow(s('a'), 3), pow(s('b'), 2), par(x(mn(3), s('L')), mo('+'), s('b'))), x(mn(12), s('E'), s('I'), pow(s('L'), 3))), 'deltaLoad', 'length'],
  ],
};

// the relations every beam here obeys, when no closed form applies: [name, left side, right side]
const GENERAL = [
  ['Load–shear relation', frac(row(mi('d'), mi('V')), row(mi('d'), mi('x'))), row(mo('−'), mi('w'))],
  ['Shear–moment relation', frac(row(mi('d'), mi('M')), row(mi('d'), mi('x'))), mi('V')],
  ['Moment–curvature relation', row(mi('E'), mi('I'), frac(row(pow(mi('d'), 2), mi('v')), row(mi('d'), pow(mi('x'), 2)))), mi('M')],
];

// The consistent units the numbers are in, by the page's system: [unit, the design's units in one of it]
const BASE = {
  si: { force: ['N', 1], length: ['mm', 1], dist: ['N/mm', 1], stress: ['MPa', 1], inertia: ['mm⁴', 1], area: ['mm²', 1], moment: ['N·mm', 1] },
  us: { force: ['lbf', LBF], length: ['in', IN], dist: ['lbf/in', LBF / IN], stress: ['psi', PSI], inertia: ['in⁴', IN ** 4], area: ['in²', IN ** 2], moment: ['lbf·in', LBF * IN] },
};
// each symbol: how it is written in the list of what is given, and the kind of quantity it is
const GIVEN = {
  P: ['P', 'force'], w: ['w', 'dist'], L: ['L', 'length'], a: ['a', 'length'], b: ['b', 'length'], E: ['E', 'stress'], I: ['I', 'inertia'],
  c: ['c', 'length'], Qt: ['Q / t', 'area'], Sy: [<>S<sub>y</sub></>, 'stress'],
};

export function BeamEquations({ design, result }) {
  const U = useUnits(), { section: sec, max: m, summary: s, material: mat } = result ?? {};
  const c = result && standardCase(design, s.EI);
  const base = BASE[U.system] || BASE.si, to = (kind, v) => v / base[kind][1];
  const support = SUPPORTS.find((x) => x.value === design.support)?.label || 'Beam';
  const title = c ? `${support}, ${c.id.endsWith('udl') ? 'uniformly distributed load' : 'concentrated load'}` : 'General loading';
  // every symbol's number, in the consistent units (the solver's own are N, mm and MPa; E is kept in GPa)
  const stored = result && { ...(c ? { P: c.P, w: c.w, L: c.L, a: c.a, b: c.b } : {}), E: mat.E * 1000, I: sec.I, c: Math.max(sec.cTop, sec.cBot), Qt: sec.qb, Sy: mat.Sy };
  const strength = (mat ?? materialOf(design))?.Sy > 0;
  const given = Object.keys(GIVEN).filter((k) => (result ? stored[k] !== undefined : ['E', 'I', 'c', 'Qt', 'Sy'].includes(k)) && (k !== 'Sy' || strength));
  const values = result && {
    ...Object.fromEntries(given.map((k) => [k, to(GIVEN[k][1], stored[k])])),
    M: to('moment', Math.abs(m.M.value)), V: to('force', Math.abs(m.V.value)), sigma: to('stress', m.sigma.value), tau: to('stress', m.tau.value),
  };
  const shear = s?.governs === 'shear';
  const lines = [
    ...(c ? CASES[c.id](c).map(([lhs, formula, key, write, name]) => ({ name: name || NAMES[key], lhs, formula, value: U[write](c.values[key]) }))
      : GENERAL.map(([name, lhs, rhs]) => ({ name, lhs, rhs }))),
    { name: 'Maximum bending stress', lhs: SYMBOLS.sigma, formula: ({ s: v, x }) => frac(x(v('M'), v('c')), v('I')), value: m && U.stress(m.sigma.value) },
    { name: 'Maximum shear stress', lhs: SYMBOLS.tau, formula: ({ s: v, x }) => frac(x(v('V'), v('Qt')), v('I')), value: m && U.stress(m.tau.value) },
    (result ? Number.isFinite(s.safety) : strength) && { name: result ? `Factor of safety, ${shear ? 'shear' : 'bending'}` : 'Factor of safety', lhs: mi('n'), value: s && num(s.safety),
      formula: shear ? ({ s: v, x }) => frac(v('Sy'), x(sqrt(mn(3)), v('tau'))) : ({ s: v }) => frac(v('Sy'), v('sigma')) },
  ];
  return <HandCalc title={title} state={result ? undefined : 'empty'} units={`${base.force[0]}, ${base.length[0]}, ${base.stress[0]}`} symbols={SYMBOLS} values={values} lines={lines}
    given={given.map((k) => [GIVEN[k][0], values && `${numberText(values[k])} ${base[GIVEN[k][1]][0]}`])}
    hint={c ? 'The closed-form solution for this load case: Roark, Table 8.1; AISC Manual, Table 3-23. a is the load\'s distance from the left end, b the rest of the span.' : 'With several loads there is no single formula: the solver integrates the first three relations along the beam, exactly, from the reactions the stiffness method gives. The stresses follow from the largest moment and shear force.'} />;
}
