// The beam page: a beam calculator. Along the beam: the free-body diagram over the shear, moment, deflection and
// bending stress plots on one x axis; beside them the key numbers and the stresses through the section's depth; under
// them the equations with this design's values. Every input is in the Settings drawer (the navbar's gear); the
// solver (engine/beam) is exact and takes microseconds, so the page solves as it renders.
import { useMemo, useState } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { Bento, PageHeader, Section, Tile } from '../../components/layout/Bento.jsx';
import { Stat, Status, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { solveBeam } from '../../engine/beam/index.js';
import { SUPPORTS } from '../../lib/beam/design.js';
import { SHAPES } from '../../engine/beam/section.js';
import { standardName } from '../../lib/beam/sections.js';
import { useBeam } from '../../state/beam.js';
import { BeamDiagram } from './BeamDiagram.jsx';
import { BeamEquations } from './BeamEquations.jsx';
import { SectionStress } from './SectionStress.jsx';
import { num, useUnits } from './format.js';

export const SECTIONS = [['beam-results', 'Results'], ['beam-equations', 'Equations']];

// The section links, in the navbar: the one way to move around the page.
export function BeamNav() {
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
    </nav>
  );
}

const PAGE_HINT = 'Euler–Bernoulli bending of a straight beam of constant section, solved exactly for these loads. It assumes small deflections and an elastic material, and leaves out shear deflection and buckling.';
// the plots' right margin (lib/chartLayout RIGHT): the diagram keeps the same
const RIGHT = 12;

// The four plots under the diagram, on its x scale, in the page's units
function plots(r, C, U) {
  const [xu, xk] = U.unit('length');
  const peak = (ys) => Math.max(...ys.map(Math.abs));
  // the readout's decimals: three significant figures at the plot's largest value
  const dec = (max) => (max > 0 ? Math.max(0, Math.min(5, 2 - Math.floor(Math.log10(max)))) : 2);
  // one plot: its lines [name, values, color] in the unit of `kind` that suits their largest value
  const plot = (key, name, kind, lines) => {
    const max = Math.max(...lines.map((l) => peak(l[1]))), [u, k] = U.unit(kind, max);
    return { key, name, height: 104, plot: { zero: true, sfx: ` ${u}`, yUnit: u, dec: dec(max / k), series: lines.map(([n, ys, color]) => ({ name: n, color, pts: r.x.map((x, i) => [x / xk, ys[i] / k]) })) } };
  };
  return { xUnit: xu, xk, stack: [
    plot('V', 'Shear force', 'force', [['Shear force', r.V, C['t-fluid']]]),
    plot('M', 'Bending moment', 'moment', [['Bending moment', r.M, C['t-fluid']]]),
    plot('v', 'Deflection', 'length', [['Deflection', r.v, C['t-fluid']]]),
    plot('s', 'Bending stress, top and bottom', 'stress', [['Top', r.sigmaTop, C['t-peak']], ['Bottom', r.sigmaBot, C['t-fin']]]),
  ] };
}

