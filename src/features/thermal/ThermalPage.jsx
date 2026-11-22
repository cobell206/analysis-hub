// The thermal page: a heat sink design tool. The results (the temperature field in 3D, or the CFD check on this
// design, and beside it the key numbers, the axial temperature profile, the transient run and the operating point) and
// which change helps most (a setting moved either way, one over a wider range, the other fin types). How far to trust the numbers is with the thermal resistance (KeyNumbers). Every input is in the
// Settings drawer (the navbar's gear); the solver (engine/thermal) runs in a worker on every change.
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { Bento, Section, SectionRow, TitleRow, TitleStatus } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES, FLUIDS } from '../../lib/thermal/design.js';
import { cx, fmt } from '../../lib/format.js';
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
function Results({ solve, design, transient, state, runState }) {
  const { result, run } = solve;
  const resultDesign = solve.resultDesign ?? design;
  // Playback still points to the previous run while the worker has sent only the new steady field.
  const fieldRun = transient && result?.pending ? run : null;
  const field = fieldRun?.result ?? result, fieldState = state === 'held' ? 'held' : fieldRun ? 'stale' : state;
  return (
    <Section id="th-field" title="Results" hint={FIELD_HINT}>
      <Bento className="results">
        <FieldView result={field} design={design} fieldDesign={fieldRun?.design ?? resultDesign} transient={transient} state={fieldState} />
        <KeyNumbers result={result} design={resultDesign} state={state} />
        <AxialProfile result={field} design={design} transient={transient} state={fieldState} />
        {transient && <TimeTile run={run} design={design} state={runState} />}
        <OperatingPoint result={result} design={resultDesign} state={state} />
      </Bento>
    </Section>
  );
}

function ThermalTitle({ solve, design, failed }) {
  const ft = FIN_TYPES.find((t) => t.value === design.fin.type);
  // Heat is with the key numbers; the solve's size and timings are in Settings.
  const what = `${ft.label}, ${FLUIDS[design.coolant.fluid].label.toLowerCase()} at ${fmt(design.coolant.Tin, 0)} °C`;
  let status = null;
  if (failed) status = <TitleStatus icon={<Status state="crit" size="sm" label="Can't solve" />} text={solve.error} />;
  else if (solve.status !== 'done' || solve.resultDesign !== design) status = <TitleStatus icon={<Icon name="spinner" className="icon-spin" />} text="Solving…" />;
  return <TitleRow title="Thermal" hint={PAGE_HINT} what={what} status={status} actions={<SaveBar kind="heatsink" />} />;
}

export function ThermalPage() {
  const solve = useThermal((s) => s.solve), design = useThermal((s) => s.design);
  const { result: r, run } = solve, ok = solve.status !== 'error' || solve.errorDesign !== design, transient = design.load.kind !== 'steady';
  // held: the design on hand cannot be solved, so the last values stay, dimmed, with nothing being worked out
  const state = r ? (!ok ? 'held' : !solve.steady || solve.resultDesign !== design ? 'stale' : undefined) : ok ? 'loading' : 'empty';
  const runState = run ? (!ok ? 'held' : state === 'stale' || run.design !== design || r?.pending ? 'stale' : undefined) : ok ? 'loading' : 'empty';
  return (
    <div className={cx('page', 'thermal-page', transient && 'page--dock')}>
      <main className="page__body">
        <ThermalTitle solve={solve} design={design} failed={!ok} />
        <Results solve={solve} design={design} transient={transient} state={state} runState={runState} />
        {r && <>
          <Sensitivity solve={solve} design={design} failed={!ok} />
          <SectionRow>
            <Section id="th-fin-types" title="Fin types" className="section-row__wide">
              <Bento>
                <FinTypes compare={solve.compare} busy={ok && (!solve.steady || solve.compareId !== solve.id)} design={design} result={r} />
              </Bento>
            </Section>
            <Section id="th-optimization" title="Optimization" className="section-row__narrow">
              <ThermalOptimize design={design} result={r} />
            </Section>
          </SectionRow>
        </>}
      </main>
      {transient && <ThermalDock run={run} state={runState} />}
    </div>
  );
}
