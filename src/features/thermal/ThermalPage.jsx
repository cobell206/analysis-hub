// The thermal page: a heat sink design tool. The headline numbers, the temperature field (3D, section, underside)
// with lines through it, the warm-up run, the flow's operating point, which setting a small change helps most and the
// fin types side by side. Every input is
// in the Settings drawer (the navbar's gear); the solver (engine/thermal) runs in a worker on every change.
import { Bento, PageHeader, Section } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES, FLUIDS, totalPower } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { FieldView } from './FieldView.jsx';
import { FinCompare } from './FinCompare.jsx';
import { FlowSection } from './FlowSection.jsx';
import { ProfileCharts } from './ProfileCharts.jsx';
import { ResultStats } from './ResultStats.jsx';
import { Sensitivity } from './Sensitivity.jsx';
import { ThermalDock, WarmUp } from './WarmUp.jsx';

const SECTIONS = [['th-field', 'Temperature'], ['th-warmup', 'Warm-up'], ['th-flow', 'Flow'], ['th-sensitivity', 'Sensitivity'], ['th-compare', 'Fin types']];

// The section links, in the navbar: the one way to move around the page. Warm-up is there while there is a run.
export function ThermalNav() {
  const run = useThermal((s) => s.solve.result?.series.t.length > 0);
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.filter(([id]) => run || id !== 'th-warmup').map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
    </nav>
  );
}

const PAGE_HINT = 'Conduction in the base and fins, coupled to the coolant between them, with published correlations for heat transfer and pressure drop. Method and validation are in docs/thermal-solver.md.';
const FIELD_HINT = 'Every view shares one temperature scale. In 3D, drag to orbit, ctrl-scroll to zoom and shift-drag to pan; click a fin or pin to follow it in the charts.';

// The line beside the title: what is being solved, and the solver's state while it works or when it can't. The
// solve's size and timings are in Settings, Solver.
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
          <Section id="th-field" title="Temperature" hint={FIELD_HINT} className={stale ? 'is-stale' : undefined}>
            <Bento>
              <FieldView result={r} stale={stale} />
              <ProfileCharts result={r} />
            </Bento>
          </Section>
          {r.series.t.length > 0 && <WarmUp result={r} design={design} />}
          <FlowSection result={r} design={design} />
          <Sensitivity rows={solve.sensitivity} stale={solve.sensitivityId !== solve.id} dp={r.summary.dp} />
          <FinCompare compare={solve.compare} stale={solve.compareId !== solve.id} design={design} />
        </>}
      </main>
      <ThermalDock result={r} />
    </div>
  );
}
