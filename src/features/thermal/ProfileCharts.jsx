// Beside the temperature field: the temperatures along the flow, the coolant warming from inlet to outlet, the base
// under it (its mean and hottest across the width) and the followed fin's tip.
import { useMemo } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { alongFlow, followed } from '../../lib/thermal/series.js';
import { fieldAt, finName } from '../../lib/thermal/mesh.js';
import { useThermal } from '../../state/thermal.js';

// The fin the chart follows and the temperatures along the flow at the moment on screen: the coolant, the followed
// fin's tips, the base's mean and hottest across the width.
export function AxialProfile({ result, busy }) {
  const C = usePalette();
  const t = useThermal((s) => s.pb.t), pick = useThermal((s) => s.pick);
  const m = result.mesh, field = useMemo(() => fieldAt(result, t), [result, t]);
  const pins = m.type.startsWith('pin');
  const fin = followed(m, field, pick), lineName = m.type === 'strip' ? `Fin ${m.fins[fin].fin + 1}` : pins ? `Pin column ${m.fins[fin].col + 1}` : finName(m, fin);
  const along = useMemo(() => alongFlow(m, field, fin), [m, field, fin]);
  const plot = {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [
      { name: 'Coolant bulk', color: C['t-fluid'], pts: along.cool },
      { name: `${lineName} tip`, color: C['t-fin'], pts: along.tip },
      { name: 'Base mean', color: C['t-base'], pts: along.mean },
      { name: 'Base max', color: C['t-peak'], pts: along.max },
    ],
  };
  return (
    <Tile className="axial-tile" busy={busy} title="Axial temperature profile" hint={`Each value across the sink's width at that x; base values at its underside. The tip line follows one ${pins ? 'pin column' : 'fin'}: the hottest, or the one clicked.`}>
      <Legend small items={plot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
      <Chart plot={plot} label="Axial temperature profile" xLabel="x from inlet" xUnit="mm" height={150} fill />
    </Tile>
  );
}
