// The heat sink page shows the worker's solution, compares fin types and tests design changes.
// All design inputs live in Setup. The thermal resistance's info button explains the model's accuracy.
import { useEffect } from 'react';
import { SaveBar, SaveName } from '../../components/calc/SaveBar.jsx';
import { Bento, Section, SectionRow, TitleRow, TitleStatus } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useThermal } from '../../state/thermal.js';
import { cx } from '../../lib/format.js';
import { DEMO } from '../../lib/demo.js';
import { FieldView } from './FieldView.jsx';
import { OperatingPoint } from './OperatingPoint.jsx';
import { AxialProfile } from './ProfileCharts.jsx';
import { KeyNumbers } from './KeyNumbers.jsx';
import { FinPicker, FinTypes } from './FinTypes.jsx';
import { Sensitivity } from './Sensitivity.jsx';
import { ThermalOptimize } from './ThermalOptimize.jsx';
import { ThermalDock, TimeTile } from './Transient.jsx';

// The page's sections, by id: where an agent's pointer can send the reader (features/agent/PointerCard).
export const SECTIONS = [['th-field', 'Heat sink'], ['th-sensitivity', 'Sensitivity'], ['th-fin-types', 'Fin types'], !DEMO && ['th-optimization', 'Optimization']].filter(Boolean);

const PAGE_HINT = 'Conduction in the base and fins, coupled to the coolant between them, with published correlations for heat transfer and pressure drop. Method and validation are in docs/thermal-solver.md.';
const FIELD_HINT = 'The 3D view: drag to orbit, ctrl-scroll to zoom, shift-drag to pan; the flow lines illustrate the coolant\'s way through, coloured from the inlet\'s temperature to its hottest; slice at x, y or z to see inside (the part between the cut and the camera is taken away); click a fin or pin to follow it in the axial profile.';

// The sink beside the key numbers and fin choices. Below them, the operating point and axial profile share
// a row, followed by the transient run when the load varies.
function Results({ solve, design, transient, state, runState }) {
  const { result, run } = solve;
  const resultDesign = solve.resultDesign ?? design;
  // Playback still points to the previous run while the worker has sent only the new steady field.
  const fieldRun = transient && result?.pending ? run : null;
  const field = fieldRun?.result ?? result, fieldState = state === 'held' ? 'held' : fieldRun ? 'stale' : state;
  return (
    <Section id="th-field" title="Heat sink" pageTitle hint={<>
      {PAGE_HINT} {FIELD_HINT}
      {DEMO && <> <a href="https://github.com/cobell206/heat-sink-designer#quick-start">Run the app yourself</a> to optimize heat sinks and check them with CFD.</>}
    </>}>
      <Bento className="results">
        <FieldView result={field} design={design} fieldDesign={fieldRun?.design ?? resultDesign} transient={transient} state={fieldState} />
        <KeyNumbers result={result} design={resultDesign} state={state} />
        <FinPicker solve={solve} design={design} state={state} />
        <OperatingPoint result={result} design={resultDesign} state={state} />
        <AxialProfile result={field} design={design} transient={transient} state={fieldState} />
        {transient && <TimeTile run={run} design={design} state={runState} />}
      </Bento>
    </Section>
  );
}

// A solve takes a moment on every change, so its mark sits beside the name and moves nothing; a design that cannot be
// solved says why under it.
function ThermalTitle({ solve, design, failed }) {
  const solving = !failed && (solve.status !== 'done' || solve.resultDesign !== design);
  const status = failed && <TitleStatus icon={<Status state="crit" size="sm" label="Can't solve" />} text={solve.error} />;
  const busy = <span className="title-row__busy" role="status">{solving && <><Icon name="spinner" className="icon-spin" /><span className="visually-hidden">Solving</span></>}</span>;
  if (DEMO) return <TitleRow busy={solving && busy} status={status} />;
  return <TitleRow name={<SaveName kind="heatsink" />} busy={busy} status={status} actions={<SaveBar kind="heatsink" />} />;
}

export function ThermalPage() {
  const solve = useThermal((s) => s.solve), design = useThermal((s) => s.design);
  const { result: r, run } = solve, ok = solve.status !== 'error' || solve.errorDesign !== design, transient = design.load.kind !== 'steady';
  // held: the design on hand cannot be solved, so the last values stay, dimmed, with nothing being worked out
  const state = r ? (!ok ? 'held' : !solve.steady || solve.resultDesign !== design ? 'stale' : undefined) : ok ? 'loading' : 'empty';
  const runState = run ? (!ok ? 'held' : state === 'stale' || run.design !== design || r?.pending ? 'stale' : undefined) : ok ? 'loading' : 'empty';
  // Opened on a section (#th-*): the browser tries the fragment before the page is mounted, and what is above the
  // section grows as its results arrive. Keep the section named by the fragment (now, not as it was at the start) at the
  // top until the user acts. The window scrolls, so the body's size is what changes as results arrive.
  useEffect(() => {
    const target = () => { const id = window.location.hash.slice(1); return id.startsWith('th-') ? document.getElementById(id) : null; };
    if (!target()) return undefined;
    const go = () => target()?.scrollIntoView({ behavior: 'instant' }), grown = new ResizeObserver(go), acts = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const stop = () => { grown.disconnect(); acts.forEach((e) => window.removeEventListener(e, stop)); };
    acts.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    go(); grown.observe(document.body);
    return stop;
  }, []);
  const fins = (
    <Section id="th-fin-types" title="Fin types" className={DEMO ? undefined : 'section-row__wide'}>
      <Bento><FinTypes solve={solve} design={design} state={state} /></Bento>
    </Section>
  );
  return (
    <div className={cx('page', 'thermal-page', transient && 'page--dock')}>
      <main className="page__body">
        <ThermalTitle solve={solve} design={design} failed={!ok} />
        <Results solve={solve} design={design} transient={transient} state={state} runState={runState} />
        <Sensitivity solve={solve} design={design} state={state} />
        {DEMO ? fins : <SectionRow>
          {fins}
          <Section id="th-optimization" title="Optimization" className="section-row__narrow">
            <ThermalOptimize design={design} result={r} state={state} />
          </Section>
        </SectionRow>}
      </main>
      {transient && <ThermalDock run={run} state={runState} />}
    </div>
  );
}
