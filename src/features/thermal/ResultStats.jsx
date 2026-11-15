// The headline numbers of the steady solution: the hottest source against its limit, the thermal resistance, the
// pressure drop and flow, the coolant's rise and the fins' efficiency. Each sub-line adds one fact that is shown
// nowhere else. How far to trust them sits with the thermal resistance: its expected error for this kind of sink as
// its sub-line, a caution mark when the design is outside what the solver was checked against, and behind its info
// button the rest (the pressure drop's expected error, the model's spread, the closed-form check, each caution).
import { Bento, Tile } from '../../components/layout/Bento.jsx';
import { Stat, StatusNote } from '../../components/ui/display.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpText, flowOut, flowUnit } from './format.js';

// a small power in mW, so a liquid's few milliwatts don't read as zero
const powerText = (w) => (w < 0.1 ? `${fmt(w * 1000, w < 0.01 ? 2 : 0)} mW` : `${fmt(w, 2)} W`);

export function ResultStats({ result, design }) {
  const s = result.summary, liquid = FLUIDS[design.coolant.fluid].liquid, lim = design.limit;
  const margin = lim - s.Tpeak, state = margin < 0 ? 'crit' : margin < 5 ? 'warn' : 'good';
  const t0 = s.tier0, diff = t0 ? (s.Rth / t0.Rth - 1) * 100 : null;
  // the cautions: outside a correlation's range, and the solve's own energy balance when it is off
  const flags = [...s.flags, ...(Math.abs(s.balance) > 0.005 ? [`The energy balance is off by ${fmt(s.balance * 100, 1, true)}%: the solve did not settle.`] : [])];
  const trust = (
    <InfoTip label="how far to trust the numbers">
      <span className="trust-tip">
        <span>Expected error against a careful experiment (itself good to ±3–5%): thermal resistance {s.expected.rth}, pressure drop {s.expected.dp}.</span>
        {s.band && <span>The model's alternatives give {fmt(s.band.lo, 3)}–{fmt(s.band.hi, 3)} K/W, varying the {s.band.what}.</span>}
        {t0 && <span>A closed-form hand calculation gives {fmt(t0.Rth, 3)} K/W, the solver {fmt(diff, 1, true)}%{t0.valid ? '' : ' (outside its range)'}; more than 15% apart would mean a bug.</span>}
        {flags.map((f) => <StatusNote key={f} state="warn" label="Caution">{f}</StatusNote>)}
      </span>
    </InfoTip>
  );
  const stats = [
    { label: 'Peak source temperature', value: `${fmt(s.Tpeak, 1)} °C`, state, sub: margin < 0 ? `${fmt(-margin, 1)} °C over the ${lim} °C limit` : `${fmt(margin, 1)} °C margin to ${lim} °C limit`, aria: state === 'crit' ? 'over the limit' : state === 'warn' ? 'near the limit' : 'within the limit' },
    { key: 'Rth', label: <>Thermal resistance{trust}</>, value: `${fmt(s.Rth, 3)} K/W`, sub: `${s.expected.rth} expected`, state: flags.length ? 'warn' : undefined, aria: flags.length ? `${flags.length === 1 ? 'a caution' : `${flags.length} cautions`}: see its info` : undefined },
    { label: 'Pressure drop', value: dpText(s.dp), sub: `${powerText(s.pumping)} pumping power` },
    { label: 'Fin channel flow', value: `${fmt(flowOut(s.Qfins, liquid), liquid ? 2 : 1)} ${flowUnit(liquid)}`, sub: s.bypass > 0.005 ? `${fmt(s.Uch, 2)} m/s in channels, ${fmt(s.bypass * 100, 0)}% bypass` : `${fmt(s.Uch, 2)} m/s in channels` },
    { label: 'Coolant temperature rise', value: `${fmt(s.dTfluid, s.dTfluid < 1 ? 2 : 1)} °C`, sub: `outlet ${fmt(s.Tout, 1)} °C` },
    { label: 'Fin efficiency', value: `${fmt(s.etaFin * 100, 1)}%`, sub: `overall surface ${fmt(s.etaO * 100, 1)}%` },
  ];
  return (
    <Bento className="stat-row">
      {stats.map((st) => (
        <Tile key={st.key || st.label} span={2} spanMd={4} className="stat-tile">
          <Stat label={st.label} value={st.value} sub={st.sub} state={st.state} />
          {st.aria && <span className="visually-hidden">{st.aria}</span>}
        </Tile>
      ))}
    </Bento>
  );
}
