// The equations behind the numbers, set as mathematics (MathML, which browsers draw themselves), each with this
// design's value. One load on a standard beam is a textbook case with closed forms (lib/beam/cases); the stresses
// follow from the largest moment and shear whatever the loads; anything else is the general relations the solver
// integrates.
import { createElement as h } from 'react';
import { Tile } from '../../components/layout/Bento.jsx';
import { KeyValues } from '../../components/ui/display.jsx';
import { standardCase } from '../../lib/beam/cases.js';
import { SUPPORTS } from '../../lib/beam/design.js';
import { useUnits } from './format.js';

// MathML pieces: a row, an identifier (with a subscript), a number, an operator, a fraction, a power, a root
const row = (...c) => h('mrow', null, ...c);
const mi = (s) => h('mi', null, s);
const mn = (s) => h('mn', null, String(s));
const mo = (s) => h('mo', null, s);
const sub = (a, b) => h('msub', null, mi(a), h('mtext', null, b));
const frac = (a, b) => h('mfrac', null, a, b);
const pow = (a, n) => h('msup', null, a, typeof n === 'object' ? n : mn(n));
const sqrt = (a) => h('msqrt', null, a);
const par = (...c) => row(mo('('), ...c, mo(')'));
const [P, w, L, a, b, E, I] = ['P', 'w', 'L', 'a', 'b', 'E', 'I'].map(mi);
const EI = row(E, I);

// Each case: [left side, right side, the value's key in the case, the kind of quantity it is (a writer of format.js)]
const CASES = {
  'simple-point': (c) => {
    // the largest deflection is on the longer side, written with the shorter one
    const s = c.a <= c.b ? a : b;
    return [
      [sub('R', '1'), frac(row(P, b), L), 'R1', 'force'], [sub('R', '2'), frac(row(P, a), L), 'R2', 'force'],
      [sub('M', 'max'), frac(row(P, a, b), L), 'M', 'moment'],
      [sub('δ', 'max'), frac(row(P, s, pow(par(pow(L, 2), mo('−'), pow(s, 2)), frac(mn(3), mn(2)))), row(mn(9), sqrt(mn(3)), L, EI)), 'delta', 'length'],
    ];
  },
  'simple-udl': () => [
    [mi('R'), frac(row(w, L), mn(2)), 'R', 'force'], [sub('M', 'max'), frac(row(w, pow(L, 2)), mn(8)), 'M', 'moment'],
    [sub('δ', 'max'), frac(row(mn(5), w, pow(L, 4)), row(mn(384), EI)), 'delta', 'length'],
  ],
  'cantilever-point': () => [
    [mi('R'), P, 'R', 'force'], [sub('M', 'max'), row(P, a), 'M', 'moment'],
    [sub('δ', 'max'), frac(row(P, pow(a, 2), par(mn(3), L, mo('−'), a)), row(mn(6), EI)), 'delta', 'length'],
  ],
  'cantilever-udl': () => [
    [mi('R'), row(w, L), 'R', 'force'], [sub('M', 'max'), frac(row(w, pow(L, 2)), mn(2)), 'M', 'moment'],
    [sub('δ', 'max'), frac(row(w, pow(L, 4)), row(mn(8), EI)), 'delta', 'length'],
  ],
  'fixed-point': (c) => {
    const [p, q] = c.a >= c.b ? [a, b] : [b, a];
    return [
      [sub('R', '1'), frac(row(P, pow(b, 2), par(mn(3), a, mo('+'), b)), pow(L, 3)), 'R1', 'force'],
      [sub('R', '2'), frac(row(P, pow(a, 2), par(a, mo('+'), mn(3), b)), pow(L, 3)), 'R2', 'force'],
      [sub('M', '1'), frac(row(P, a, pow(b, 2)), pow(L, 2)), 'M1', 'moment'], [sub('M', '2'), frac(row(P, pow(a, 2), b), pow(L, 2)), 'M2', 'moment'],
      [sub('δ', 'max'), frac(row(mn(2), P, pow(p, 3), pow(q, 2)), row(mn(3), EI, pow(par(mn(3), p, mo('+'), q), 2))), 'delta', 'length'],
    ];
  },
  'fixed-udl': () => [
    [mi('R'), frac(row(w, L), mn(2)), 'R', 'force'], [sub('M', 'end'), frac(row(w, pow(L, 2)), mn(12)), 'Mend', 'moment'],
    [sub('M', 'mid'), frac(row(w, pow(L, 2)), mn(24)), 'Mmid', 'moment'], [sub('δ', 'max'), frac(row(w, pow(L, 4)), row(mn(384), EI)), 'delta', 'length'],
  ],
  'propped-udl': () => [
    [sub('R', 'prop'), frac(row(mn(3), w, L), mn(8)), 'Rprop', 'force'], [sub('R', 'fixed'), frac(row(mn(5), w, L), mn(8)), 'Rfix', 'force'],
    [sub('M', 'fixed'), frac(row(w, pow(L, 2)), mn(8)), 'Mfix', 'moment'], [sub('δ', 'max'), frac(row(w, pow(L, 4)), row(mn('184.6'), EI)), 'delta', 'length'],
  ],
  'propped-point': () => [
    [sub('R', 'prop'), frac(row(P, pow(a, 2), par(mn(3), L, mo('−'), a)), row(mn(2), pow(L, 3))), 'Rprop', 'force'],
    [sub('M', 'fixed'), frac(row(P, a, b, par(L, mo('+'), b)), row(mn(2), pow(L, 2))), 'Mfix', 'moment'],
    [sub('δ', 'load'), frac(row(P, pow(a, 3), pow(b, 2), par(mn(3), L, mo('+'), b)), row(mn(12), EI, pow(L, 3))), 'deltaLoad', 'length'],
  ],
};

