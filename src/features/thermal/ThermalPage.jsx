// The thermal page: a heat sink design tool. The headline numbers, the temperature field (3D, section, underside)
// with lines through it, the warm-up run, the flow's operating point, which change helps most (a setting moved either
// way, one over a wider range, the other fin types) and, once run for this design, the CFD check against the solver.
// How far to trust the numbers is with the thermal resistance (ResultStats). Every input is in the Settings drawer
// (the navbar's gear); the solver (engine/thermal) runs in a worker on every change.
import { Bento, PageHeader, Section, Stack } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useWide } from '../../hooks/useElementWidth.js';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES, FLUIDS, totalPower } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { CfdButton, CfdSection, useCfdCurrent } from './CfdCheck.jsx';
import { FieldView } from './FieldView.jsx';
import { FlowSection } from './FlowSection.jsx';
import { AlongTile, ProfileCharts, UpTile } from './ProfileCharts.jsx';
import { ResultStats } from './ResultStats.jsx';
import { Sensitivity } from './Sensitivity.jsx';
import { ThermalDock, WarmUp } from './WarmUp.jsx';

export const SECTIONS = [['th-field', 'Temperature field'], ['th-warmup', 'Transient'], ['th-flow', 'Hydraulics'], ['th-sensitivity', 'Sensitivity'], ['th-cfd', 'CFD validation']];

// The section links, in the navbar: the one way to move around the page. Warm-up is there while there is a run, the
// CFD check while its results are for the design on screen.
export function ThermalNav() {
  const run = useThermal((s) => s.solve.result?.series.t.length > 0), cfd = useCfdCurrent();
  const shown = { 'th-warmup': run, 'th-cfd': cfd };
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.filter(([id]) => shown[id] ?? true).map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
    </nav>
  );
}

const PAGE_HINT = 'Conduction in the base and fins, coupled to the coolant between them, with published correlations for heat transfer and pressure drop. Method and validation are in docs/thermal-solver.md.';
const FIELD_HINT = 'Every view shares one temperature scale. In 3D, drag to orbit, ctrl-scroll to zoom and shift-drag to pan; click a fin or pin to follow it in the charts.';

// The temperature field: one view at a time with the charts beside it, or on a wide screen the three views at once,
// the underside over the chart along the flow (one length scale) and the section over the chart up the fin.
function Temperature({ result, stale }) {
  const wide = useWide();
  return (
    <Section id="th-field" title="Temperature field" hint={FIELD_HINT} className={stale ? 'is-stale' : undefined}>
      <Bento>
        {wide ? <>
          <FieldView result={result} stale={stale} only="3d" />
          <Stack span={3} className="field-col"><FieldView result={result} stale={stale} only="under" /><AlongTile result={result} aligned /></Stack>
          <Stack span={3} className="field-col"><FieldView result={result} stale={stale} only="section" /><UpTile result={result} /></Stack>
        </> : <>
          <FieldView result={result} stale={stale} />
          <ProfileCharts result={result} />
        </>}
      </Bento>
    </Section>
  );
}

// The line beside the title: what is being solved, the solver's state while it works or when it can't, and the CFD
// check's button (or its run's progress). The solve's size and timings are in Settings, Solver.
function SolveLine({ solve, design }) {
  const ft = FIN_TYPES.find((t) => t.value === design.fin.type);
  const what = `${ft.label}, ${fmt(totalPower(design), 0)} W into ${FLUIDS[design.coolant.fluid].label.toLowerCase()} at ${fmt(design.coolant.Tin, 0)} °C`;
  let status = null;
  if (solve.status === 'error') status = <><Status state="crit" size="sm" label="Can't solve" />{solve.error}</>;
  else if (solve.status !== 'done') status = <><Icon name="spinner" className="icon-spin" />Solving…</>;
  return (
    <div className="solve-line">
      <span className="solve-line__what">{what}</span>
      <span className="solve-line__status" aria-live="polite">{status}</span>
      <CfdButton />
    </div>
  );
}

export function ThermalPage() {
  const solve = useThermal((s) => s.solve), design = useThermal((s) => s.design);
  const r = solve.result, stale = solve.status !== 'done';
  return (
    <div className="page">
      <main className="page__body">
        <div className="thermal-head">
          <PageHeader title="Thermal" hint={PAGE_HINT} />
          <SolveLine solve={solve} design={design} />
        </div>
        {r && <>
          <ResultStats result={r} design={design} />
          <Temperature result={r} stale={stale} />
          {/* on a very wide screen Warm-up and Flow share a row (styles: .section-pair) */}
          {r.series.t.length > 0
            ? <div className="section-pair"><WarmUp result={r} design={design} /><FlowSection result={r} design={design} /></div>
            : <FlowSection result={r} design={design} />}
          <Sensitivity solve={solve} design={design} />
          <CfdSection />
        </>}
      </main>
      <ThermalDock result={r} />
    </div>
  );
}
