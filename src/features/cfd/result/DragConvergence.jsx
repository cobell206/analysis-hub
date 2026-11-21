// The drag chart, in a tile across the row, clips startup excursions at the plot frame and shows the reported averaging window.
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Tile } from '../../../components/layout/Bento.jsx';
import { Legend } from '../../../components/ui/display.jsx';
import { useElementWidth } from '../../../hooks/useElementWidth.js';
import { usePalette } from '../../../hooks/useTheme.js';
import { chipLeft, tickWidth, xAtPointer } from '../../../lib/chartLayout.js';
import { clamp, fmt, niceTicks, tickFmt } from '../../../lib/format.js';
import { interp } from '../../../lib/interp.js';
import { cdText, dragBounds, dragMeanLine, FIDELITIES, monitorPoints, settledLabels, settledRefs } from './format.js';

const COLORS = { draft: 'ink-2', standard: 'accent', fine: 't-fluid' };
const iterationText = (x) => fmt(x, 0);

function dragSeries(runs, palette) {
  return runs.flatMap(({ fidelity, dimmed, history, numbers }) => {
    const samples = monitorPoints(history, 'cd'), mean = dragMeanLine(numbers, samples);
    const pts = samples.length ? samples : mean ? [[mean.end, mean.cd]] : [];
    if (!pts.length) return [];
    const name = runs.length > 1 ? `Cd · ${FIDELITIES[fidelity]}` : 'Cd';
    const ink = palette[COLORS[fidelity]], color = dimmed ? `color-mix(in srgb, ${ink} 40%, transparent)` : ink;
    return [{ name, color, ink, pts, mean }];
  });
}

function dragLayout(series, refs, width, fontPx) {
  const x1 = Math.max(1, ...series.map(({ pts }) => pts.at(-1)[0]), ...refs.map(({ x }) => x));
  const [lo, hi] = dragBounds(series.flatMap(({ pts, mean }) => mean ? [pts, [[mean.end, mean.cd]]] : [pts]));
  const yt = niceTicks(lo, hi, 3);
  const digits = Math.max(0, -Math.floor(Math.log10(yt.step)));
  const yTicks = yt.ticks.map((y) => ({ y, text: fmt(y, digits) }));
  const L = Math.ceil(26 + Math.max(0, ...yTicks.map(({ text }) => tickWidth(text, fontPx)))), R = width - 12;
  const span = Math.max(1, R - L), xt = niceTicks(0, x1, span > 420 ? 6 : span > 200 ? 4 : 3);
  const X = (x) => L + span * x / x1;
  const labels = settledLabels(refs, { L, X }, fontPx);
  const rowHeight = fontPx + 3, top = 26 + rowHeight * Math.max(0, ...labels.map(({ row }) => row + 1));
  const bottom = top + 120, Y = (y) => bottom - 120 * (y - lo) / (hi - lo);
  return { L, R, X, Y, x0: 0, x1, xt, yTicks, labels, rowHeight, top, bottom };
}

