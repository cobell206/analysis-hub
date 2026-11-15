// The open-sink CFD check's pictures (server/cfd/ductFields.js): the air around and through the sink, from the side
// and from above, colored by its speed with streamlines; and the share of the duct's air between the fins along the
// sink, the CFD's against the solver's one split.
import { useMemo, useRef, useState } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { Figure } from '../../components/ui/Figure.jsx';
import { useCanvas } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { drawDuctView } from '../../lib/draw/duct2d.js';
import { fmt } from '../../lib/format.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';

function View({ v, view, label, onRead, at }) {
  const C = usePalette(), picker = useRef(null);
  const ref = useCanvas((cv) => { picker.current = drawDuctView(cv, { v, view, C, uMax: v.uMax, at: at?.view === view ? at : null }); }, [v, view, C, at]);
  const onMove = (e) => { const r = e.currentTarget.getBoundingClientRect(), p = picker.current?.(e.clientX - r.left, e.clientY - r.top); onRead(p ? { ...p, view } : null); };
  return <canvas ref={ref} className="figure__canvas" role="img" aria-label={label} onPointerMove={onMove} onPointerLeave={() => onRead(null)} />;
}

export function DuctVisuals({ v, cfd, solver }) {
  const C = usePalette();
  const [at, setAt] = useState(null);
  const g = v.geo;
  const share = useMemo(() => ({
    dec: 1, sfx: '%', yUnit: '% of the duct\'s air', minSpan: 10, zero: true,
    series: [
      { name: 'Solver', color: C['t-fluid'], pts: [[0, solver.share * 100], [g.L, solver.share * 100]] },
      { name: 'CFD', color: C['t-fluid'], dash: true, pts: cfd.along.map(([x, f]) => [x, f * 100]) },
    ],
  }), [cfd, solver, g.L, C]);
  const where = (p) => (p.view === 'side' ? `${fmt(p.h, 0)} mm above the floor` : `${fmt(Math.abs(p.h), 0)} mm from the centreline`);
  return (
    <div className="cfd-visuals cfd-visuals--duct">
      <div className="cfd-visuals__col">
        <Figure title="The air from the side" hintLabel="the flow from the side" hint="A vertical plane through one channel at true scale, flow left to right. The dashed box is the sink; color is air speed.">
          <View v={v} view="side" label="The air's speed and streamlines from the side" onRead={setAt} at={at} />
        </Figure>
        <Figure title="The air from above" hintLabel="the flow from above" hint="A plane at the fins' mid-height across the whole duct. The CFD solved one half; the other is its mirror.">
          <View v={v} view="top" label="The air's speed and streamlines from above" onRead={setAt} at={at} />
        </Figure>
        <p className="figure__read" aria-live="polite">
          {at && Number.isFinite(at.speed) ? <><b>{fmt(at.speed, 2)} m/s</b> · {fmt(Math.abs(at.x), 0)} mm {at.x < 0 ? 'before the sink' : 'from the sink\'s front'} · {where(at)}</> : at ? 'A fin' : `Point at either view to read the air speed. It arrives at ${fmt(v.V, 2)} m/s.`}
        </p>
        <HeatLegend lo={0} hi={v.uMax} mark={at?.speed} label="Speed, m/s" gradient={SPEED_GRADIENT} />
      </div>
      <Figure title="Air between the fins, along the sink" hintLabel="the air between the fins along the sink" hint="The share of the duct's air inside the fin channels. The solver uses one split for the whole length; the table compares at mid-length.">
        <Legend small items={[{ kind: 'line', color: C['ink-2'], label: 'Solver' }, { kind: 'dash', color: C['ink-2'], label: 'CFD' }]} />
        <Chart plot={share} label="The share of the duct's air between the fins along the sink, the solver against the CFD" xLabel="From the sink's front" xUnit="mm" height={170} />
      </Figure>
    </div>
  );
}
