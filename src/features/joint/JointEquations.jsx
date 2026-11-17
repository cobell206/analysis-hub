// The hand calculation behind the joint's numbers, in one tile, so they can be checked on paper. First what is given:
// each symbol's value, in one consistent set of units. Then a line for each quantity: its formula, the same with the
// numbers in it, the result.
import { Bento, Tile } from '../../components/layout/Bento.jsx';
import { CalcLine, frac, mi, mn, mo, numberText, par, pow, row, sub } from '../../components/ui/math.jsx';
import { IN, LBF, PSI } from '../../lib/beam/units.js';
import { num, useUnits } from './format.js';

// The consistent units the numbers are in, by the page's system: [unit, the design's units in one of it]
const BASE = {
  si: { force: ['N', 1], length: ['mm', 1], stress: ['MPa', 1], area: ['mm²', 1], stiffness: ['N/mm', 1], moment: ['N·mm', 1], none: ['', 1] },
  us: { force: ['lbf', LBF], length: ['in', IN], stress: ['psi', PSI], area: ['in²', IN ** 2], stiffness: ['lbf/in', LBF / IN], moment: ['lbf·in', LBF * IN], none: ['', 1] },
};
const pi = mi('π'), minus = mo('−'), plus = mo('+');

// Each symbol: [how it is written in a formula, how in the list of what is given, the kind of quantity it is]
const SYM = {
  d: [mi('d'), 'd', 'length'], p: [mi('p'), 'p', 'length'], At: [sub('A', 't'), <>A<sub>t</sub></>, 'area'], Ad: [sub('A', 'd'), <>A<sub>d</sub></>, 'area'],
  Sp: [sub('S', 'p'), <>S<sub>p</sub></>, 'stress'], E: [mi('E'), 'E', 'stress'], ld: [sub('l', 'd'), <>l<sub>d</sub></>, 'length'], lt: [sub('l', 't'), <>l<sub>t</sub></>, 'length'],
  K: [mi('K'), 'K', 'none'], f: [mi('f'), 'f', 'none'], s: [mi('s'), 's', 'none'], mu: [mi('μ'), 'μ', 'none'],
  kb: [sub('k', 'b'), <>k<sub>b</sub></>, 'stiffness'], km: [sub('k', 'm'), <>k<sub>m</sub></>, 'stiffness'], C: [mi('C'), 'C', 'none'],
  T: [mi('T'), 'T', 'moment'], Fi: [sub('F', 'i'), <>F<sub>i</sub></>, 'force'], Fmax: [sub('F', 'max'), <>F<sub>max</sub></>, 'force'], Fmin: [sub('F', 'min'), <>F<sub>min</sub></>, 'force'],
  Fb: [sub('F', 'b'), <>F<sub>b</sub></>, 'force'], Fs: [sub('F', 's'), <>F<sub>s</sub></>, 'force'], Pe: [mi('P'), 'P', 'force'], V: [mi('V'), 'V', 'force'],
  Su: [sub('S', 'u'), <>S<sub>u</sub></>, 'stress'], As: [sub('a', 's'), <>a<sub>s</sub></>, 'length'], Le: [sub('L', 'e'), <>L<sub>e</sub></>, 'length'],
  F: [mi('F'), 'F', 'force'], dh: [sub('d', 'h'), <>d<sub>h</sub></>, 'length'], t: [mi('t'), 't', 'length'], w: [mi('w'), 'w', 'length'], a: [mi('a'), 'a', 'length'],
  te: [sub('t', 'e'), <>t<sub>e</sub></>, 'length'], g: [mi('g'), 'g', 'length'], Sy: [sub('S', 'y'), <>S<sub>y</sub></>, 'stress'], Syp: [sub('S', 'y,pin'), <>S<sub>y,pin</sub></>, 'stress'],
  M: [mi('M'), 'M', 'moment'], tau: [mi('τ'), 'τ', 'stress'], sigma: [mi('σ'), 'σ', 'stress'], Av: [sub('A', 'v'), <>A<sub>v</sub></>, 'area'], cos: [row(mi('cos'), mi('φ')), 'cos φ', 'none'],
};
const SYMBOLS = Object.fromEntries(Object.entries(SYM).map(([k, v]) => [k, v[0]]));

