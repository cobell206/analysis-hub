// The headline numbers of the steady solution: the hottest source against its limit, the thermal resistance, the
// pressure drop and flow, the coolant's rise and the fins' efficiency. Each sub-line adds one fact that is shown
// nowhere else; how far to trust the numbers is in the Flow section's trust tile.
import { Bento, Tile } from '../../components/layout/Bento.jsx';
import { Stat } from '../../components/ui/display.jsx';
import { FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpText, flowOut, flowUnit } from './format.js';

// a small power in mW, so a liquid's few milliwatts don't read as zero
const powerText = (w) => (w < 0.1 ? `${fmt(w * 1000, w < 0.01 ? 2 : 0)} mW` : `${fmt(w, 2)} W`);

export function ResultStats({ result, design }) {
  const s = result.summary, liquid = FLUIDS[design.coolant.fluid].liquid, lim = design.limit;
  const margin = lim - s.Tpeak, state = margin < 0 ? 'crit' : margin < 5 ? 'warn' : 'good';
  const stats = [
    { label: 'Hottest source', value: `${fmt(s.Tpeak, 1)} °C`, state, sub: margin < 0 ? `${fmt(-margin, 1)} °C over the ${lim} °C limit` : `${fmt(margin, 1)} °C under the ${lim} °C limit`, aria: state === 'crit' ? 'over the limit' : state === 'warn' ? 'near the limit' : 'within the limit' },
    { label: 'Thermal resistance', value: `${fmt(s.Rth, 3)} K/W`, sub: 'hottest source to inlet' },
    { label: 'Pressure drop', value: dpText(s.dp), sub: `${powerText(s.pumping)} pumping power` },
    { label: 'Flow through the fins', value: `${fmt(flowOut(s.Qfins, liquid), liquid ? 2 : 1)} ${flowUnit(liquid)}`, sub: s.bypass > 0.005 ? `${fmt(s.Uch, 2)} m/s, ${fmt(s.bypass * 100, 0)}% bypasses the fins` : `${fmt(s.Uch, 2)} m/s between the fins` },
    { label: 'Coolant rise', value: `${fmt(s.dTfluid, s.dTfluid < 1 ? 2 : 1)} °C`, sub: `leaves at ${fmt(s.Tout, 1)} °C` },
    { label: 'Fin efficiency', value: `${fmt(s.etaFin * 100, 1)}%`, sub: `${fmt(s.etaO * 100, 1)}% over the whole surface` },
  ];
  return (
    <Bento className="stat-row">
      {stats.map((st) => (
        <Tile key={st.label} span={2} spanMd={4} className="stat-tile">
          <Stat label={st.label} value={st.value} sub={st.sub} state={st.state} />
          {st.aria && <span className="visually-hidden">{st.aria}</span>}
        </Tile>
      ))}
    </Bento>
  );
}
