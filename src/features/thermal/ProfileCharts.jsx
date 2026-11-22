// Beside the temperature field: the temperatures along the flow, the coolant warming from inlet to outlet, the base
// under it (its mean and hottest across the width) and the followed fin's tip.
import { useMemo } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { alongFlow, followed } from '../../lib/thermal/series.js';
import { fieldAt, finName } from '../../lib/thermal/mesh.js';
import { isPin } from '../../lib/thermal/design.js';
import { useThermal } from '../../state/thermal.js';

// The fin the chart follows and the temperatures along the flow at the moment on screen: the coolant, the followed
// fin's tips, the base's mean and hottest across the width.
export function AxialProfile({ result, design, transient, state }) {
  const C = usePalette();
  const played = useThermal((s) => s.pb.t), pick = useThermal((s) => s.pick);
  // with a steady load there is no playback dock, so a run kept from before shows where it settled
  const t = transient ? played : null;
  const m = result?.mesh, field = useMemo(() => result && fieldAt(result, t), [result, t]);
  const pins = isPin(m?.type ?? design.fin.type), part = pins ? 'Pin column' : 'Fin';
  const fin = m && followed(m, field, pick);
  const lineName = !m ? part : m.type === 'strip' ? `Fin ${m.fins[fin].fin + 1}` : pins ? `${part} ${m.fins[fin].col + 1}` : finName(m, fin);
  const along = useMemo(() => m && alongFlow(m, field, fin), [m, field, fin]);
  const plot = {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [
      { name: 'Coolant bulk', color: C['t-fluid'], pts: along?.cool },
      { name: `${lineName} tip`, color: C['t-fin'], pts: along?.tip },
      { name: 'Base mean', color: C['t-base'], pts: along?.mean },
      { name: 'Base max', color: C['t-peak'], pts: along?.max },
    ],
  };
  return (
    <Tile className="axial-tile" span={transient ? 8 : 12} spanMd={6} state={state} title="Axial temperature profile" hint={`Each value across the sink's width at that x; base values at its underside. The tip line follows one ${part.toLowerCase()}: the hottest, or the one clicked.`}>
      <Legend small items={plot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
      <Chart plot={plot} label="Axial temperature profile" xLabel="x from inlet" xUnit="mm" height={150} fill />
    </Tile>
  );
}
