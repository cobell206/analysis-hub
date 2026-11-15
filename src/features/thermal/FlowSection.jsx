// Flow: where the fan or pump curve meets the sink's pressure drop (or the point a set flow puts on that curve), the
// numbers behind the heat transfer (the regime, h and its correlation, the pressure drop's parts, the temperature
// rises under the source), and how far to trust the answer.
import { Chart } from '../../components/charts/Chart.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { KeyValues, Legend, StatusNote } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpText, dpUnit, flowOut, flowUnit } from './format.js';
import { CfdCheck } from './CfdCheck.jsx';

export function FlowSection({ result, design }) {
  const C = usePalette(), s = result.summary, hy = result.hydraulics, liquid = FLUIDS[design.coolant.fluid].liquid;
  const top = Math.max(...hy.sink.map((r) => r[1]), ...(hy.supply || []).map((r) => r[1])), unit = dpUnit(top);
  const q = (v) => flowOut(v, liquid), p = (v) => dpOut(v, top);
  const series = [{ name: 'Sink', color: C['t-fluid'], pts: hy.sink.map(([Q, dp]) => [q(Q), p(dp)]) }];
  if (hy.supply) series.push({ name: liquid ? 'Pump' : 'Fan', color: C['ink-2'], dash: true, pts: hy.supply.map(([Q, dp]) => [q(Q), p(dp)]) });
  // the operating point carries its own label, so the legend names only the curves
  const plot = { dec: unit === 'kPa' ? 2 : 1, sfx: ` ${unit}`, yUnit: unit, zero: true, series, marks: [{ x: q(hy.op.Q), y: p(hy.op.dp), color: C.accent, label: 'Operating point' }] };
  const legend = [{ kind: 'line', color: C['t-fluid'], label: design.coolant.duct === 'open' && !liquid ? 'Sink, with the bypass' : 'Sink' }];
  if (hy.supply) legend.push({ kind: 'dash', color: C['ink-2'], label: liquid ? 'Pump' : 'Fan' });
  const parts = s.dpParts || {};
  return (
    <Section id="th-flow" title="Flow" hint={`The sink runs where its pressure drop meets the ${liquid ? 'pump' : 'fan'} curve. With a set velocity or flow, the point sits on the sink's own curve.`}>
      <Bento>
        <Tile span={8} title="Pressure drop against flow">
          <Legend small items={legend} />
          <Chart plot={plot} label="Pressure drop against flow" xLabel="Flow" xUnit={flowUnit(liquid)} height={200} />
        </Tile>
        <Tile span={4} className="flow-tile" title="Heat transfer and pressure drop" hint="h is the mean over the wetted area. Spreading and interface are the temperature rises between the hottest source and the base.">
          <p className="flow-regime"><b>{s.regime}</b> · Re {fmt(s.Re, 0)} · h from {s.corr}</p>
          <KeyValues items={[
            ['Mean h', `${fmt(s.h, 0)} W/m²·K`],
            ['Entry and exit loss', dpText(parts.minor ?? NaN, s.dp)],
            [s.dpCoreLabel || 'Through the fins', dpText(parts.core ?? NaN, s.dp)],
            ['Total flow', `${fmt(q(s.Qtotal), liquid ? 2 : 1)} ${flowUnit(liquid)}`],
            ['Mass flow', `${fmt(s.mdot * 1000, 2)} g/s`],
            ['Spreading, source to base', `${fmt(s.spread, 1)} °C`],
            ['Across the interface', `${fmt(s.tim, 1)} °C`],
          ]} />
        </Tile>
        <Confidence s={s} />
      </Bento>
    </Section>
  );
}

// How far to trust this answer, the one place for it: the expected error for this kind of sink (docs/thermal-solver.md
// §5.4), the spread between the model's alternatives, the closed-form check where it applies, the energy balance that
// checks the solve, and every validity flag raised.
function Confidence({ s }) {
  const t0 = s.tier0, diff = t0 ? (s.Rth / t0.Rth - 1) * 100 : null;
  return (
    <Tile span={12} title="How far to trust it" hint="Expected error is against a careful experiment, itself good to ±3–5%. The closed-form check is an independent hand calculation; more than 15% apart means a bug. Details are in docs/thermal-solver.md §5.4.">
      <div className="trust">
        <KeyValues items={[
          ['Expected error, thermal resistance', s.expected.rth],
          ['Expected error, pressure drop', s.expected.dp],
          ...(s.band ? [[`Model spread, ${s.band.what}`, `${fmt(s.band.lo, 3)}–${fmt(s.band.hi, 3)} K/W`]] : []),
          ['Closed-form check', t0 ? `${fmt(t0.Rth, 3)} K/W, solver ${fmt(diff, 1, true)}%${t0.valid ? '' : ' (outside its range)'}` : 'needs one centred source, ducted plate fins, air'],
          ['Energy balance', `${fmt(s.balance * 100, 2, true)}%`],
        ]} />
        {s.flags.length > 0
          ? <ul className="trust__flags">{s.flags.map((f) => <StatusNote as="li" key={f} state="warn" label="Caution">{f}</StatusNote>)}</ul>
          : <StatusNote state="good" label="In range">Every correlation is inside its fitted range.</StatusNote>}
      </div>
      <CfdCheck />
    </Tile>
  );
}