// the relations every beam here obeys, when no closed form applies
const GENERAL = [
  [frac(row(mi('d'), mi('V')), row(mi('d'), mi('x'))), row(mo('−'), w)],
  [frac(row(mi('d'), mi('M')), row(mi('d'), mi('x'))), mi('V')],
  [row(EI, frac(row(pow(mi('d'), 2), mi('v')), row(mi('d'), pow(mi('x'), 2)))), mi('M')],
];

const Eq = ({ lhs, rhs, value }) => (
  <div className="eq">
    <math display="inline">{row(lhs, mo('='), rhs)}</math>
    {value && <span className="eq__value">= {value}</span>}
  </div>
);

export function BeamEquations({ design, result }) {
  const U = useUnits(), c = standardCase(design, result.summary.EI), sec = result.section, m = result.max;
  const support = SUPPORTS.find((s) => s.value === design.support)?.label || 'Beam';
  const title = c ? `${support}, ${c.id.endsWith('udl') ? 'uniform load' : 'point load'}` : 'Shear, moment and deflection';
  const symbols = [
    ...(c ? [c.P !== undefined ? ['P', U.force(c.P)] : ['w', U.dist(c.w)], ['L', U.length(c.L)], ...(c.a !== undefined ? [['a', U.length(c.a)], ['b', U.length(c.b)]] : [])] : []),
    ['E', U.modulus(result.material.E)], ['I', U.inertia(sec.I)], ['c', U.length(Math.max(sec.cTop, sec.cBot))], ['Q / t', U.area(sec.qb)],
  ];
  return (
    <Tile className="equations" title={title} hint={c ? 'Closed forms for this case: Roark, Table 8.1; AISC Manual, Table 3-23. a is the load\'s distance from the left end, b the rest.' : 'With several loads there is no single formula: these are integrated along the beam, exactly, from the reactions the stiffness method gives.'}>
      <div className="equations__list">
        {c ? CASES[c.id](c).map(([lhs, rhs, key, write], i) => <Eq key={i} lhs={lhs} rhs={rhs} value={U[write](c.values[key])} />)
          : GENERAL.map(([lhs, rhs], i) => <Eq key={i} lhs={lhs} rhs={rhs} />)}
        <Eq lhs={sub('σ', 'max')} rhs={frac(row(sub('M', 'max'), mi('c')), I)} value={U.stress(m.sigma.value)} />
        <Eq lhs={sub('τ', 'max')} rhs={frac(row(sub('V', 'max'), mi('Q')), row(I, mi('t')))} value={U.stress(m.tau.value)} />
      </div>
      <KeyValues className="equations__symbols" items={symbols} />
    </Tile>
  );
}
