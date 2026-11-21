// The run's four answers in one tile beside the view.
import { Tile } from '../../../components/layout/Bento.jsx';
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { Stat } from '../../../components/ui/display.jsx';
import { show, usePart } from '../../../state/part.js';
import { cdText, FIDELITIES, finishedRuns, frontalArea, numberText, resultRun } from './format.js';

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

// The tile is headed by the mesh its numbers come from: a choice when the job has results on two.
export function KeyNumbers() {
  const job = usePart((s) => s.job);
  const shown = usePart((s) => s.shown);
  const runs = finishedRuns(job), run = resultRun(job, shown, runs);
  if (!run) return null;
  const metrics = job.setup?.physics === 'drag' ? DRAG_METRICS : METRICS;
  const choices = runs.filter((entry) => entry.view).map(({ fidelity }) => ({ value: fidelity, label: FIDELITIES[fidelity] }));
  const choice = choices.length > 1 && choices.some(({ value }) => value === run.fidelity);
  return (
    <Tile className="key-numbers cfd-numbers" title={choice ? undefined : FIDELITIES[run.fidelity]}
      actions={choice ? <Segmented label="Run shown" options={choices} value={run.fidelity} onChange={show} /> : undefined}>
      {metrics.map(({ key, name, unit: defaultUnit, decimals, measure }) => {
        const [value, unit] = measure ? measure(run.numbers[key]) : [numberText(run.numbers[key], decimals), defaultUnit];
        return <div key={key} className="key-numbers__item"><Stat label={name} value={unit ? `${value} ${unit}` : value} /></div>;
      })}
    </Tile>
  );
}
