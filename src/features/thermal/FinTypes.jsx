// Would another kind of fin do better here? This design first, as the headline numbers have it, then each other fin
// type at its default sizes on the same base, flow and load, as the change from this design (all solved steady on
// the coarse grid in the worker, so the changes compare like for like), best first. The type is picked in Settings,
// Heat sink.
import { Tile } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { FIN_DEFAULTS, FIN_TYPES, finOfType } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpText, dpUnit } from './format.js';
import { FinTypeIcon } from './FinTypeIcon.jsx';

const HINT = 'Other fin types at their default dimensions on the same base, flow and load; values are changes from the current design. The type is set in Settings, Heat sink.';
const label = (type) => FIN_TYPES.find((t) => t.value === type).label;
// its sizes in a few words
const sizes = (f) => (f.type.startsWith('pin') ? `${f.nx} × ${f.ny} pins, ${f.D} mm` : `${f.N} fins × ${f.t} mm${f.type === 'strip' ? `, ${f.Ls} mm strips` : ''}`) + `, ${f.H} mm tall`;
const signed = (v, dec, unit) => `${fmt(v, dec, true).replace(/^[+−]?0(\.0+)?$/, '0')} ${unit}`;
const same = (a, b) => Object.keys(b).every((k) => a[k] === b[k]);

export function FinTypes({ compare, stale, design, result }) {
  const now = compare?.find((c) => c.current);
  // the other types, and this one at its defaults when the design's sizes differ from them
  const rows = (compare || []).filter((c) => !c.current && (c.type !== design.fin.type || !same(design.fin, FIN_DEFAULTS[c.type])));
  const d = (c) => (now?.ok && c.ok ? { T: c.Tpeak - now.Tpeak, dp: c.dp - now.dp, mass: c.mass - now.mass } : null);
  rows.sort((a, b) => (d(a)?.T ?? Infinity) - (d(b)?.T ?? Infinity));
  const s = result.summary, gains = rows.map((c) => -(d(c)?.T ?? 0)), max = Math.max(0, ...gains), unit = dpUnit(s.dp);
  return (
    <Tile span={7} spanXl={4} flush title="Fin type comparison" hint={HINT} className={stale ? 'alt-fins is-stale' : 'alt-fins'}>
      <Table variant="readout" aria-label="Each fin type against this design">
        <thead><tr><th scope="col">Fin type</th><th scope="col">Peak source</th><th scope="col">Δp</th><th scope="col">Mass</th></tr></thead>
        <tbody>
          <tr className="is-current">
            <th scope="row"><Name type={design.fin.type} name="Current design" sub={`${label(design.fin.type)}, ${sizes(design.fin)}`} /></th>
            <td>{fmt(s.Tpeak, 1)} °C</td><td>{dpText(s.dp)}</td><td>{fmt(result.mass * 1000, 0)} g</td>
          </tr>
          {!compare && <tr><th scope="row">…</th><td /><td /><td /></tr>}
          {rows.map((c) => {
            const x = d(c), T = s.Tpeak + (x?.T ?? 0), state = T > design.limit ? 'crit' : design.limit - T < 5 ? 'warn' : null;
            return (
              <tr key={c.type}>
                <th scope="row"><Name type={c.type} name={label(c.type)} sub={sizes(c.fin ?? finOfType(c.type, design.fin))} /></th>
                {x ? <>
                  <td>
                    <span className="sensitivity__gain">
                      {state && <Status state={state} size="sm" label={state === 'crit' ? 'over the limit' : 'near the limit'} />}
                      <span className="sensitivity__track" aria-hidden="true">{x.T < 0 && <span className="sensitivity__bar" style={{ width: `${(100 * -x.T) / max}%` }} />}</span>
                      {signed(x.T, 1, '°C')}
                    </span>
                  </td>
                  <td>{signed(dpOut(x.dp, s.dp), unit === 'kPa' ? 2 : 1, unit)}</td>
                  <td>{signed(x.mass * 1000, 0, 'g')}</td>
                </> : <td colSpan={3} className="sensitivity__none">{c.ok ? '…' : c.error.split(/[:.]/)[0]}</td>}
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Tile>
  );
}

// A type's icon, its name and a line under it: its sizes
function Name({ type, name, sub }) {
  return (
    <span className="alt-fins__name">
      <FinTypeIcon type={type} />
      <span><b>{name}</b><small>{sub}</small></span>
    </span>
  );
}
