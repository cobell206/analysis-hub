// The operating point in one tile: the sink's pressure drop against the volume flow, and where the fan or pump curve
// meets it (or the point a set flow puts on it). The pressure drop's parts and the flow's regime are behind the info
// buttons of their key numbers.
import { Chart } from '../../components/charts/Chart.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { FLUIDS, flowIsSet } from '../../lib/thermal/design.js';
import { dpOut, dpUnit, flowOut, flowUnit } from './format.js';

export function OperatingPoint({ result, design, state }) {
  const C = usePalette(), hy = result?.hydraulics, liquid = FLUIDS[design.coolant.fluid].liquid;
  const top = hy ? Math.max(...hy.sink.map((r) => r[1]), ...(hy.supply || []).map((r) => r[1])) : 0, unit = dpUnit(top);
  const q = (v) => flowOut(v, liquid), p = (v) => dpOut(v, top);
  const supply = liquid ? 'Pump' : 'Fan';
  const series = [{ name: 'Sink', color: C['t-fluid'], pts: hy?.sink.map(([Q, dp]) => [q(Q), p(dp)]) }];
  if (hy?.supply) series.push({ name: supply, color: C['ink-2'], dash: true, pts: hy.supply.map(([Q, dp]) => [q(Q), p(dp)]) });
  // the operating point carries its own label, so the legend names only the curves
  const plot = { dec: unit === 'kPa' ? 2 : 1, sfx: ` ${unit}`, yUnit: unit, zero: true, series, marks: hy && [{ x: q(hy.op.Q), y: p(hy.op.dp), color: C.accent, label: 'Operating point' }] };
  const legend = [{ kind: 'line', color: C['t-fluid'], label: design.coolant.duct === 'open' && !liquid ? 'Sink curve (incl. bypass)' : 'Sink curve' }];
  if (!flowIsSet(design)) legend.push({ kind: 'dash', color: C['ink-2'], label: `${supply} curve` });
  return (
    <Tile className="op-tile" span={4} spanMd={6} state={state} title="Pressure drop vs. volume flow" hint={`Operating point: where the sink curve meets the ${supply.toLowerCase()} curve; with a set velocity or flow, a point on the sink curve.`}>
      <Legend small items={legend} />
      <Chart plot={plot} label="Pressure drop vs. volume flow" xLabel="Volume flow" xUnit={flowUnit(liquid)} height={130} fill />
    </Tile>
  );
}
