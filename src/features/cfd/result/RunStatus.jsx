// The run's progress for the line beside the page title, and the way back to a finished result over the set-up view.
import { TitleStatus } from '../../../components/layout/Bento.jsx';
import { Icon } from '../../../components/ui/Icon.jsx';
import { Status } from '../../../components/ui/display.jsx';
import { clamp } from '../../../lib/format.js';
import { canShowResult, show, usePart } from '../../../state/part.js';
import { bestView, runStatusDetails } from './format.js';

function ProgressRing({ iteration, of, text }) {
  if (!text) return <Icon name="spinner" className="icon-spin" />;
  const value = clamp(iteration, 0, of);
  return (
    <svg className="cfd-run-ring" viewBox="0 0 16 16" role="progressbar" aria-label="Solver iterations"
      aria-valuenow={value} aria-valuemax={of} aria-valuetext={text}>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="5.8" pathLength="1" strokeDasharray={`${value / of} 1`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

export function RunStatus() {
  const job = usePart((s) => s.job);
  const plan = usePart((s) => s.plan);
  const status = runStatusDetails(job, plan);
  if (!status) return null;
  const { text, label, count, mesh, eta } = status;
  if (job.status === 'failed') return <TitleStatus icon={<Status state="crit" size="sm" label="Run failed" />} text={text} />;

  const { iteration, of } = job.progress ?? {};
  return (
    <TitleStatus icon={<ProgressRing iteration={iteration} of={of} text={count} />} text={text}>
      <span className="cfd-run-stage">{label}{count && <span aria-hidden="true"> {count}</span>}</span>
      {mesh && ` ${mesh}`}
      {eta && ` ${eta}`}
    </TitleStatus>
  );
}

export function ResultOpen() {
  const job = usePart((s) => s.job);
  const inSetup = usePart((s) => s.shown === null);
  const loading = usePart((s) => s.viewLoading);
  const available = usePart((s) => !!canShowResult(s));
  const fidelity = inSetup && available ? bestView(job) : undefined;
  if (!fidelity) return null;
  return <button className="btn btn--sm cfd-result-open" type="button" disabled={loading} onClick={() => show(fidelity)}>Result</button>;
}
