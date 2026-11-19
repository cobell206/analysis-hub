// The beam page: a beam calculator. Along the beam: the free-body diagram over the shear, moment, deflection and
// bending stress plots on one x axis; beside them the key numbers (the safety factor first) and the stresses through
// the section's depth; under them the lightest standard section that meets the design's criteria, and the hand
// calculation: the equations with this design's values. A beam with no load shows the loads to start from instead. Every input is in the Settings drawer (the navbar's gear); the
// solver (engine/beam) is exact and takes microseconds, so the page solves as it renders.
import { useMemo, useState } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { Bento, PageHeader, Section, SectionRow, Tile } from '../../components/layout/Bento.jsx';
import { Solved } from '../../components/layout/Solved.jsx';
import { Stat, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { solveBeam } from '../../engine/beam/index.js';
import { SUPPORTS, deflectionLimit, isLoaded, requiredSafety } from '../../lib/beam/design.js';
import { SHAPES } from '../../engine/beam/section.js';
import { standardName } from '../../lib/beam/sections.js';
import { useBeam } from '../../state/beam.js';
import { BeamDiagram } from './BeamDiagram.jsx';
import { BeamEquations } from './BeamEquations.jsx';
import { BeamOptimize } from './BeamOptimize.jsx';
import { AddLoads, SectionCard } from './BeamUnloaded.jsx';
import { SectionStress } from './SectionStress.jsx';
import { num, useUnits } from './format.js';

export const SECTIONS = [['beam-results', 'Analysis'], ['beam-optimization', 'Optimization'], ['beam-equations', 'Hand calculation']];

// The section links, in the navbar: the one way to move around the page. A beam with no load has only its first.
export function BeamNav() {
  const loaded = useBeam((s) => isLoaded(s.design));
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.slice(0, loaded ? undefined : 1).map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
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
  // and each line's largest and smallest value marked where it is (not one that is zero: an end, a free tip)
  const plot = (key, name, kind, lines) => {
    const max = Math.max(...lines.map((l) => peak(l[1]))), [u, k] = U.unit(kind, max);
    const marks = lines.flatMap(([, ys, color]) => {
      const hi = ys.indexOf(Math.max(...ys)), lo = ys.indexOf(Math.min(...ys));
      return [[hi, false], [lo, true]].filter(([i]) => Math.abs(ys[i]) > 1e-9 * max && max > 0)
        .map(([i, below]) => ({ x: r.x[i] / xk, y: ys[i] / k, color, label: `${num(ys[i] / k)} ${u}`, below, pill: true }));
    });
    return { key, name, height: 104, plot: { zero: true, sfx: ` ${u}`, yUnit: u, dec: dec(max / k), marks, series: lines.map(([n, ys, color]) => ({ name: n, color, pts: r.x.map((x, i) => [x / xk, ys[i] / k]) })) } };
  };
  return { xUnit: xu, xk, stack: [
    plot('V', 'Shear force, V', 'force', [['Shear force', r.V, C['t-fluid']]]),
    plot('M', 'Bending moment, M', 'moment', [['Bending moment', r.M, C['t-fluid']]]),
    plot('v', 'Deflection, δ', 'length', [['Deflection', r.v, C['t-fluid']]]),
    plot('s', 'Bending stress at the extreme fibres, σ', 'stress', [['Top fibre', r.sigmaTop, C['t-peak']], ['Bottom fibre', r.sigmaBot, C['t-fin']]]),
  ] };
}

// The headline numbers. First the safety factor: yield over the largest stress, in bending or in shear, whichever is
// smaller, against the factor the design asks for, over a bar of how much of the yield is used (its tick: the most the
// required factor allows). Behind its info button, what the theory leaves out. Then the deflection (with the cautions
// about it), the load and the mass.
function BeamNumbers({ result, design }) {
  const U = useUnits(), { max: m, summary: s, material: mat, flags, unchecked } = result;
  const need = requiredSafety(design), n = s.safety, shear = s.governs === 'shear';
  const state = n < 1 ? 'crit' : n < need ? 'warn' : 'good';
  // the stress that governs and the stress it yields at
  const stress = shear ? m.tau.value : m.sigma.value, limit = shear ? mat.Sy / Math.sqrt(3) : mat.Sy, used = Math.min(1, stress / limit);
  const defl = flags.filter((f) => /deflection|shear adds/.test(f));
  // the deflection against its limit, the length over a number
  const dLimit = deflectionLimit(design), over = dLimit > 0 && s.ratio < dLimit;
  const tip = (label, lines) => (lines.length ? <InfoTip label={label}><span className="trust-tip">{lines.map((f) => <StatusNote key={f} as="span" state="warn" label="Caution">{f}</StatusNote>)}</span></InfoTip> : null);
  const stats = [
    { key: 'v', label: <>Maximum deflection{tip('the deflection', defl)}</>, value: U.length(Math.abs(m.v.value)), state: over || defl.length ? 'warn' : dLimit > 0 ? 'good' : undefined,
      sub: `L/${num(s.ratio)}${dLimit > 0 ? `, limit L/${dLimit}` : ''}`, aria: over ? 'over its limit' : defl.length ? 'a caution: see its info' : undefined },
    { key: 'load', label: 'Total load', value: U.force(s.load), sub: design.selfWeight ? 'incl. self-weight' : 'self-weight excluded' },
    { key: 'mass', label: 'Beam mass', value: U.mass(s.mass), sub: U.lineMass(s.mass / (design.L / 1000)) },
  ];
  return (
    <Tile className="beam-numbers">
      <div className="safety">
        <Stat label={<>Factor of safety{tip('what the factor of safety leaves out', unchecked)}</>} value={Number.isFinite(n) ? num(n) : '–'} state={Number.isFinite(n) ? state : undefined} sub={`required ≥ ${+need.toFixed(2)}`} />
        {Number.isFinite(n) && <>
          <span className="visually-hidden">{state === 'crit' ? 'over yield' : state === 'warn' ? 'under the required factor' : 'meets the required factor'}</span>
          <div className={`safety__bar is-${state}`} aria-hidden="true">
            <span className="safety__used" style={{ width: `${used * 100}%` }} />
            <span className="safety__allowed" style={{ left: `${100 / need}%` }} />
          </div>
          <div className="safety__ends">
            <span>{`${U.stress(stress)} ${shear ? 'shear stress' : 'bending stress'}`}</span>
            <span>{`${U.stress(limit)} ${shear ? 'shear yield strength' : 'yield strength'}`}</span>
          </div>
        </>}
      </div>
      <div className="beam-numbers__row">
        {stats.map((st) => (
          <div key={st.key} className="key-numbers__item">
            <Stat label={st.label} value={st.value} sub={st.sub} state={st.state} />
            {st.aria && <span className="visually-hidden">{st.aria}</span>}
          </div>
        ))}
      </div>
    </Tile>
  );
}

// The line beside the title: what is being solved.
function SolveLine({ design }) {
  const U = useUnits();
  const support = SUPPORTS.find((s) => s.value === design.support)?.label, shape = SHAPES.find((s) => s.value === design.section.shape)?.label;
  return (
    <div className="solve-line">
      <span className="solve-line__what">{`${support}, ${U.length(design.L)}, ${standardName(design.section) || shape.replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase())}`}</span>
    </div>
  );
}

// The page under its header, for a design that solved.
function BeamContent({ design, result: r }) {
  const hoverX = useBeam((s) => s.hoverX), setHoverX = useBeam((s) => s.setHoverX);
  const C = usePalette(), U = useUnits();
  // the plots' left margin, so the diagram's x scale is theirs
  const [left, setLeft] = useState(50);
  const loaded = isLoaded(design);
  const drawn = useMemo(() => plots(r, C, U), [r, C, U]);
  // the crosshair is kept in mm; the plots read and set it in their own unit
  const xk = drawn.xk || 1;
  return <>
    <Section id="beam-results" title="Analysis">
      <Bento>
        <Tile span={8} spanMd={12} className="beam-along">
          <BeamDiagram design={design} result={r} left={left} right={RIGHT} hoverX={loaded ? hoverX : null} onHoverX={loaded ? setHoverX : () => {}} />
          {/* nothing on the beam yet: the loads to start from, in place of four flat plots */}
          {loaded ? <ChartStack plots={drawn.stack} label="Shear, moment, deflection and bending stress along the beam" xLabel="x from the left end" xUnit={drawn.xUnit}
            fixedX={[0, design.L / xk]} hoverX={hoverX === null ? null : hoverX / xk} onHoverX={(x) => setHoverX(x === null ? null : x * xk)} onMargin={setLeft} />
            : <AddLoads />}
        </Tile>
        <div className="beam-side">
          {loaded ? <>
            <BeamNumbers result={r} design={design} />
            <SectionStress result={r} design={design} hoverX={hoverX} />
          </> : <SectionCard result={r} design={design} />}
        </div>
      </Bento>
    </Section>
    {loaded && <SectionRow>
      <Section id="beam-optimization" title="Optimization" className="section-row__narrow">
        <BeamOptimize design={design} result={r} />
      </Section>
      <Section id="beam-equations" title="Hand calculation" className="section-row__wide" hint="The textbook formulas behind the numbers above, worked with this beam's values so they can be checked on paper.">
        <BeamEquations design={design} result={r} />
      </Section>
    </SectionRow>}
  </>;
}

export function BeamPage() {
  const design = useBeam((s) => s.design);
  const solved = useMemo(() => { try { return { result: solveBeam(design) }; } catch (e) { return { error: e.expose ? e.message : 'The solver stopped.' }; } }, [design]);
  return (
    <div className="page">
      <main className="page__body">
        <div className="thermal-head">
          <PageHeader title="Beam" hint={PAGE_HINT} />
          <SolveLine design={design} />
          <SaveBar kind="beam" />
        </div>
        {/* a design that can't be solved leaves the last one that could on screen, under why (components/layout/Solved) */}
        <Solved what="beam" design={design} result={solved.result} error={solved.error} onReset={() => useBeam.getState().reset()}>
          {(s) => <BeamContent design={s.design} result={s.result} />}
        </Solved>
      </main>
    </div>
  );
}
