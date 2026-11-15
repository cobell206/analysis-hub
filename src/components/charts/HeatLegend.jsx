// A color scale under a field drawing: the ramp from its lowest to its highest value, with ticks, and (optional) a
// marker at the value being read. The heat ramp and temperature by default; pass another gradient and label for
// another quantity (the CFD's flow speed).
import { HEAT_GRADIENT } from '../../lib/heat.js';
import { fmt, niceTicks } from '../../lib/format.js';

export function HeatLegend({ lo, hi, mark, label = 'Temperature, °C', gradient = HEAT_GRADIENT }) {
  const span = hi - lo || 1, { ticks } = niceTicks(lo, hi, 5);
  const at = (v) => `${((v - lo) / span) * 100}%`;
  return (
    <div className="heat-legend" role="img" aria-label={`${label}: ${fmt(lo, 1)} to ${fmt(hi, 1)}`}>
      <span className="heat-legend__label">{label}</span>
      <div className="heat-legend__scale">
        <div className="heat-legend__bar" style={{ background: gradient }}>
          {Number.isFinite(mark) && <i className="heat-legend__mark" style={{ left: at(Math.max(lo, Math.min(hi, mark))) }} />}
        </div>
        <div className="heat-legend__ticks">
          {ticks.filter((v) => v >= lo && v <= hi).map((v) => <span key={v} style={{ left: at(v) }}>{fmt(v, Math.abs(span) < 5 ? 1 : 0)}</span>)}
        </div>
      </div>
    </div>
  );
}
