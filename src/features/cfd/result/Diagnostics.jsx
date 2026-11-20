// The monitored answers and mesh checks below the viewport show where each run settled.
import { useRef } from 'react';
import { Chart } from '../../../components/charts/Chart.jsx';
import { Section } from '../../../components/layout/Bento.jsx';
import { Legend, Status } from '../../../components/ui/display.jsx';
import { useElementWidth } from '../../../hooks/useElementWidth.js';
import { usePalette } from '../../../hooks/useTheme.js';
import { layoutChart } from '../../../lib/chartLayout.js';
import { fmt } from '../../../lib/format.js';
import { usePart } from '../../../state/part.js';
import { DragConvergence } from './DragConvergence.jsx';
import { checkFacts, convergenceRuns, FIDELITIES, finishedRuns, monitorPoints, settledLabels, settledRefs } from './format.js';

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
  return { series, marks, xRefs: settledRefs(runs), sfx, yUnit, minSpan: 0.01 };
}

const iterationRange = (...plots) => [0, Math.max(1, ...plots.flatMap((plot) => [
  ...plot.series.map((series) => series.pts.at(-1)[0]), ...plot.xRefs.map(({ x }) => x),
]))];

function HeatPlot({ plot, fixedX, label, fontPx }) {
  const ref = useRef(null);
  const width = useElementWidth(ref), height = 120;
  if (width && plot.xRefs.length > 1) {
    const layout = layoutChart({ plot, fixedX, height, yTitle: true, fontPx }, width);
    const positions = settledLabels(plot.xRefs, layout, fontPx);
    plot = { ...plot, xRefs: plot.xRefs.map((entry, i) => ({
      ...entry, label: positions[i].row ? <tspan dy={-positions[i].row * (fontPx + 3)}>{entry.label}</tspan> : entry.label,
    })) };
  }
  return (
    <div ref={ref}>
      <Chart plot={plot} label={label} xLabel="Iteration" fixedX={fixedX} xFmt={iterationText} height={height} />
    </div>
  );
}

function ConvergenceCharts({ runs }) {
  const palette = usePalette();
  const thermal = makePlot(temperature, runs, palette, ' K', 'K');
  const flow = makePlot(pressure, runs, palette, ' Pa', 'Δp (Pa)');
  const fixedX = iterationRange(thermal, flow);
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
        <HeatPlot plot={thermal} label="Part and outlet temperature rise by iteration" fixedX={fixedX} fontPx={palette.fs.caption} />
        <HeatPlot plot={flow} label="Pressure drop by iteration" fixedX={fixedX} fontPx={palette.fs.caption} />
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
      {job.setup?.physics === 'drag' ? <DragConvergence runs={runs} /> : <ConvergenceCharts runs={runs} />}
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
      <dl className={job.setup?.physics === 'drag' ? 'cfd-checks cfd-checks--drag' : 'cfd-checks'}>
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
