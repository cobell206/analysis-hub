// The beam page: a beam calculator. Along the beam: the free-body diagram over the shear, moment, deflection and
// bending stress plots on one x axis; beside them the key numbers (the safety factor first) and the stresses through
// the section's depth; under them the lightest standard section that meets the design's criteria, and the hand
// calculation: the equations with this design's values. A beam with no load keeps the frame and offers load choices.
// Inputs are in Settings. The exact solver (engine/beam) takes microseconds, so the page solves as it renders.
import { useMemo, useState } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { Bento, Section, SectionRow, Tile, TitleRow } from '../../components/layout/Bento.jsx';
import { Solved } from '../../components/layout/Solved.jsx';
import { Ph, Stat, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { solveBeam } from '../../engine/beam/index.js';
import { SUPPORTS, deflectionLimit, isLoaded, requiredSafety } from '../../lib/beam/design.js';
import { requiredText } from '../../lib/format.js';
import { SHAPES } from '../../engine/beam/section.js';
import { standardName } from '../../lib/beam/sections.js';
import { useBeam } from '../../state/beam.js';
import { BeamDiagram } from './BeamDiagram.jsx';
import { BeamEquations } from './BeamEquations.jsx';
import { BeamOptimize } from './BeamOptimize.jsx';
import { AddLoads } from './BeamUnloaded.jsx';
import { SectionStress } from './SectionStress.jsx';
import { num, useUnits } from './format.js';

export const SECTIONS = [['beam-results', 'Analysis'], ['beam-optimization', 'Optimization'], ['beam-equations', 'Hand calculation']];

// The section links stay available while the beam's loads are edited.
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
  // and each line's largest and smallest value marked where it is (not one that is zero: an end, a free tip)
  const plot = (key, name, kind, lines) => {
    const frame = { key, name, height: 104 };
    if (!r) return { ...frame, plot: { yUnit: U.unit(kind)[0] } };
    const max = Math.max(...lines.map((l) => peak(l[1]))), [u, k] = U.unit(kind, max);
    const marks = lines.flatMap(([, ys, color]) => {
      const hi = ys.indexOf(Math.max(...ys)), lo = ys.indexOf(Math.min(...ys));
      return [[hi, false], [lo, true]].filter(([i]) => Math.abs(ys[i]) > 1e-9 * max && max > 0)
        .map(([i, below]) => ({ x: r.x[i] / xk, y: ys[i] / k, color, label: `${num(ys[i] / k)} ${u}`, below, pill: true }));
    });
    return { ...frame, plot: { zero: true, sfx: ` ${u}`, yUnit: u, dec: dec(max / k), marks, series: lines.map(([n, ys, color]) => ({ name: n, color, pts: r.x.map((x, i) => [x / xk, ys[i] / k]) })) } };
  };
  return { xUnit: xu, xk, stack: [
    plot('V', 'Shear force, V', 'force', [['Shear force', r?.V, C['t-fluid']]]),
    plot('M', 'Bending moment, M', 'moment', [['Bending moment', r?.M, C['t-fluid']]]),
    plot('v', 'Deflection, δ', 'length', [['Deflection', r?.v, C['t-fluid']]]),
    plot('s', 'Bending stress at the extreme fibres, σ', 'stress', [['Top fibre', r?.sigmaTop, C['t-peak']], ['Bottom fibre', r?.sigmaBot, C['t-fin']]]),
  ] };
}

