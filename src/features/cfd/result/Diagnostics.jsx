// Where each run settled, in tiles under the results, and the run's checks in a tile beside the view.
import { useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Chart } from '../../../components/charts/Chart.jsx';
import { Bento, Section, Tile } from '../../../components/layout/Bento.jsx';
import { KeyValues, Legend, Ph, Status } from '../../../components/ui/display.jsx';
import { useElementWidth } from '../../../hooks/useElementWidth.js';
import { usePalette } from '../../../hooks/useTheme.js';
import { layoutChart } from '../../../lib/chartLayout.js';
import { fmt } from '../../../lib/format.js';
import { DEFAULT_SETUP, usePart } from '../../../state/part.js';
import { DragConvergence } from './DragConvergence.jsx';
import { checkFacts, convergenceRuns, FIDELITIES, monitorPoints, settledLabels, settledRefs } from './format.js';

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

function iterationRange(...plots) {
  if (!plots.some(({ series }) => series.length)) return undefined;
  return [0, Math.max(1, ...plots.flatMap((plot) => [
    ...plot.series.map((series) => series.pts.at(-1)[0]), ...plot.xRefs.map(({ x }) => x),
  ]))];
}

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

// Heat: the temperature rises on two thirds and the pressure drop on the third beside them, on one iteration axis.
function ConvergenceCharts({ runs, state }) {
  const palette = usePalette();
  const thermal = makePlot(temperature, runs, palette, ' K', 'K');
  const flow = makePlot(pressure, runs, palette, ' Pa', 'Δp (Pa)');
  const fixedX = iterationRange(thermal, flow);
  const legend = temperature.map(({ label, color }) => ({ kind: 'line', label, color: palette[color] }));
  return (
    <>
      <Tile span={8} state={state}>
        <div className="cfd-convergence__keys">
          <Legend small items={legend} label="Temperature rise" />
          {runs.length > 1 && <Legend small label="Runs" items={runs.map(({ fidelity, dimmed }) => ({
            kind: 'line', label: FIDELITIES[fidelity], color: traceColor(palette['ink-2'], dimmed),
          }))} />}
        </div>
        <HeatPlot plot={thermal} label="Part and outlet temperature rise by iteration" fixedX={fixedX} fontPx={palette.fs.caption} />
      </Tile>
      <Tile span={4} state={state} className="cfd-convergence__side">
        <HeatPlot plot={flow} label="Pressure drop by iteration" fixedX={fixedX} fontPx={palette.fs.caption} />
      </Tile>
    </>
  );
}

export function Convergence() {
  const [job, shown, physics] = usePart(useShallow((s) => [s.job, s.shown, s.setup.physics]));
  const matchingJob = (job?.setup?.physics ?? DEFAULT_SETUP.physics) === physics ? job : null;
  const runs = convergenceRuns(matchingJob, shown);
  const active = matchingJob?.status === 'queued' || matchingJob?.status === 'running';
  const state = runs.length ? undefined : active ? 'loading' : 'empty';
  return (
    <Section id="cfd-convergence" title="Convergence">
      <Bento>
        {physics === 'drag' ? <DragConvergence runs={runs} state={state} /> : <ConvergenceCharts runs={runs} state={state} />}
      </Bento>
    </Section>
  );
}

export function Checks({ result: { job, run, runs, physics, state, busy } }) {
  return (
    <Tile title="Checks" className="cfd-checks" state={state} aria-busy={busy || undefined}>
      <KeyValues items={checkFacts(job, run, runs, physics).map(({ label, value, state, statusLabel }) =>
        [label, <>
          <Status state={state} size="sm" label={statusLabel} />
          <span className={label === 'Mesh' ? 'cfd-check-value cfd-check-value--mesh' : 'cfd-check-value'} title={value}>
            {value ?? <Ph />}
          </span>
        </>])} />
    </Tile>
  );
}