// The tile: what is given (given: the symbols' keys; stored: every symbol's value in the design's units), then the
// lines: [name, left side, formula, the result as the page writes it]
function Calc({ title, hint, given, stored, lines }) {
  const U = useUnits(), base = BASE[U.system] || BASE.si;
  const values = Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, v / base[SYM[k][2]][1]]));
  return (
    <Bento>
      <Tile className="calc" title={title} unit={`in ${base.force[0]}, ${base.length[0]}, ${base.stress[0]}`} hint={hint}>
        <dl className="calc__given">
          {given.map((k) => <div key={k}><dt>{SYM[k][1]}</dt><dd>{`${numberText(values[k])} ${base[SYM[k][2]][0]}`.trim()}</dd></div>)}
        </dl>
        <div className="calc__lines">
          {lines.filter(Boolean).map(([name, lhs, formula, value]) => <CalcLine key={name} name={name} lhs={lhs} formula={formula} symbols={SYMBOLS} values={values} value={value} />)}
        </div>
      </Tile>
    </Bento>
  );
}

function BoltEquations({ design, result: r }) {
  const U = useUnits(), tg = design.bolt.tighten, th = r.thread, gr = r.grade, k = r.stiffness, p = r.preload, q = r.torque, geo = r.geometry;
  const Pe = r.load.axial, V = r.load.shear, check = (id) => r.checks.find((c) => c.id === id), n = (id) => num(check(id).n);
  const stored = {
    d: th.d, p: th.P, At: th.At, Ad: th.Ad, Sp: gr.Sp, E: gr.E * 1000, ld: geo.ld, lt: geo.lt, K: q.K, f: p.share, s: tg.scatter / 100, mu: design.bolt.muSlip,
    kb: k.kb, km: k.km, C: k.C, T: q.total * 1000, Fi: p.nominal, Fmax: p.max, Fmin: p.min, Fb: r.force.bolt, Pe, V,
    // in a tapped hole: the weaker thread's tensile strength and its shear area for each unit of engagement
    ...(r.strip ? { Su: r.strip.Su, As: r.strip.area, Le: geo.engagement } : {}),
  };
  const given = ['d', 'p', 'At', 'Ad', 'Sp', 'E', 'ld', 'lt', 'K', tg.by === 'proof' ? 'f' : tg.by === 'torque' ? 'T' : 'Fi', 's', 'km', ...(Pe > 0 ? ['Pe'] : []), ...(V > 0 ? ['V', 'mu'] : []), ...(r.strip ? ['Su', 'As', 'Le'] : [])];
  const lines = [
    tg.by === 'proof' && ['Preload', SYMBOLS.Fi, ({ s, x }) => x(s('f'), s('Sp'), s('At')), U.force(p.nominal)],
    tg.by === 'torque' && ['Preload', SYMBOLS.Fi, ({ s, x }) => frac(s('T'), x(s('K'), s('d'))), U.force(p.nominal)],
    tg.by !== 'torque' && ['Tightening torque', SYMBOLS.T, ({ s, x }) => x(s('K'), s('d'), s('Fi')), U.torque(q.total)],
    ['Torque that stretches the bolt', sub('T', 'p'), ({ s, x }) => frac(x(s('Fi'), s('p')), x(mn(2), pi)), `${U.torque(q.pitch, q.total)}, ${num(100 * q.pitch / q.total)} %`],
    ['Highest preload', SYMBOLS.Fmax, ({ s, x }) => x(par(mn(1), plus, s('s')), s('Fi')), U.force(p.max)],
    ['Lowest preload', SYMBOLS.Fmin, ({ s, x }) => x(par(mn(1), minus, s('s')), s('Fi')), U.force(p.min)],
    ['Bolt stiffness', SYMBOLS.kb, ({ s, x }) => frac(x(s('Ad'), s('At'), s('E')), row(x(s('Ad'), s('lt')), plus, x(s('At'), s('ld')))), U.stiffness(k.kb)],
    ['Bolt\'s share of an axial load', SYMBOLS.C, ({ s }) => frac(s('kb'), row(s('kb'), plus, s('km'))), num(k.C)],
    ['Largest bolt force', SYMBOLS.Fb, ({ s, x }) => row(s('Fmax'), plus, x(s('C'), s('Pe'))), U.force(r.force.bolt)],
    ['Factor of safety, bolt tension', sub('n', 'p'), ({ s, x }) => frac(x(s('Sp'), s('At')), s('Fb')), n('tension')],
    check('overload') && ['Load factor', sub('n', 'L'), ({ s, x }) => frac(row(x(s('Sp'), s('At')), minus, s('Fmax')), x(s('C'), s('Pe'))), n('overload')],
    check('separation') && ['Factor of safety, separation', sub('n', '0'), ({ s, x }) => frac(s('Fmin'), x(par(mn(1), minus, s('C')), s('Pe'))), n('separation')],
    check('slip') && ['Factor of safety, slip', sub('n', 's'), ({ s, x }) => frac(x(s('mu'), par(s('Fmin'), minus, x(par(mn(1), minus, s('C')), s('Pe')))), s('V')), n('slip')],
    r.strip && [`Stripping load, the ${r.strip.mode === 'internal' ? 'hole\'s' : 'screw\'s'} threads`, SYMBOLS.Fs, ({ s, x }) => x(mn('0.6'), s('Su'), s('As'), s('Le')), U.force(check('strip').capacity)],
  ];
  return <Calc title="Bolted joint" given={given} stored={stored} lines={lines}
    hint="Shigley's Mechanical Engineering Design, chapter 8. p is the thread's pitch, At its tensile stress area and Ad the shank's area; ld and lt are the unthreaded and threaded lengths in the grip; s is the preload's scatter; km is the members' stiffness, from the frusta of the 30° pressure cone in series; P and V are one bolt's axial and transverse loads; as is the weaker thread's shear area for each unit of engagement Le." />;
}

