// The run's four answers in one tile beside the view, and the value under the pointer over the view.
import { Tile } from '../../../components/layout/Bento.jsx';
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { Stat } from '../../../components/ui/display.jsx';
import { FIELDS } from '../../../lib/view3d/colormap.js';
import { canShowResult, sameSetup, show, usePart } from '../../../state/part.js';
import { cdText, FIELD_DECIMALS, FIDELITIES, finishedRuns, frontalArea, numberText, resultRun, runLine } from './format.js';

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
const PROBE_LABELS = { T: 'T', air: 'T', speed: 'Speed', p: 'p', cp: 'Cp' };

export function Probe() {
  const probe = usePart((s) => s.probe);
  const field = FIELDS[probe?.field];
  if (!field || !Number.isFinite(probe.value)) return null;
  return (
    <p className="cfd-probe glass glass--strong">
      {PROBE_LABELS[probe.field]} {numberText(probe.value, FIELD_DECIMALS[probe.field])} {field.unit}
    </p>
  );
}

// The tile is headed by the mesh its numbers come from: a choice when the job has results on two that the view can
// show. Once the set-up on the page is no longer the one that was run, it is headed by what was run.
export function KeyNumbers() {
  const job = usePart((s) => s.job);
  const shown = usePart((s) => s.shown);
  const stale = usePart((s) => !!s.job && !sameSetup(s.job.setup, s.setup));
  const showable = usePart((s) => !!canShowResult(s));
  const runs = finishedRuns(job), run = resultRun(job, shown, runs);
  if (!run) return null;
  const metrics = job.setup?.physics === 'drag' ? DRAG_METRICS : METRICS;
  const choices = runs.filter((entry) => entry.view).map(({ fidelity }) => ({ value: fidelity, label: FIDELITIES[fidelity] }));
  const choice = showable && choices.length > 1 && choices.some(({ value }) => value === run.fidelity);
  const mesh = FIDELITIES[run.fidelity];
  return (
    <Tile className="key-numbers cfd-numbers" title={stale ? runLine(job.part, job.setup) : choice ? undefined : mesh}
      unit={stale && !choice ? mesh : undefined}
      actions={choice ? <Segmented label="Run shown" options={choices} value={run.fidelity} onChange={show} /> : undefined}>
      {metrics.map(({ key, name, unit: defaultUnit, decimals, measure }) => {
        const [value, unit] = measure ? measure(run.numbers[key]) : [numberText(run.numbers[key], decimals), defaultUnit];
        return <div key={key} className="key-numbers__item"><Stat label={name} value={unit ? `${value} ${unit}` : value} /></div>;
      })}
    </Tile>
  );
}
