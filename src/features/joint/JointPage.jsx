// The Fasteners page: a bolted joint or a pinned joint. The joint drawn to scale beside its key numbers (the factor of
// the check that governs first, and a bolt pattern in plan with each bolt's share); every way it can fail as a row of checks, with (a bolted joint) the bolt's and the
// clamp's force against the axial load; under them the equations with this design's values. Every input is in the
// Settings drawer (the title row's gear); the solver (engine/joint) is closed form and takes microseconds, so the page
// solves as it renders.
import { useMemo, useState } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { SettingsButton } from '../settings/SettingsDrawer.jsx';
import { Bento, Section, SectionRow, Tile, TitleRow } from '../../components/layout/Bento.jsx';
import { Solved } from '../../components/layout/Solved.jsx';
import { Legend, Ph, Stat, Status, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { solveJoint } from '../../engine/joint/index.js';
import { KINDS } from '../../lib/joint/design.js';
import { useJoint } from '../../state/joint.js';
import { PatternDrawing } from './PatternDrawing.jsx';
import { JointEquations } from './JointEquations.jsx';
import { JointOptimize } from './JointOptimize.jsx';
import { JointView } from './JointView.jsx';
import { num, useUnits } from './format.js';


const PAGE_HINT = 'A preloaded bolt and its plates as two springs (Shigley, chapter 8), or a pin in shear with the parts it joins. Each way the joint can fail is a check of its own. Fatigue and the loss of preload over time are not checked.';
const stateOf = (c) => (c.n < 1 ? 'crit' : c.ok ? 'good' : 'warn');
const factor = (n) => (Number.isFinite(n) ? num(n) : '–');
const BOLT_VIEW_HINT = 'To scale, cut away by a quarter; the bolt stays whole. Dashed on the cut: the 30° pressure cone the plates\' stiffness comes from. Drag to turn, pinch or ctrl-scroll to zoom, or pick an axis to look along it: y gives a half section. Point at a check to see where it acts.';
const PIN_VIEW_HINT = 'To scale, cut away by a quarter; the pin stays whole. The rings around the pin: the planes it is sheared at. Drag to turn, pinch or ctrl-scroll to zoom, or pick an axis to look along it. Point at a check to see where it acts.';
const Cautions = ({ lines }) => <span className="trust-tip">{lines.map((f) => <StatusNote key={f} as="span" state="warn" label="Caution">{f}</StatusNote>)}</span>;

// The headline numbers. First the factor of the check that governs (the least against the factor it needs), over a
// bar of how much of its capacity is used (its tick: the most the required factor allows); behind its info button,
// what the model leaves out. Then three numbers of the joint's own.
function JointNumbers({ result: r, bolt }) {
  const U = useUnits(), g = r?.governing, finite = Number.isFinite(g?.n), state = finite ? stateOf(g) : undefined;
  const used = finite ? Math.min(1, g.demand / Math.max(g.capacity, 1e-300)) : 0;
  const stats = bolt ? [
    { key: 'preload', label: 'Preload', value: r && U.force(r.preload.nominal), sub: r ? `${num(100 * r.preload.share)} % of proof, ${U.force(r.preload.min)} to ${U.force(r.preload.max)}` : <Ph /> },
    { key: 'torque', label: 'Torque', value: r && U.torque(r.torque.total), sub: r ? `nut factor ${num(r.torque.K)}` : <Ph /> },
    { key: 'C', label: 'Bolt\'s share', value: r && `${num(100 * r.stiffness.C)} %`, sub: 'of an axial load' },
  ] : [
    { key: 'load', label: 'Load', value: r && U.force(r.load), sub: r && (r.pin.planes === 2 ? 'half to each ear' : 'plate to plate') },
    { key: 'shear', label: 'Pin shear', value: r && (r.pin.spring ? U.force(r.load / r.pin.planes) : U.stress(r.load / (r.pin.planes * r.pin.area))), sub: r && (r.pin.planes === 2 ? 'at each of two planes' : 'at one plane') },
    { key: 'moment', label: 'Pin moment', value: r && (r.moment === null ? '–' : U.moment(r.moment)), sub: r && (r.moment === null ? 'not checked' : 'at its middle') },
  ];
  return (
    <Tile className="beam-numbers joint-numbers" state={r ? undefined : 'empty'}>
      <div className="safety">
        <Stat label={<>Safety factor{r && <InfoTip label="what the safety factor leaves out"><Cautions lines={r.unchecked} /></InfoTip>}</>} value={g && factor(g.n)} state={state}
          sub={finite ? `${g.label.toLowerCase()} governs, needs ${+g.required.toFixed(2)}` : r ? 'no load' : <Ph />} />
        {(finite || !r) && <>
          {finite && <span className="visually-hidden">{state === 'crit' ? 'over its limit' : state === 'warn' ? 'under the required factor' : 'meets the required factor'}</span>}
          <div className={state ? `safety__bar is-${state}` : 'safety__bar'} aria-hidden="true">
            {finite && <>
              <span className="safety__used" style={{ width: `${used * 100}%` }} />
              <span className="safety__allowed" style={{ left: `${100 / g.required}%` }} />
            </>}
          </div>
          <div className="safety__ends">
            <span>{finite ? U.of(g.unit, g.demand) : <Ph />}</span>
            <span>{finite ? U.of(g.unit, g.capacity) : <Ph />} limit</span>
          </div>
        </>}
      </div>
      <div className="beam-numbers__row">
        {stats.map((st) => <div key={st.key} className="key-numbers__item"><Stat label={st.label} value={st.value} sub={st.sub} /></div>)}
      </div>
    </Tile>
  );
}

// Where the tightening torque goes: the pitch's share stretches the bolt, the rest is friction.
function TorqueSplit({ result: r }) {
  const U = useUnits(), C = usePalette(), q = r?.torque;
  const parts = [['Stretching the bolt', q?.pitch, C['t-fluid']], ['Friction in the threads', q?.thread, C['t-fin']], ['Friction under the head', q?.head, C['t-base']]];
  return (
    <Tile className="torque-split" title="Where the torque goes" state={r ? undefined : 'empty'} hint="Only the thread's pitch turns torque into preload; the rest is friction, which is why the preload is only as sure as the friction is.">
      <div className="torque-split__bar" role={q ? 'img' : undefined} aria-label={q && parts.map(([name, v]) => `${name} ${num(100 * v / q.total)} %`).join(', ')}>
        {q && parts.map(([name, v, color]) => <span key={name} style={{ flexGrow: Math.max(v, 0), background: color }} />)}
      </div>
      <dl className="torque-split__list">
        {parts.map(([name, v, color]) => <div key={name}><dt><i className="swatch" style={{ background: color }} />{name}</dt><dd>{q ? `${num(100 * v / q.total)} %` : <Ph />}<span>{q ? U.torque(v, q.total) : <Ph />}</span></dd></div>)}
      </dl>
    </Tile>
  );
}

// The check picked in the Checks table, held with the joint it was picked on (its kind and its checks' ids): when
// either changes, as the row under the pointer goes away, nothing is picked.
const pickKey = (design, r) => `${design.kind}:${r ? r.checks.map((c) => c.id).join() : ''}`;
export const pickOn = (design, r, id) => ({ key: pickKey(design, r), id });
export const pickedCheck = (pick, design, r) => (pick.key === pickKey(design, r) ? pick.id : null);

// A row picks its check while a mouse or pen points at it, or while its info button has focus. A finger has no hover:
// a tap on the row picks it and a second lets it go (a tap on its info button picks it by focus).
export function pickHandlers(id, picked, onPick) {
  return {
    onPointerEnter: (e) => { if (e.pointerType !== 'touch') onPick(id); },
    onPointerLeave: (e) => { if (e.pointerType !== 'touch') onPick(null); },
    onPointerUp: (e) => { if (e.pointerType === 'touch' && !e.target.closest?.('button')) onPick(picked === id ? null : id); },
    onFocus: () => onPick(id),
    onBlur: () => onPick(null),
  };
}

// Every check as a row: what is compared (behind its info button), the demand, the capacity, the factor and the
// factor it needs. Above them, the cautions about this design. A picked row (pickHandlers) has the fasteners view
// light the place it checks.
function Checks({ result: r, span, picked, onPick }) {
  const U = useUnits();
  return (
    <Tile span={span} spanMd={12} flush title="Checks" state={r ? undefined : 'empty'} hint="Each row is one way the joint can fail: the factor is its capacity over its demand. The check with the least factor against the one it needs governs.">
      {r?.flags.length > 0 && <div className="joint-flags">{r.flags.map((f) => <StatusNote key={f} state="warn" label="Caution">{f}</StatusNote>)}</div>}
      <Table variant="readout" className="joint-checks">
        <thead><tr><th scope="col">Check</th><th scope="col">Demand</th><th scope="col">Capacity</th><th scope="col">Factor</th><th scope="col">Needs</th></tr></thead>
        <tbody>
          {r ? r.checks.map((c) => (
            <tr key={c.id} className={c === r.governing ? 'is-governing' : undefined}
              {...pickHandlers(c.id, picked, onPick)}>
              <th scope="row"><span className="joint-checks__name">{c.label}<InfoTip label={c.label}>{c.basis}</InfoTip></span></th>
              <td>{U.of(c.unit, c.demand)}</td>
              <td>{U.of(c.unit, c.capacity)}</td>
              <td><span className="joint-checks__factor"><Status state={stateOf(c)} size="sm" label={c.ok ? 'meets its factor' : c.n < 1 ? 'over its limit' : 'under the required factor'} />{factor(c.n)}</span></td>
              <td>{+c.required.toFixed(2)}</td>
            </tr>
          )) : <tr><th scope="row"><Ph /></th><td><Ph /></td><td><Ph /></td><td><Ph /></td><td><Ph /></td></tr>}
        </tbody>
      </Table>
    </Tile>
  );
}

// The bolt's force at the highest preload and the clamp force at the lowest, against the axial load on one bolt: the
// bolt takes its share until the members part, then all of it; the proof load across, the design's load marked.
function LoadChart({ result: r }) {
  const U = useUnits(), C = usePalette();
  const plot = useMemo(() => {
    if (!r) {
      const [unit] = U.unit('force');
      return { unit, plot: { yUnit: unit } };
    }
    const { min, max, proof } = r.preload, k = r.stiffness.C, P = r.load.axial, sepMin = min / (1 - k), sepMax = max / (1 - k), end = Math.max(1.15 * sepMax, 1.5 * P);
    const [u, f] = U.unit('force', Math.max(proof, end));
    const xs = [...new Set([0, P, sepMin, sepMax, end])].filter((x) => x >= 0 && x <= end).sort((a, b) => a - b);
    const bolt = (x) => Math.max(max + k * x, x), clamp = (x) => Math.max(0, min - (1 - k) * x);
    const peak = Math.max(proof, bolt(end)) / f, dec = Math.max(0, Math.min(3, 2 - Math.floor(Math.log10(peak || 1))));
    return {
      unit: u,
      plot: {
        zero: true, sfx: ` ${u}`, yUnit: u, dec,
        series: [
          { name: 'Bolt, highest preload', color: C['t-peak'], pts: xs.map((x) => [x / f, bolt(x) / f]) },
          { name: 'Clamp, lowest preload', color: C['t-fluid'], pts: xs.map((x) => [x / f, clamp(x) / f]) },
        ],
        refs: [{ y: proof / f, color: C['ink-2'], label: 'Proof load', end: true }],
        xRefs: P > 0 ? [{ x: P / f, color: C['ink-2'], label: 'Load' }] : [],
      },
    };
  }, [r, U, C]);
  return (
    <Tile span={4} spanMd={12} state={r ? undefined : 'empty'} title="Bolt and clamp force" hint="Against the axial load on one bolt. The bolt takes only its share of the load while the plates stay clamped; where the clamp force reaches zero they part, and the bolt carries all of it.">
      <Legend small items={[{ kind: 'line', color: C['t-peak'], label: 'Bolt, at the highest preload' }, { kind: 'line', color: C['t-fluid'], label: 'Clamp, at the lowest preload' }]} />
      <Chart plot={plot.plot} label="Bolt force and clamp force against the axial load on one bolt" xLabel="Axial load on one bolt" xUnit={plot.unit} xZero height={210} />
    </Tile>
  );
}

function JointTitle({ design, reset, ...slots }) {
  const U = useUnits(), b = design.bolt, p = design.pin;
  const what = design.kind === 'bolt'
    ? `${b.thread === 'custom' ? `${U.length(b.custom.d)} thread` : b.thread} × ${U.length(b.length)}, ${b.fastening === 'tapped' ? 'tapped hole' : 'nut'}${b.pattern?.on ? ', the most loaded of a pattern' : b.count > 1 ? `, one of ${b.count}` : ''}`
    : `${U.length(p.d)} ${p.kind === 'spring' ? 'spring pin' : 'pin'}, ${p.shear} shear`;
  const kind = <Segmented label="Joint" value={design.kind} onChange={(v) => useJoint.getState().set('kind', v)} options={KINDS.map((k) => ({ value: k.value, label: k.short }))} />;
  return <TitleRow title="Fasteners" hint={PAGE_HINT} what={what} whatControl={kind} actions={<>{reset}<SaveBar kind="joint" /><SettingsButton size="sm" /></>} {...slots} />;
}

function JointContent({ design, result: r, state }) {
  const bolt = design.kind === 'bolt', empty = r ? undefined : 'empty', [pick, setPick] = useState(() => pickOn(design, r, null));
  const picked = pickedCheck(pick, design, r), onPick = (id) => setPick(pickOn(design, r, id));
  return <>
    <Section id="joint-results" title="Results">
      <Bento>
        <Tile span={8} spanMd={12} className="joint-figure" flush state={empty}>
          <JointView design={design} result={r} picked={picked} title={bolt ? 'Bolted joint' : 'Pinned joint'} hint={bolt ? BOLT_VIEW_HINT : PIN_VIEW_HINT} />
        </Tile>
        <div className="beam-side joint-side">
          <JointNumbers result={r} bolt={bolt} />
          {bolt && <TorqueSplit result={r} />}
        </div>
        {bolt && design.bolt.pattern?.on && <Tile title="Bolt pattern" state={empty} unit={r?.pattern && `${r.pattern.bolts.length} bolts`} hint="The loads act at one point and the bolts share them as a rigid plate would: equally, plus what the loads' moment about the bolts' centroid adds. The checks use the largest tension and the largest shear any bolt takes.">
          <PatternDrawing design={design} result={r} />
        </Tile>}
      </Bento>
    </Section>
    <Section id="joint-checks" title="Checks">
      <Bento>
        <Checks result={r} span={bolt ? 8 : 12} picked={picked} onPick={onPick} />
        {bolt && <LoadChart result={r} />}
      </Bento>
    </Section>
    <SectionRow>
      <Section id="joint-optimization" title="Optimization" className="section-row__narrow">
        <JointOptimize design={design} result={r} stale={state === 'stale'} />
      </Section>
      <Section id="joint-equations" title="Equations" className="section-row__wide">
        <JointEquations design={design} result={r} />
      </Section>
    </SectionRow>
  </>;
}

export function JointPage() {
  const design = useJoint((s) => s.design);
  const solved = useMemo(() => { try { return { result: solveJoint(design) }; } catch (e) { return { error: e.expose ? e.message : 'The solver stopped.' }; } }, [design]);
  return (
    <div className="page">
      <main className="page__body">
        <Solved design={design} {...solved} onReset={() => useJoint.getState().reset()} onRestore={(d) => useJoint.getState().load(d)} title={(slots) => <JointTitle design={design} {...slots} />}>
          {(s) => <JointContent {...s} />}
        </Solved>
      </main>
    </div>
  );
}
