// Beside the field: two line charts through it. Along the flow: the coolant warming from inlet to outlet, the base
// under it (its mean and hottest across the width) and the followed fin's tip. Up the fin: the followed fin or pin
// from root to tip, against the coolant beside it, which is what the fin gives its heat to. On a wide screen each
// sits under the flat view it shares an axis with (ThermalPage).
import { useMemo } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Stack, Tile } from '../../components/layout/Bento.jsx';
import { Legend } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { alongFlow, followed, upFin } from '../../lib/thermal/series.js';
import { fieldAt, finName } from '../../lib/thermal/mesh.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { ALIGN } from './FieldView.jsx';

// The fin the charts follow and the lines through the field at the moment on screen: along the flow (the coolant, the
// followed fin's tips, the base's mean and hottest across the width) and up the fin where its root is hottest.
function useProfiles(result) {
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
      { name: 'Coolant bulk', color: C['t-fluid'], pts: along.cool },
      { name: `${lineName} tip`, color: C['t-fin'], pts: along.tip },
      { name: 'Base mean', color: C['t-base'], pts: along.mean },
      { name: 'Base max', color: C['t-peak'], pts: along.max },
    ],
  };
  const upPlot = {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1,
    series: [{ name, color: C['t-fin'], pts: up.pts }],
    refs: Number.isFinite(up.cool) ? [{ y: up.cool, color: C['t-fluid'], label: 'Adjacent coolant bulk', end: true }] : [],
  };
  return { m, pins, name, up, alongPlot, upPlot };
}

// Along the flow. aligned: under the underside beside the 3D view, the same gutter and length, so the two line up.
export function AlongTile({ result, aligned }) {
  const { m, pins, alongPlot } = useProfiles(result);
  return (
    <Tile title="Axial temperature profile" hint={`Each value across the sink's width at that x; base values at its underside. The tip line follows one ${pins ? 'pin column' : 'fin'}: the hottest, or the one clicked.`}>
      <Legend small items={alongPlot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
      <Chart plot={alongPlot} label="Axial temperature profile" xLabel="x from inlet" xUnit="mm" height={150} fill
        {...(aligned ? { gutter: ALIGN.l, fixedX: [0, m.L] } : {})} />
    </Tile>
  );
}

// Up the followed fin, root to tip, against the coolant beside it.
export function UpTile({ result }) {
  const { pins, name, up, upPlot } = useProfiles(result);
  return (
    <Tile title={`${name} temperature profile`} hint={`Root (z = 0) to tip${pins ? '' : `, at x = ${fmt(up.x, 0)} mm, where the root is hottest`}.`}>
      <Chart plot={upPlot} label={`${name} temperature profile`} xLabel="z above base" xUnit="mm" height={120} fill />
    </Tile>
  );
}

// Beside the field (one view at a time): both, stacked, sharing its height.
export function ProfileCharts({ result }) {
  return (
    <Stack span={4} className="profile-stack">
      <AlongTile result={result} />
      <UpTile result={result} />
    </Stack>
  );
}
