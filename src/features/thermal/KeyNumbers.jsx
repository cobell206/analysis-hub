// The headline numbers of the steady solution in one tile, two to a row: the hottest source against its limit, the
// sources' heat and how much of it the coolant carries away (all of it, once the solve has settled), the thermal
// resistance, the pressure drop, the flow through the fins and the fins' efficiency. Each
// sub-line adds one fact; behind an info button the detail under it. How far to trust the numbers sits with the
// thermal resistance: its expected error for this kind of sink as its sub-line, a caution mark when the design is
// outside what the solver was checked against, and behind its info button the rest (the pressure drop's expected
// error, the model's spread, the closed-form check, each caution) with the rises inside the sink. The pressure drop's
// parts are behind its own, the flow's regime and heat transfer coefficient behind the flow's.
import { Tile } from '../../components/layout/Bento.jsx';
import { Ph, Stat, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpText, flowOut, flowUnit } from './format.js';

// a stat's label with its info button
const withTip = (label, tipLabel, children) => <>{label}<InfoTip label={tipLabel}><span className="trust-tip">{children}</span></InfoTip></>;

// a small power in mW, so a liquid's few milliwatts don't read as zero
const powerText = (w) => (w < 0.1 ? `${fmt(w * 1000, w < 0.01 ? 2 : 0)} mW` : `${fmt(w, 2)} W`);

export function KeyNumbers({ result, design, state }) {
  const s = result?.summary, liquid = FLUIDS[design.coolant.fluid].liquid, lim = design.limit;
  const margin = lim - s?.Tpeak, limitState = s ? (margin < 0 ? 'crit' : margin < 5 ? 'warn' : 'good') : undefined;
  const t0 = s?.tier0, diff = t0 ? (s.Rth / t0.Rth - 1) * 100 : null;
  // the cautions: outside a correlation's range (the solve's energy balance is with the heat)
  const flags = s?.flags ?? [];
  // the share of the sources' heat the coolant carries away: 100% once the solve has settled
  const off = Math.abs(s?.balance) > 0.005, rejected = (1 + s?.balance) * 100;
  const trust = s && (
    <InfoTip label="how far to trust the numbers">
      <span className="trust-tip">
        <span>Expected error against a careful experiment (itself good to ±3–5%): thermal resistance {s.expected.rth}, pressure drop {s.expected.dp}.</span>
        {s.band && <span>The model's alternatives give {fmt(s.band.lo, 3)}–{fmt(s.band.hi, 3)} K/W, varying the {s.band.what}.</span>}
        {t0 && <span>A closed-form hand calculation gives {fmt(t0.Rth, 3)} K/W, the solver {fmt(diff, 1, true)}%{t0.valid ? '' : ' (outside its range)'}; more than 15% apart would mean a bug.</span>}
        <span>Of the rise above the coolant, {fmt(s.spread, 1)} °C spreads from the source into the base and {fmt(s.tim, 1)} °C crosses the interface under it.</span>
        {flags.map((f) => <StatusNote key={f} state="warn" label="Caution">{f}</StatusNote>)}
      </span>
    </InfoTip>
  );
  const parts = s?.dpParts || {};
  const stats = [
    { label: 'Peak source temperature', value: s && `${fmt(s.Tpeak, 1)} °C`, state: limitState, sub: s && (margin < 0 ? `${fmt(-margin, 1)} °C over the ${lim} °C limit` : `${fmt(margin, 1)} °C margin to ${lim} °C limit`), aria: limitState && (limitState === 'crit' ? 'over the limit' : limitState === 'warn' ? 'near the limit' : 'within the limit') },
    { label: 'Source heat', value: s && `${+s.P.toPrecision(3)} W`, sub: s && `${fmt(rejected, off ? 1 : 0)}% rejected, coolant ${fmt(s.dTfluid, s.dTfluid < 1 ? 2 : 1, true)} °C`, state: off ? 'warn' : undefined, aria: off ? 'the solve did not settle' : undefined },
    { key: 'Rth', label: <>Thermal resistance{trust}</>, value: s && `${fmt(s.Rth, 3)} K/W`, sub: s && `${s.expected.rth} expected`, state: flags.length ? 'warn' : undefined, aria: flags.length ? `${flags.length === 1 ? 'a caution' : `${flags.length} cautions`}: see its info` : undefined },
    { key: 'dp', label: !s ? 'Pressure drop' : withTip('Pressure drop', 'the pressure drop', <>
      <span>{s.dpCoreLabel || 'Through the fins'} {dpText(parts.core ?? NaN, s.dp)}; entry and exit {dpText(parts.minor ?? NaN, s.dp)}.</span>
      <span>Total flow {fmt(flowOut(s.Qtotal, liquid), liquid ? 2 : 1)} {flowUnit(liquid)}.</span>
    </>), value: s && dpText(s.dp), sub: s && `${powerText(s.pumping)} pumping power` },
    { key: 'flow', label: !s ? 'Fin channel flow' : withTip('Fin channel flow', 'the flow through the fins', <>
      <span>{s.regime}, Re {fmt(s.Re, 0)}; mean h {fmt(s.h, 0)} W/m²·K over the wetted area, from {s.corr}.</span>
    </>), value: s && `${fmt(flowOut(s.Qfins, liquid), liquid ? 2 : 1)} ${flowUnit(liquid)}`, sub: s && (s.bypass > 0.005 ? `${fmt(s.Uch, 2)} m/s in channels, ${fmt(s.bypass * 100, 0)}% bypass` : `${fmt(s.Uch, 2)} m/s in channels`) },
    { label: 'Fin efficiency', value: s && `${fmt(s.etaFin * 100, 1)}%`, sub: s && `overall surface ${fmt(s.etaO * 100, 1)}%` },
  ];
  return (
    <Tile className="key-numbers" span={4} spanMd={6} state={state}>
      {stats.map((st) => (
        <div key={st.key || st.label} className={st.key ? 'key-numbers__item key-numbers__item--tip' : 'key-numbers__item'}>
          <Stat label={st.label} value={st.value} sub={st.sub ?? <Ph n={12} />} state={st.state} />
          {st.aria && <span className="visually-hidden">{st.aria}</span>}
        </div>
      ))}
    </Tile>
  );
}
