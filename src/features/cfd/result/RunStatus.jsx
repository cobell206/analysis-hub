// Solve progress and the way back to a finished result sit in the viewport corner.
import { Icon } from '../../../components/ui/Icon.jsx';
import { StatusNote } from '../../../components/ui/display.jsx';
import { clamp, fmt } from '../../../lib/format.js';
import { show, usePart } from '../../../state/part.js';
import { bestView, dragBounds, etaText, FIDELITIES, monitorPoints, runOrder } from './format.js';

const STAGES = { queued: 'Queued', meshing: 'Meshing', solving: 'Solving', fields: 'Writing fields' };

function ProgressRing({ iteration, of, text }) {
  if (!text) return <Icon name="spinner" className="icon-spin" />;
  const value = clamp(iteration, 0, of);
  return (
    <svg className="cfd-run-status__ring" viewBox="0 0 16 16" role="progressbar" aria-label="Solver iterations"
      aria-valuenow={value} aria-valuemax={of} aria-valuetext={text}>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="5.8" pathLength="1" strokeDasharray={`${value / of} 1`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

function Sparkline({ history, drag }) {
  const points = monitorPoints(history, drag ? 'cd' : 'Tmax');
  if (!points.length) return null;
  const x0 = points[0][0], spanX = (points.at(-1)[0] - x0) || 1;
  const ys = points.map((p) => p[1]);
  const [lo, hi] = drag ? dragBounds([points]) : [Math.min(...ys), Math.max(...ys)];
  const path = points.map(([i, y], k) => {
    const x = 1 + 118 * (i - x0) / spanX, py = hi === lo ? 14 : 26 - 24 * (y - lo) / (hi - lo);
    return `${k ? 'L' : 'M'}${x.toFixed(1)} ${py.toFixed(1)}`;
  }).join('');
  return (
    <svg className={drag ? 'cfd-run-status__spark cfd-run-status__spark--drag' : 'cfd-run-status__spark'}
      width="120" height="28" viewBox="0 0 120 28"
      role="img" aria-label={drag ? 'Drag coefficient by iteration' : 'Hottest temperature rise by iteration'}>
      {points.length === 1 ? <circle cx="1" cy="14" r="1" /> : <path d={path} />}
    </svg>
  );
}

function RunCard({ job, plan }) {
  if (job?.status === 'failed') return (
    <div className="cfd-run-status glass glass--strong" role="alert">
      <StatusNote state="crit" label="Run failed"><span title={job.error}>{job.error || 'Run failed'}</span></StatusNote>
    </div>
  );
  if (job?.status !== 'queued' && job?.status !== 'running') return null;

  const progress = job.progress, stage = progress?.stage ?? 'queued';
  const order = runOrder(job.setup?.fidelity), fidelity = progress?.fidelity ?? order[0];
  const current = FIDELITIES[fidelity], index = order.indexOf(fidelity);
  const minutes = (job.plan ?? plan)?.levels?.[fidelity]?.minutes;
  const seconds = stage === 'fields' ? null : progress?.etaSeconds ?? (Number.isFinite(minutes) ? minutes * 60 : null);
  const eta = etaText(seconds);
  const { iteration, of } = progress ?? {};
  const count = stage === 'solving' && Number.isFinite(of) && of > 0 && Number.isFinite(iteration)
    ? `${fmt(iteration, 0)} / ${fmt(of, 0)}` : null;
  return (
    <div className="cfd-run-status glass glass--strong">
      <div className="cfd-run-status__line">
        <ProgressRing iteration={iteration} of={of} text={count} />
        <div className="cfd-run-status__labels">
          <div className="cfd-run-status__heading">
            <div className="cfd-run-status__stage" role="status">{STAGES[stage]}</div>
            {count && <span className="cfd-run-status__count" aria-hidden="true">{count}</span>}
          </div>
          {(current || eta) && <div className="cfd-run-status__detail">
            {current && <span>{current}{index >= 0 && ` ${index + 1}/${order.length}`}</span>}
            {eta && <span>{eta}</span>}
          </div>}
        </div>
      </div>
      <Sparkline history={progress?.history} drag={job.setup?.physics === 'drag'} />
    </div>
  );
}

export function RunStatus() {
  const job = usePart((s) => s.job);
  const plan = usePart((s) => s.plan);
  const inSetup = usePart((s) => s.shown === null);
  const loading = usePart((s) => s.viewLoading);
  const physics = usePart((s) => s.setup.physics ?? 'heat');
  const fidelity = inSetup && physics === (job?.setup?.physics ?? 'heat') ? bestView(job) : undefined;
  return (
    <>
      <RunCard job={job} plan={plan} />
      {fidelity && <button className="btn btn--sm cfd-result-open" type="button" disabled={loading} onClick={() => show(fidelity)}>Result</button>}
    </>
  );
}