// The headline numbers, two to a row. The bending stress carries the verdict against yield and, behind its info
// button, what the theory leaves out; the deflection carries the cautions about it.
function BeamNumbers({ result, design }) {
  const U = useUnits(), { max: m, summary: s, material: mat, flags, unchecked } = result, n = s.n;
  const state = n < 1 ? 'crit' : n < 1.5 ? 'warn' : 'good';
  const defl = flags.filter((f) => /deflection|shear adds/.test(f));
  const tip = (label, lines) => (lines.length ? <InfoTip label={label}><span className="trust-tip">{lines.map((f) => <StatusNote key={f} as="span" state="warn" label="Caution">{f}</StatusNote>)}</span></InfoTip> : null);
  const stats = [
    { key: 'sigma', label: <>Bending stress{tip('what the bending stress leaves out', unchecked)}</>, value: U.stress(m.sigma.value), state: mat.Sy > 0 ? state : undefined,
      sub: mat.Sy > 0 ? `${num(n)}× under ${U.stress(mat.Sy)} yield` : `at ${U.length(m.sigma.x)}`, aria: state === 'crit' ? 'over yield' : state === 'warn' ? 'close to yield' : 'under yield' },
    { key: 'v', label: <>Deflection{tip('the deflection', defl)}</>, value: U.length(Math.abs(m.v.value)), state: defl.length ? 'warn' : undefined,
      sub: `L/${num(s.ratio)} at ${U.length(m.v.x)}`, aria: defl.length ? 'a caution: see its info' : undefined },
    { key: 'M', label: 'Bending moment', value: U.moment(Math.abs(m.M.value)), sub: `at ${U.length(m.M.x)}` },
    { key: 'V', label: 'Shear force', value: U.force(Math.abs(m.V.value)), sub: `${U.stress(m.tau.value)} shear stress` },
    { key: 'load', label: 'Load', value: U.force(s.load), sub: design.selfWeight ? `${U.force(s.selfWeight)} its own weight` : 'own weight left out' },
    { key: 'mass', label: 'Mass', value: U.mass(s.mass), sub: U.lineMass(s.mass / (design.L / 1000)) },
  ];
  return (
    <Tile className="key-numbers">
      {stats.map((st) => (
        <div key={st.key} className="key-numbers__item">
          <Stat label={st.label} value={st.value} sub={st.sub} state={st.state} />
          {st.aria && <span className="visually-hidden">{st.aria}</span>}
        </div>
      ))}
    </Tile>
  );
}

// The line beside the title: what is solved, or why it can't be.
function SolveLine({ design, error }) {
  const U = useUnits();
  const support = SUPPORTS.find((s) => s.value === design.support)?.label, shape = SHAPES.find((s) => s.value === design.section.shape)?.label;
  return (
    <div className="solve-line">
      <span className="solve-line__what">{`${support}, ${U.length(design.L)}, ${standardName(design.section) || shape.replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase())}`}</span>
      <span className="solve-line__status" aria-live="polite">{error && <><Status state="crit" size="sm" label="Can't solve" />{error}</>}</span>
    </div>
  );
}

export function BeamPage() {
  const design = useBeam((s) => s.design), hoverX = useBeam((s) => s.hoverX), setHoverX = useBeam((s) => s.setHoverX);
  const C = usePalette(), U = useUnits();
  // the plots' left margin, so the diagram's x scale is theirs
  const [left, setLeft] = useState(50);
  const solved = useMemo(() => { try { return { result: solveBeam(design) }; } catch (e) { return { error: e.expose ? e.message : 'The solver stopped.' }; } }, [design]);
  const r = solved.result;
  const drawn = useMemo(() => (r ? plots(r, C, U) : null), [r, C, U]);
  // the crosshair is kept in mm; the plots read and set it in their own unit
  const xk = drawn?.xk || 1;
  return (
    <div className="page">
      <main className="page__body">
        <div className="thermal-head">
          <PageHeader title="Beam" hint={PAGE_HINT} />
          <SolveLine design={design} error={solved.error} />
        </div>
        {r && <>
          <Section id="beam-results" title="Results">
            <Bento>
              <Tile span={8} spanMd={12} className="beam-along">
                <BeamDiagram design={design} result={r} left={left} right={RIGHT} hoverX={hoverX} onHoverX={setHoverX} />
                <ChartStack plots={drawn.stack} label="Shear, moment, deflection and bending stress along the beam" xLabel="x from the left end" xUnit={drawn.xUnit}
                  fixedX={[0, design.L / xk]} hoverX={hoverX === null ? null : hoverX / xk} onHoverX={(x) => setHoverX(x === null ? null : x * xk)} onMargin={setLeft} />
              </Tile>
              <div className="beam-side">
                <BeamNumbers result={r} design={design} />
                <SectionStress result={r} design={design} hoverX={hoverX} />
              </div>
            </Bento>
          </Section>
          <Section id="beam-equations" title="Equations">
            <Bento><BeamEquations design={design} result={r} /></Bento>
          </Section>
        </>}
      </main>
    </div>
  );
}