// The headline numbers. First the safety factor: yield over the largest stress, in bending or in shear, whichever is
// smaller, against the factor the design asks for, over a bar of how much of the yield is used (its tick: the most the
// required factor allows). Behind its info button, what the theory leaves out. Then the deflection (with the cautions
// about it), the load and the mass.
function BeamNumbers({ result, design }) {
  const U = useUnits(), { max: m, summary: s, material: mat, flags = [], unchecked = [] } = result ?? {};
  const need = requiredSafety(design), n = s?.safety, shear = s?.governs === 'shear';
  const state = Number.isFinite(n) ? n < 1 ? 'crit' : n < need ? 'warn' : 'good' : undefined;
  // the stress that governs and the stress it yields at
  const stress = shear ? m.tau.value : m?.sigma.value, limit = shear ? mat.Sy / Math.sqrt(3) : mat?.Sy;
  const defl = flags.filter((f) => /deflection|shear adds/.test(f));
  // the deflection against its limit, the length over a number
  const dLimit = deflectionLimit(design), over = dLimit > 0 && s?.ratio < dLimit;
  const tip = (label, lines) => (lines.length ? <InfoTip label={label}><span className="trust-tip">{lines.map((f) => <StatusNote key={f} as="span" state="warn" label="Caution">{f}</StatusNote>)}</span></InfoTip> : null);
  const stats = [
    { key: 'v', label: <>Maximum deflection{tip('the deflection', defl)}</>, value: m && U.length(Math.abs(m.v.value)), state: over || defl.length ? 'warn' : s && dLimit > 0 ? 'good' : undefined,
      sub: <>{s ? `L/${num(s.ratio)}` : <Ph />}{dLimit > 0 && `, limit L/${dLimit}`}</>, aria: over ? 'over its limit' : defl.length ? 'a caution: see its info' : undefined },
    { key: 'load', label: 'Total load', value: s && U.force(s.load), sub: design.selfWeight ? 'incl. self-weight' : 'self-weight excluded' },
    { key: 'mass', label: 'Beam mass', value: s && U.mass(s.mass), sub: s ? U.lineMass(s.mass / (design.L / 1000)) : <Ph /> },
  ];
  return (
    <Tile className="beam-numbers" state={result ? undefined : 'empty'}>
      <div className="safety">
        <Stat label={<>Factor of safety{tip('what the factor of safety leaves out', unchecked)}</>} value={s && (state ? num(n) : '–')} state={state} sub={`required ≥ ${requiredText(need)}`} />
        {state && (
          <span className="visually-hidden">{state === 'crit' ? 'over yield' : state === 'warn' ? 'under the required factor' : 'meets the required factor'}</span>
        )}
        <div className={state ? `safety__bar is-${state}` : 'safety__bar'} aria-hidden="true">
          {state && <span className="safety__used" style={{ width: `${Math.min(1, stress / limit) * 100}%` }} />}
          <span className="safety__allowed" style={{ left: `${100 / need}%` }} />
        </div>
        <div className="safety__ends">
          <span>{s ? U.stress(stress) : <Ph />} {shear ? 'shear stress' : 'bending stress'}</span>
          <span>{s ? U.stress(limit) : <Ph />} {shear ? 'shear yield strength' : 'yield strength'}</span>
        </div>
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

function BeamTitle({ design, reset, ...slots }) {
  const U = useUnits();
  const support = SUPPORTS.find((s) => s.value === design.support)?.label, shape = SHAPES.find((s) => s.value === design.section.shape)?.label;
  const what = [support, U.length(design.L), standardName(design.section) || shape?.replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase())].filter(Boolean).join(', ');
  return <TitleRow title="Beam" hint={PAGE_HINT} what={what} actions={<>{reset}<SaveBar kind="beam" /></>} {...slots} />;
}

// (exported for its markup test)
export function BeamContent({ design, result, state }) {
  const hoverX = useBeam((s) => s.hoverX), setHoverX = useBeam((s) => s.setHoverX);
  const C = usePalette(), U = useUnits();
  // the plots' left margin, so the diagram's x scale is theirs
  const [left, setLeft] = useState(50);
  const r = isLoaded(design) ? result : undefined;
  const drawn = useMemo(() => plots(r, C, U), [r, C, U]);
  // the crosshair is kept in mm; the plots read and set it in their own unit
  const xk = drawn.xk, hover = r ? hoverX : null, empty = r ? undefined : 'empty';
  // The buttons add to the design in the store, so they show only while the frame under them is that design's:
  // not over the last solved design kept through an edit that cannot be solved.
  const canAddLoads = !isLoaded(design) && state !== 'stale';
  return <>
    <Section id="beam-results" title="Analysis">
      <Bento>
        <Tile span={8} spanMd={12} className="beam-along" state={empty}>
          <BeamDiagram design={design} result={r} left={left} right={RIGHT} hoverX={hover} onHoverX={r ? setHoverX : undefined} />
          <div className="beam-plots">
            <ChartStack plots={drawn.stack} label="Shear, moment, deflection and bending stress along the beam" xLabel="x from the left end" xUnit={drawn.xUnit}
              fixedX={[0, design.L / xk]} hoverX={hover === null ? null : hover / xk} onHoverX={r ? (x) => setHoverX(x === null ? null : x * xk) : undefined} onMargin={setLeft} />
            {canAddLoads && <AddLoads />}
          </div>
        </Tile>
        <div className="beam-side">
          <BeamNumbers result={r} design={design} />
          <SectionStress result={r} design={design} hoverX={hover} />
        </div>
      </Bento>
    </Section>
    <SectionRow>
      <Section id="beam-optimization" title="Optimization" className="section-row__narrow">
        <BeamOptimize design={design} result={r} stale={state === 'stale'} />
      </Section>
      <Section id="beam-equations" title="Hand calculation" className="section-row__wide" hint="The textbook formulas behind the numbers above, worked with this beam's values so they can be checked on paper.">
        <BeamEquations design={design} result={r} />
      </Section>
    </SectionRow>
  </>;
}

export function BeamPage() {
  const design = useBeam((s) => s.design);
  const solved = useMemo(() => { try { return { result: solveBeam(design) }; } catch (e) { return { error: e.expose ? e.message : 'The solver stopped.' }; } }, [design]);
  return (
    <div className="page">
      <main className="page__body">
        <Solved design={design} {...solved} onReset={() => useBeam.getState().reset()} onRestore={(d) => useBeam.getState().load(d)} title={(slots) => <BeamTitle design={design} {...slots} />}>
          {(s) => <BeamContent {...s} />}
        </Solved>
      </main>
    </div>
  );
}
