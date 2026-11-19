// The thermal page: a heat sink design tool. The results (the temperature field in 3D, or the CFD check on this
// design, and beside it the key numbers, the axial temperature profile, the transient run and the operating point) and
// which change helps most (a setting moved either way, one over a wider range, the other fin types). How far to trust the numbers is with the thermal resistance (KeyNumbers). Every input is in the
// Settings drawer (the navbar's gear); the solver (engine/thermal) runs in a worker on every change.
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { Bento, PageHeader, Section, SectionRow } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES, FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { FieldView } from './FieldView.jsx';
import { OperatingPoint } from './OperatingPoint.jsx';
import { AxialProfile } from './ProfileCharts.jsx';
import { KeyNumbers } from './KeyNumbers.jsx';
import { FinTypes } from './FinTypes.jsx';
import { Sensitivity } from './Sensitivity.jsx';
import { ThermalOptimize } from './ThermalOptimize.jsx';
import { ThermalDock, TimeTile } from './Transient.jsx';

export const SECTIONS = [['th-field', 'Results'], ['th-sensitivity', 'Sensitivity'], ['th-fin-types', 'Fin types'], ['th-optimization', 'Optimization']];

// The section links, in the navbar: the one way to move around the page.
export function ThermalNav() {
  return (
    <nav className="navbar__links" aria-label="Sections">
      {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
    </nav>
  );
}

const PAGE_HINT = 'Conduction in the base and fins, coupled to the coolant between them, with published correlations for heat transfer and pressure drop. Method and validation are in docs/thermal-solver.md.';
const FIELD_HINT = 'The 3D view: drag to orbit, ctrl-scroll to zoom, shift-drag to pan; slice at x, y or z to see inside (the part between the cut and the camera is taken away); click a fin or pin to follow it in the axial profile.';

// The results: the temperature field in 3D on two thirds, the key numbers over the operating point on the third
// beside it, then the axial temperature profile on two thirds and the transient run (when the load runs one) on the
// third; a tablet: the field, then the rest two to a row (styles/pages/thermal.css .results).
// busy: the steady result is being worked out again; running: the transient run is (each tile under a spinner)
function Results({ result, design, busy, running }) {
  const run = result.series.t.length > 0;
  return (
    <Section id="th-field" title="Results" hint={FIELD_HINT}>
      <Bento className="results">
        <FieldView result={result} design={design} busy={busy} />
        <KeyNumbers result={result} design={design} busy={busy} />
        <AxialProfile result={result} busy={busy} />
        {run && <TimeTile result={result} design={design} busy={running} />}
        <OperatingPoint result={result} design={design} busy={busy} />
      </Bento>
    </Section>
  );
}

// The line beside the title: what is being solved (its heat is with the key numbers), and the solver's state while it works or when it can't. The solve's
// size and timings are in Settings, Solver.
function SolveLine({ solve, design }) {
  const ft = FIN_TYPES.find((t) => t.value === design.fin.type);
  const what = `${ft.label}, ${FLUIDS[design.coolant.fluid].label.toLowerCase()} at ${fmt(design.coolant.Tin, 0)} °C`;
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
          <SaveBar kind="heatsink" />
        </div>
        {r && <>
          <Results result={r} design={design} busy={ok && !solve.steady} running={ok && solve.status === 'solving'} />
          <Sensitivity solve={solve} design={design} />
          <SectionRow>
            <Section id="th-fin-types" title="Fin types" className="section-row__wide">
              <Bento>
                <FinTypes compare={solve.compare} busy={(ok && !solve.steady) || solve.compareId !== solve.id} design={design} result={r} />
              </Bento>
            </Section>
            <Section id="th-optimization" title="Optimization" className="section-row__narrow">
              <ThermalOptimize design={design} result={r} />
            </Section>
          </SectionRow>
        </>}
      </main>
      <ThermalDock result={r} />
    </div>
  );
}
