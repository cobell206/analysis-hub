// Beside the field: two line charts through it. Along the flow: the coolant warming from inlet to outlet, the base
// under it (its mean and hottest across the width) and the followed fin's tip. Up the fin: the followed fin or pin
// from root to tip, against the coolant beside it, which is what the fin gives its heat to.
import { useMemo } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Stack, Tile } from '../../components/layout/Bento.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { alongFlow, followed, upFin } from '../../lib/thermal/series.js';
import { fieldAt, finName } from '../../lib/thermal/mesh.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';

// Both charts grow to fill their tiles, which share the field tile's height.
export function ProfileCharts({ result }) {
  const C = usePalette();
  const t = useThermal((s) => s.pb.t), pick = useThermal((s) => s.pick);
  const m = result.mesh, field = useMemo(() => fieldAt(result, t), [result, t]);
  const pins = m.type.startsWith('pin');
  const fin = followed(m, field, pick), name = finName(m, fin), lineName = m.type === 'strip' ? `Fin ${m.fins[fin].fin + 1}` : pins ? `Pin column ${m.fins[fin].col + 1}` : name;
  const along = useMemo(() => alongFlow(m, field, fin), [m, field, fin]);
  // up the fin where its root is hottest
  const xHot = useMemo(() => {
    if (pins) return m.fins[fin]?.x ?? 0;
    let bx = 0, bt = -Infinity;
    along.tip.forEach(([x, T]) => { if (T > bt) { bt = T; bx = x; } });
    return bx;
  }, [along, fin, m, pins]);
  const up = useMemo(() => upFin(m, field, fin, xHot), [m, field, fin, xHot]);

  const alongPlot = {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [
      { name: 'Coolant', color: C['t-fluid'], pts: along.cool },
      { name: `${lineName} tips`, color: C['t-fin'], pts: along.tip },
      { name: 'Base, mean', color: C['t-base'], pts: along.mean },
      { name: 'Base, hottest', color: C['t-peak'], pts: along.max },
    ],
  };
  const upPlot = {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [{ name, color: C['t-fin'], pts: up.pts }],
    refs: Number.isFinite(up.cool) ? [{ y: up.cool, color: C['t-fluid'], label: 'Coolant beside it', end: true }] : [],
  };
  return (
    <Stack span={4} className="profile-stack">
      <Tile title="Along the flow" hint={`Taken across the sink's width at each distance; the base is its underside. The tips follow one ${pins ? 'pin column' : 'fin'}, the hottest until you click another in the 3D or section view.`}>
        <Legend small items={alongPlot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
        <Chart plot={alongPlot} label="Temperatures along the flow" xLabel="From the inlet" xUnit="mm" height={150} fill />
      </Tile>
      <Tile title={`Up ${name}`} hint={`Root (0) to tip${pins ? '' : `, ${fmt(up.x, 0)} mm from the inlet where the root is hottest`}. The gap to the coolant line drives the heat out.`}>
        <Chart plot={upPlot} label={`Temperature up ${name}`} xLabel="Height above the base" xUnit="mm" height={120} fill />
      </Tile>
    </Stack>
  );
}