function PinEquations({ design, result: r }) {
  const U = useUnits(), p = design.pin, double = p.shear === 'double', check = (id) => r.checks.find((c) => c.id === id), q = p.inner, part = r.parts.inner, name = part.name;
  const phi = 55 * p.d / r.pin.hole * Math.PI / 180, solid = !r.pin.spring, bending = check('pinBending');
  const stored = {
    F: r.load, d: p.d, dh: r.pin.hole, t: q.t, w: q.w, a: q.e - r.pin.hole / 2, te: p.outer.t, g: p.gap, cos: Math.cos(phi), Av: part.shearArea,
    ...(bending ? { M: r.moment } : {}),
  };
  const given = ['F', 'd', 'dh', 't', 'w', 'a', ...(double ? ['te', 'g'] : []), 'cos'];
  const lines = [
    solid && [`Pin shear, ${double ? 'two planes' : 'one plane'}`, SYMBOLS.tau, ({ s, x }) => frac(x(mn(double ? 2 : 4), s('F')), x(pi, pow(s('d'), 2))), U.stress(check('pinShear').demand)],
    bending && ['Pin moment', SYMBOLS.M, ({ s, x }) => x(frac(s('F'), mn(2)), par(frac(s('te'), mn(2)), plus, s('g'), plus, frac(s('t'), mn(4)))), U.moment(r.moment)],
    bending && ['Pin bending stress', SYMBOLS.sigma, ({ s, x }) => frac(x(mn(32), s('M')), x(pi, pow(s('d'), 3))), U.stress(bending.demand)],
    [`${name}: bearing stress`, sub('σ', 'b'), ({ s, x }) => frac(s('F'), x(s('d'), s('t'))), U.stress(check('bearingInner').demand)],
    [`${name}: tension at the hole`, sub('σ', 't'), ({ s, x }) => frac(s('F'), x(par(s('w'), minus, s('dh')), s('t'))), U.stress(check('tensionInner').demand)],
    [`${name}: tear-out area`, SYMBOLS.Av, ({ s, x }) => x(mn(2), s('t'), par(s('a'), plus, x(frac(s('d'), mn(2)), par(mn(1), minus, s('cos'))))), U.smallArea(part.shearArea)],
    [`${name}: tear-out stress`, SYMBOLS.tau, ({ s }) => frac(s('F'), s('Av')), U.stress(check('tearoutInner').demand)],
  ];
  return <Calc title={`Pinned joint, ${double ? 'double' : 'single'} shear`} given={given} stored={stored} lines={lines}
    hint={`t, w and a are the ${name.toLowerCase()}'s thickness, its width and the distance from the hole's edge to its end; dh is the hole${double ? '; te is each ear\'s thickness and g the gap' : ''}; φ = 55°·d / dh sets where the tear-out planes leave the hole (ASME BTH-1). The other part is checked the same way under the load it carries.`} />;
}

export function JointEquations({ design, result }) {
  return design.kind === 'bolt' ? <BoltEquations design={design} result={result} /> : <PinEquations design={design} result={result} />;
}
