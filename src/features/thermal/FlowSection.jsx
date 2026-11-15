// Flow: where the fan or pump curve meets the sink's pressure drop (or the point a set flow puts on that curve), and
// the numbers behind it: the heat transfer (the regime, h, the temperature rises under the source) and the pressure
// drop's parts. How far to trust them is the Accuracy section's.
import { Chart } from '../../components/charts/Chart.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { KeyValues, Legend } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpText, dpUnit, flowOut, flowUnit } from './format.js';

export function FlowSection({ result, design }) {
  const C = usePalette(), s = result.summary, hy = result.hydraulics, liquid = FLUIDS[design.coolant.fluid].liquid;
  const top = Math.max(...hy.sink.map((r) => r[1]), ...(hy.supply || []).map((r) => r[1])), unit = dpUnit(top);
  const q = (v) => flowOut(v, liquid), p = (v) => dpOut(v, top);
  const series = [{ name: 'Sink', color: C['t-fluid'], pts: hy.sink.map(([Q, dp]) => [q(Q), p(dp)]) }];
  if (hy.supply) series.push({ name: liquid ? 'Pump' : 'Fan', color: C['ink-2'], dash: true, pts: hy.supply.map(([Q, dp]) => [q(Q), p(dp)]) });
  // the operating point carries its own label, so the legend names only the curves
  const plot = { dec: unit === 'kPa' ? 2 : 1, sfx: ` ${unit}`, yUnit: unit, zero: true, series, marks: [{ x: q(hy.op.Q), y: p(hy.op.dp), color: C.accent, label: 'Operating point' }] };
  const legend = [{ kind: 'line', color: C['t-fluid'], label: design.coolant.duct === 'open' && !liquid ? 'Sink curve (incl. bypass)' : 'Sink curve' }];
  if (hy.supply) legend.push({ kind: 'dash', color: C['ink-2'], label: liquid ? 'Pump curve' : 'Fan curve' });
  const parts = s.dpParts || {};
  return (
    <Section id="th-flow" title="Hydraulics" hint={`Operating point: where the sink curve meets the ${liquid ? 'pump' : 'fan'} curve; with a set velocity or flow, a point on the sink curve.`}>
      <Bento>
        <Tile span={6} title="Pressure drop vs. volume flow">
          <Legend small items={legend} />
          <Chart plot={plot} label="Pressure drop vs. volume flow" xLabel="Volume flow" xUnit={flowUnit(liquid)} height={160} />
        </Tile>
        <Tile span={6} className="flow-numbers">
          <div>
            <h4>Convection<InfoTip label="Convection">{`h from ${s.corr}, the mean over the wetted area. Spreading and interface are the temperature rises between the hottest source and the base.`}</InfoTip></h4>
            <p className="flow-regime"><b>{s.regime}</b> · Re {fmt(s.Re, 0)}</p>
            <KeyValues items={[
              ['Mean h', `${fmt(s.h, 0)} W/m²·K`],
              ['Spreading, source to base', `${fmt(s.spread, 1)} °C`],
              ['Across the interface', `${fmt(s.tim, 1)} °C`],
            ]} />
          </div>
          <div>
            <h4>Pressure drop breakdown</h4>
            <KeyValues items={[
              [s.dpCoreLabel || 'Through the fins', dpText(parts.core ?? NaN, s.dp)],
              ['Entry and exit', dpText(parts.minor ?? NaN, s.dp)],
              ['Total flow', `${fmt(q(s.Qtotal), liquid ? 2 : 1)} ${flowUnit(liquid)}`],
            ]} />
          </div>
        </Tile>
      </Bento>
    </Section>
  );
}
