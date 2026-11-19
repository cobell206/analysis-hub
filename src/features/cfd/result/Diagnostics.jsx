// The monitored answers and mesh checks below the viewport show where each run settled.
import { Chart } from '../../../components/charts/Chart.jsx';
import { Section } from '../../../components/layout/Bento.jsx';
import { Legend, Status } from '../../../components/ui/display.jsx';
import { usePalette } from '../../../hooks/useTheme.js';
import { fmt } from '../../../lib/format.js';
import { usePart } from '../../../state/part.js';
import { checkFacts, convergenceRuns, FIDELITIES, finishedRuns, monitorPoints } from './format.js';

const temperature = [
  { field: 'Tmax', label: 'Hottest', color: 't-peak' },
  { field: 'Tmean', label: 'Part mean', color: 't-base' },
  { field: 'Tout', label: 'Outlet', color: 't-fluid' },
];
const pressure = [{ field: 'dp', label: 'Pressure drop', color: 'accent' }];
const iterationText = (iteration) => fmt(iteration, 0);
const traceColor = (color, dimmed) => dimmed ? `color-mix(in srgb, ${color} 40%, transparent)` : color;

function trace(run, field) {
  const points = monitorPoints(run.history, field);
  if (points.length) return points;
  const iteration = run.numbers?.iterations, value = run.numbers?.[field];
  return Number.isFinite(iteration) && Number.isFinite(value) ? [[iteration, value]] : [];
}

function makePlot(fields, runs, palette, sfx, yUnit) {
  const series = [], marks = [];
  for (const run of runs) {
    for (const { field, label, color: token } of fields) {
      const pts = trace(run, field), color = traceColor(palette[token], run.dimmed);
      if (!pts.length) continue;
      const name = runs.length > 1 ? `${label} · ${FIDELITIES[run.fidelity]}` : label;
      series.push({ name, color, pts });
      if (pts.length === 1) marks.push({ x: pts[0][0], y: pts[0][1], color });
    }
  }
  const xRefs = [...new Set(runs.map((run) => run.numbers?.settled).filter(Number.isFinite))].map((x) => {
    const run = runs.find((entry) => entry.numbers?.settled === x);
    const shared = runs.filter((entry) => entry.numbers?.settled === x).length > 1;
    const label = runs.length === 1 || shared ? 'Settled' : `${FIDELITIES[run.fidelity]} settled`;
    return { x, label: `${label} ${iterationText(x)}` };
  });
  return { series, marks, xRefs, sfx, yUnit, minSpan: 0.01 };
}

function ConvergenceCharts({ runs }) {
  const palette = usePalette();
  const thermal = makePlot(temperature, runs, palette, ' K', 'K');
  const flow = makePlot(pressure, runs, palette, ' Pa', 'Δp (Pa)');
  const end = Math.max(1, ...[thermal, flow].flatMap((plot) => [
    ...plot.series.map((series) => series.pts.at(-1)[0]), ...plot.xRefs.map(({ x }) => x),
  ]));
  const fixedX = [0, end];
  const legend = temperature.map(({ label, color }) => ({ kind: 'line', label, color: palette[color] }));
  return (
    <>
      <div className="cfd-convergence__keys">
        <Legend small items={legend} label="Temperature rise" />
        {runs.length > 1 && <Legend small label="Runs" items={runs.map(({ fidelity, dimmed }) => ({
          kind: 'line', label: FIDELITIES[fidelity], color: traceColor(palette['ink-2'], dimmed),
        }))} />}
      </div>
      <div className="cfd-convergence__charts">
        <Chart plot={thermal} label="Part and outlet temperature rise by iteration" xLabel="Iteration" fixedX={fixedX} xFmt={iterationText} height={120} />
        <Chart plot={flow} label="Pressure drop by iteration" xLabel="Iteration" fixedX={fixedX} xFmt={iterationText} height={120} />
      </div>
    </>
  );
}

export function Convergence() {
  const job = usePart((s) => s.job);
  const shown = usePart((s) => s.shown);
  const runs = convergenceRuns(job, shown);
  if (!runs.length) return null;
  return (
    <Section title="Convergence">
      <ConvergenceCharts runs={runs} />
    </Section>
  );
}

export function Checks() {
  const job = usePart((s) => s.job);
  const shown = usePart((s) => s.shown);
  const runs = finishedRuns(job);
  const run = (shown?.job === job?.id && runs.find((entry) => entry.fidelity === shown?.fidelity)) || runs.at(-1);
  if (!run) return null;
  return (
    <Section title="Checks">
      <dl className="cfd-checks">
        {checkFacts(job, run, runs).map(({ label, value, state, statusLabel }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd><Status state={state} size="sm" label={statusLabel} />{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
