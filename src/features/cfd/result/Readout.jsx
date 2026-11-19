// The four answers, check summary and pointer probe read directly over the result.
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { Status } from '../../../components/ui/display.jsx';
import { FIELDS } from '../../../lib/view3d/colormap.js';
import { show, usePart } from '../../../state/part.js';
import { checkFacts, checkSummary, FIELD_DECIMALS, FIDELITIES, finishedRuns, numberText } from './format.js';

const METRICS = [
  { key: 'Tmax', symbol: <>ΔT<sub>max</sub></>, name: 'Hottest rise', unit: 'K', decimals: 1 },
  { key: 'R', symbol: 'R', name: 'Thermal resistance', unit: 'K/W', decimals: 2 },
  { key: 'dp', symbol: 'Δp', name: 'Pressure drop', unit: 'Pa', decimals: 2 },
  { key: 'Tout', symbol: <>ΔT<sub>out</sub></>, name: 'Outlet air rise', unit: 'K', decimals: 1 },
];
const PROBE_LABELS = { T: 'T', air: 'T', speed: 'Speed', p: 'p' };

function Probe() {
  const probe = usePart((s) => s.probe);
  const field = FIELDS[probe?.field];
  return (
    <p className="cfd-readout__probe">
      {field && Number.isFinite(probe.value) && <>{PROBE_LABELS[probe.field]} {numberText(probe.value, FIELD_DECIMALS[probe.field])} {field.unit}</>}
    </p>
  );
}

export function Readout() {
  const job = usePart((s) => s.job);
  const shown = usePart((s) => s.shown);
  if (!shown || shown.job !== job?.id) return null;
  const runs = finishedRuns(job);
  const run = runs.find((entry) => entry.fidelity === shown.fidelity);
  if (!run) return null;
  const approximate = runs.length === 1 && run.fidelity === 'draft';
  const choices = runs.filter((entry) => entry.view).map(({ fidelity }) => ({ value: fidelity, label: FIDELITIES[fidelity] }));
  const summary = checkSummary(checkFacts(job, run, runs));
  return (
    <div className="cfd-readout">
      {choices.length > 1 && <div className="cfd-readout__choice glass">
        <Segmented className="cfd-result-seg" label="Run shown" options={choices} value={run.fidelity} onChange={show} />
      </div>}
      <dl className="cfd-readout__numbers">
        {METRICS.map(({ key, symbol, name, unit, decimals }) => (
          <div key={key} className="cfd-readout__number">
            <dt aria-label={name} title={name}>{symbol}</dt>
            <dd>
              <span className="cfd-readout__value">
                {approximate && Number.isFinite(run.numbers[key]) && <span className="cfd-readout__approx">≈</span>}
                {numberText(run.numbers[key], decimals)}
              </span>
              <span className="cfd-readout__unit">{unit}</span>
            </dd>
          </div>
        ))}
      </dl>
      {summary && <a className="cfd-readout__checks" href="#cfd-checks">
        <Status state={summary.state} size="sm" />{summary.label}
      </a>}
      <Probe />
    </div>
  );
}
