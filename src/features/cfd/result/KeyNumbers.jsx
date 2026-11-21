// The run's four answers in one tile beside the view.
import { Tile } from '../../../components/layout/Bento.jsx';
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { Stat } from '../../../components/ui/display.jsx';
import { show } from '../../../state/part.js';
import { cdText, FIDELITIES, frontalArea, numberText, runLine } from './format.js';

const METRICS = [
  { key: 'Tmax', name: 'Hottest rise', unit: 'K', decimals: 1 },
  { key: 'R', name: 'Thermal resistance', unit: 'K/W', decimals: 2 },
  { key: 'dp', name: 'Pressure drop', unit: 'Pa', decimals: 2 },
  { key: 'Tout', name: 'Outlet air rise', unit: 'K', decimals: 1 },
];
const DRAG_METRICS = [
  { key: 'cd', name: 'Drag coefficient', measure: (value) => [cdText(value), ''] },
  { key: 'drag', name: 'Drag force', unit: 'N', decimals: 1 },
  { key: 'area', name: 'Frontal area', measure: frontalArea },
  METRICS[2],
];

// The tile is headed by the mesh its numbers come from: a choice when the job has results on two that the view can
// show. Once the set-up on the page is no longer the one that was run, it is headed by what was run.
export function KeyNumbers({ result: { job, run, runs, physics, state, setupChanged, busy, showable } }) {
  const metrics = physics === 'drag' ? DRAG_METRICS : METRICS;
  const choices = runs.filter((entry) => entry.view).map(({ fidelity }) => ({ value: fidelity, label: FIDELITIES[fidelity] }));
  const choice = run && showable && choices.length > 1 && choices.some(({ value }) => value === run.fidelity);
  const mesh = FIDELITIES[run?.fidelity];
  const describeRun = setupChanged || state === 'stale';
  const title = describeRun ? runLine(job.part, job.setup) : mesh ?? 'Key numbers';
  return (
    <Tile className="key-numbers cfd-numbers" state={state} aria-busy={busy || undefined}
      title={(!choice || describeRun) && <h3><span title={title}>{title}</span></h3>}
      unit={describeRun && !choice ? mesh : undefined}
      actions={choice ? <Segmented label="Run shown" options={choices} value={run.fidelity} onChange={show} /> : undefined}>
      {metrics.map(({ key, name, unit: defaultUnit, decimals, measure }) => {
        const number = run?.numbers[key];
        const [value, unit] = measure ? measure(number) : [numberText(number, decimals), defaultUnit];
        const text = unit ? `${value} ${unit}` : value;
        return <div key={key} className="key-numbers__item">
          <Stat label={name} value={Number.isFinite(number) ? <span title={text}>{text}</span> : null} />
        </div>;
      })}
    </Tile>
  );
}