function DragPlot({ series, refs, palette }) {
  const chartRef = useRef(null), width = useElementWidth(chartRef);
  const clipId = useId(), valuesRef = useRef(null), iterationRef = useRef(null);
  const [hover, setHover] = useState(null);
  const { caption } = palette.fs;
  const layout = useMemo(() => dragLayout(series, refs, width, caption), [series, refs, width, caption]);
  const { L, R, X, Y, x1, xt, yTicks, labels, rowHeight, top, bottom } = layout;
  const paths = useMemo(() => series.map(({ pts }) => pts.map(([i, y]) =>
    `${X(i).toFixed(2)},${Y(y).toFixed(2)}`).join(' ')), [series, X, Y]);
  const x = hover === null ? null : clamp(hover, 0, x1);
  const readings = x === null ? [] : series.map(({ name, pts, color }) => ({ name, color, cd: interp(pts, x) }));

  useLayoutEffect(() => {
    if (x === null) return;
    for (const chip of [valuesRef.current, iterationRef.current]) {
      if (chip) chip.style.left = `${chipLeft(X(x), chip.offsetWidth, width)}px`;
    }
  });

  return (
    <div className="chart" ref={chartRef}>
      {width > 0 && <svg className="chart__svg" viewBox={`0 0 ${width} ${bottom + 40}`} style={{ height: bottom + 40 }} tabIndex={0}
        role="img" aria-label="Drag coefficient by iteration" aria-keyshortcuts="ArrowLeft ArrowRight"
        onPointerMove={(event) => setHover(xAtPointer(layout, event.clientX - event.currentTarget.getBoundingClientRect().left))}
        onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setHover(0); }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setHover(clamp((x ?? 0) + x1 / 100 * (event.key === 'ArrowRight' ? 1 : -1), 0, x1));
        }}>
        <defs><clipPath id={clipId}><rect x={L} y={top} width={Math.max(0, R - L)} height={bottom - top} /></clipPath></defs>
        <text className="chart__axis-title" transform={`translate(9 ${(top + bottom) / 2}) rotate(-90)`}
          textAnchor="middle" dominantBaseline="middle">Cd</text>
        <text className="chart__axis-title" x={(L + R) / 2} y={bottom + 34} textAnchor="middle">Iteration</text>
        {yTicks.map(({ y, text }) => <g key={y}>
          <line x1={L} x2={R} y1={Y(y)} y2={Y(y)} stroke={palette.line} />
          <text className="chart__label" x={L - 6} y={Y(y)} textAnchor="end" dominantBaseline="middle">{text}</text>
        </g>)}
        {xt.ticks.map((tick) => {
          const at = X(tick), end = tick === xt.ticks.at(-1) && at > R - 30;
          return <text key={tick} className="chart__label" x={end ? Math.min(width - 2, at + 8) : at}
            y={bottom + 16} textAnchor={end ? 'end' : 'middle'}>{tickFmt(tick, xt.step)}</text>;
        })}
        <line x1={L} x2={R} y1={bottom} y2={bottom} stroke={palette.axis} />
        {refs.map(({ x: at, label }, i) => <g key={at}>
          <line x1={X(at)} x2={X(at)} y1={top} y2={bottom} stroke={palette['ink-2']} strokeWidth="1.25" strokeDasharray="6 3" />
          <text className="chart__label" x={labels[i].labelX} y={top - 4 - labels[i].row * rowHeight}
            textAnchor={labels[i].anchor}>{label}</text>
        </g>)}
        <g clipPath={`url(#${clipId})`}>
          {series.map(({ name, color, pts }, i) => pts.length === 1
            ? <circle key={name} cx={X(pts[0][0])} cy={Y(pts[0][1])} r="3" fill={color} />
            : <polyline key={name} points={paths[i]}
              fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
          {series.map(({ name, ink, mean }) => mean && <line key={name}
            x1={X(mean.start)} x2={X(mean.end)} y1={Y(mean.cd)} y2={Y(mean.cd)} stroke={ink} strokeWidth="1" strokeDasharray="4 3">
            <title>{name} mean {cdText(mean.cd)}</title>
          </line>)}
          {x !== null && <line x1={X(x)} x2={X(x)} y1={top} y2={bottom} stroke={palette['ink-2']} />}
          {readings.map(({ name, color, cd }) => cd !== null && <circle key={name}
            cx={X(x)} cy={Y(cd)} r="4" fill={color} stroke={palette.surface} strokeWidth="2" />)}
        </g>
      </svg>}
      {x !== null && <>
        <div className="chart__chip" ref={valuesRef}>
          {readings.map(({ name, color, cd }) => <span className="chart__val" key={name} title={name}>
            <i className="chart__key" style={{ color }} />{cdText(cd)}
          </span>)}
        </div>
        <div className="chart__chip chart__chip--x" ref={iterationRef} style={{ top: bottom + 3 }}>{iterationText(x)}</div>
      </>}
    </div>
  );
}

export function DragConvergence({ runs }) {
  const palette = usePalette();
  const series = dragSeries(runs, palette);
  if (!series.length) return null;
  const legend = runs.length > 1 ? series.map(({ name, color }) => ({ kind: 'line', label: name, color })) : [];
  if (series.some(({ mean }) => mean)) legend.push({ kind: 'dash', label: 'Mean', color: palette['ink-2'] });
  return (
    <Tile>
      {legend.length > 0 && <Legend small label="Drag coefficient" items={legend} />}
      <DragPlot series={series} refs={settledRefs(runs)} palette={palette} />
    </Tile>
  );
}
