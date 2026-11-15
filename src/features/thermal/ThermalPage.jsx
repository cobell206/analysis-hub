// The thermal page: a heat sink design tool. The results (the temperature field in 3D, and beside it the key
// numbers, the axial temperature profile, the transient run and the operating point), which change helps most (a
// setting moved either way, one over a wider range, the other fin types) and, once run for this design, the CFD check
// against the solver. How far to trust the numbers is with the thermal resistance (KeyNumbers). Every input is in the
// Settings drawer (the navbar's gear); the solver (engine/thermal) runs in a worker on every change.
import { Bento, PageHeader, Section } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES, FLUIDS, totalPower } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { CfdSection, useCfdBusy } from './CfdCheck.jsx';
import { FieldView } from './FieldView.jsx';
import { OperatingPoint } from './OperatingPoint.jsx';
import { AxialProfile } from './ProfileCharts.jsx';
import { KeyNumbers } from './KeyNumbers.jsx';
import { Sensitivity } from './Sensitivity.jsx';
import { ThermalDock, TimeTile } from './Transient.jsx';
import { cx } from '../../lib/format.js';

export const SECTIONS = [['th-field', 'Results'], ['th-sensitivity', 'Sensitivity'], ['th-cfd', 'CFD validation']];

// The section links, in the navbar: the one way to move around the page; a spinner on the CFD check's while it runs.
export function ThermalNav() {
  const cfd = useCfdBusy();
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.map(([id, label]) => (
        <a key={id} href={`#${id}`}>{label}{id === 'th-cfd' && cfd && <><Icon name="spinner" className="icon-spin" /><span className="visually-hidden">, running</span></>}</a>
      ))}
    </nav>
  );
}

const PAGE_HINT = 'Conduction in the base and fins, coupled to the coolant between them, with published correlations for heat transfer and pressure drop. Method and validation are in docs/thermal-solver.md.';
const FIELD_HINT = 'The 3D view: drag to orbit, ctrl-scroll to zoom, shift-drag to pan; slice at x, y or z to see inside (the part between the cut and the camera is taken away); click a fin or pin to follow it in the axial profile.';

// The results: the temperature field in 3D, and beside it on a wide screen a 2 × 2 of the key numbers, the axial
// temperature profile, the transient run (when the load runs one) and the operating point; a row of four under the
// field when narrower.
// busy: the steady result is being worked out again; running: the transient run is (each tile under a spinner)
function Results({ result, design, busy, running }) {
  const run = result.series.t.length > 0;
  return (
    <Section id="th-field" title="Results" hint={FIELD_HINT}>
      <Bento>
        <FieldView result={result} busy={busy} />
        <div className={cx('results-quad', !run && 'results-quad--3')}>
          <KeyNumbers result={result} design={design} busy={busy} />
          <AxialProfile result={result} busy={busy} />
          {run && <TimeTile result={result} design={design} busy={running} />}
          <OperatingPoint result={result} design={design} busy={busy} />
        </div>
      </Bento>
    </Section>
  );
}

// The line beside the title: what is being solved, and the solver's state while it works or when it can't. The solve's
// size and timings are in Settings, Solver.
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
  const r = solve.result, ok = solve.status !== 'error';
  return (
    <div className="page">
      <main className="page__body">
        <div className="thermal-head">
          <PageHeader title="Thermal" hint={PAGE_HINT} />
          <SolveLine solve={solve} design={design} />
        </div>
        {r && <>
          <Results result={r} design={design} busy={ok && !solve.steady} running={ok && solve.status === 'solving'} />
          <Sensitivity solve={solve} design={design} />
          <CfdSection result={r} design={design} />
        </>}
      </main>
      <ThermalDock result={r} />
    </div>
  );
}
