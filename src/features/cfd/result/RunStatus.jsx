// The run's progress for the line beside the page title, and the way back to a finished result over the set-up view.
import { TitleStatus } from '../../../components/layout/Bento.jsx';
import { Icon } from '../../../components/ui/Icon.jsx';
import { Status } from '../../../components/ui/display.jsx';
import { clamp, fmt } from '../../../lib/format.js';
import { canShowResult, show, usePart } from '../../../state/part.js';
import { bestView, etaText, FIDELITIES, runOrder } from './format.js';

const STAGES = { queued: 'Queued', meshing: 'Meshing', solving: 'Solving', fields: 'Writing fields' };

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

// Failed: why. Queued or running: the stage with its iteration count, which mesh of how many, and the time left.
export function RunStatus() {
  const job = usePart((s) => s.job);
  const plan = usePart((s) => s.plan);
  if (job?.status === 'failed') return <TitleStatus icon={<Status state="crit" size="sm" label="Run failed" />} text={job.error || 'Run failed'} />;
  if (job?.status !== 'queued' && job?.status !== 'running') return null;

  const progress = job.progress, stage = progress?.stage ?? 'queued';
  const order = runOrder(job.setup?.fidelity), fidelity = progress?.fidelity ?? order[0];
  const current = FIDELITIES[fidelity], index = order.indexOf(fidelity);
  const mesh = current && order.length > 1 ? `${current}${index >= 0 ? ` ${index + 1}/${order.length}` : ''}` : null;
  const minutes = (job.plan ?? plan)?.levels?.[fidelity]?.minutes;
  const seconds = stage === 'fields' ? null : progress?.etaSeconds ?? (Number.isFinite(minutes) ? minutes * 60 : null);
  const eta = etaText(seconds);
  const { iteration, of } = progress ?? {};
  const count = stage === 'solving' && Number.isFinite(of) && of > 0 && Number.isFinite(iteration)
    ? `${fmt(iteration, 0)} / ${fmt(of, 0)}` : null;
  const label = STAGES[stage];
  return (
    <TitleStatus icon={<ProgressRing iteration={iteration} of={of} text={count} />} text={[label, count, mesh, eta].filter(Boolean).join(' ')}>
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
