// The CFD check's pictures (server/cfd/channelFields.js): where the solver and OpenFOAM agree and where they don't, on
// the same evenly heated sink. A section across one channel (by temperature or by flow speed), the solver's beside the
// CFD's on one scale, at a distance
// from the inlet set by the slider or by dragging along the first chart; the temperatures along the flow; and the fin
// from root to tip at mid-length. Solid lines are the solver, dashed the CFD, in the same color per quantity.
import { useMemo, useRef, useState } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { Figure } from '../../components/ui/Figure.jsx';
import { RangeField } from '../../components/ui/fields.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { useCanvas } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { channelAt, drawChannelPair } from '../../lib/draw/channel2d.js';
import { fmt } from '../../lib/format.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';

const nearest = (sections, x) => sections.reduce((b, s, i) => (Math.abs(s.x - x) < Math.abs(sections[b].x - x) ? i : b), 0);

export function CfdVisuals({ v }) {
  const C = usePalette();
  const [n, setN] = useState(Math.floor(v.sections.length / 2));
  const [at, setAt] = useState(null);
  const [mode, setMode] = useState('T');
  const speed = mode === 'U' && !!v.flow, s = v.sections[n], picker = useRef(null);
  const ref = useCanvas((cv) => { picker.current = drawChannelPair(cv, { v, section: s, scale: v.scale, C, at, mode: speed ? 'U' : 'T' }); }, [v, s, C, at, speed]);
  const read = at ? channelAt(v, s, at.y, at.z, speed ? 'U' : 'T') : null;
  const height = (z) => `${fmt(z < v.geo.tb ? z : z - v.geo.tb, 1)} mm ${z < v.geo.tb ? 'above the underside' : 'above the base'}`;
  const readText = !read ? (speed ? 'Point at the section to read the flow speed.' : 'Point at the section to compare the solver and the CFD.')
    : speed ? (read.part === 'Coolant'
      ? <><b>Coolant</b> · {height(at.z)} · CFD {fmt(read.cfd, 2)} m/s · solver mean {fmt(read.solver, 2)} m/s</>
      : <><b>{read.part}</b> · solid</>)
    : read.part === 'Coolant'
      ? <><b>Coolant</b> · {height(at.z)} · CFD {fmt(read.cfd, 1)} °C · solver bulk {fmt(read.solver, 1)} °C</>
      : <><b>{read.part}</b> · {height(at.z)} · solver {fmt(read.solver, 1)} °C · CFD {fmt(read.cfd, 1)} °C ({fmt(read.solver - read.cfd, 1, true)} °C)</>;
  const onMove = (e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(picker.current?.(e.clientX - r.left, e.clientY - r.top) ?? null); };

  const keys = [
    { kind: 'line', color: C['t-fluid'], label: 'Coolant' },
    { kind: 'line', color: C['t-fin'], label: 'Fin tip' },
    { kind: 'line', color: C['t-base'], label: 'Base, mean' },
  ];
  const style = [{ kind: 'line', color: C['ink-2'], label: 'Solver' }, { kind: 'dash', color: C['ink-2'], label: 'CFD' }];
  const along = useMemo(() => ({
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [
      { name: 'Base underside, solver', color: C['t-base'], pts: v.along.solver.mean },
      { name: 'Base underside, CFD', color: C['t-base'], dash: true, pts: v.along.cfd.mean },
      { name: 'Fin tip, solver', color: C['t-fin'], pts: v.along.solver.tip },
      { name: 'Fin tip, CFD', color: C['t-fin'], dash: true, pts: v.along.cfd.tip },
      { name: 'Coolant, solver', color: C['t-fluid'], pts: v.along.solver.cool },
      { name: 'Coolant, CFD', color: C['t-fluid'], dash: true, pts: v.along.cfd.cool },
    ],
  }), [v, C]);
  const up = useMemo(() => ({
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [
      { name: 'Fin, solver', color: C['t-fin'], pts: v.up.solver.fin },
      { name: 'Fin, CFD', color: C['t-fin'], dash: true, pts: v.up.cfd.fin },
      { name: 'Coolant across the gap, CFD', color: C['t-fluid'], dash: true, pts: v.up.cfd.cool },
    ],
    refs: [{ y: v.up.solver.cool, color: C['t-fluid'], label: 'Solver coolant, bulk', end: true }],
  }), [v, C]);

  return (
    <div className="cfd-visuals">
      <Figure title="Across one channel" hintLabel="the channel section"
        actions={v.flow && <Segmented label="Color by" value={mode} onChange={(k) => { setMode(k); setAt(null); }} options={[{ value: 'T', label: 'Temperature' }, { value: 'U', label: 'Flow speed' }]} />}
        hint="Looking downstream, the solver on the left and the CFD on the right, on one scale. The solver holds one bulk coolant value per cut; the CFD resolves the gap.">
        <canvas ref={ref} className="figure__canvas" role="img" aria-label={`Channel section at ${fmt(s.x, 0)} mm from the inlet: the solver beside the CFD`} onPointerMove={onMove} onPointerLeave={() => setAt(null)} />
        <p className="figure__read figure__read--2" aria-live="polite">{readText}</p>
        {speed
          ? <HeatLegend lo={0} hi={v.flow.max} mark={read?.cfd} label="Speed along the flow, m/s" gradient={SPEED_GRADIENT} />
          : <HeatLegend lo={v.scale[0]} hi={v.scale[1]} mark={read?.cfd} />}
        <RangeField label="Cut at" min={0} max={v.sections.length - 1} step={1} value={n} onChange={(k) => setN(+k)} output={`${fmt(s.x, 0)} mm from the inlet`} color="var(--accent)" />
      </Figure>
      <div className="cfd-visuals__col">
        <Figure title="Along the flow" hintLabel="the temperatures along the flow" hint="Solid lines are the solver, dashed the CFD. Drag along the chart to move the section's cut.">
          <Legend small items={[...keys, ...style]} />
          <Chart plot={along} label="Temperatures along the flow, the solver against the CFD" xLabel="From the inlet" xUnit="mm" height={170} cursorX={s.x} onScrub={(x) => setN(nearest(v.sections, x))} />
        </Figure>
        <Figure title={`Up the fin, ${fmt(v.up.x, 0)} mm from the inlet`} hintLabel="the fin's temperature up its height" hint="Root (0) to tip. The CFD's coolant is averaged across the gap at each height; the solver's is one bulk value.">
          <Legend small items={[{ kind: 'line', color: C['t-fin'], label: 'Fin' }, { kind: 'line', color: C['t-fluid'], label: 'Coolant' }, ...style]} />
          <Chart plot={up} label="Temperature up the fin, the solver against the CFD" xLabel="Height above the base" xUnit="mm" height={150} />
        </Figure>
      </div>
    </div>
  );
}
