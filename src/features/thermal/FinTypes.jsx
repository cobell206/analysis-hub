// Would another kind of fin do better here? This design first, as the headline numbers have it, then each other fin
// type at its default sizes on the same base, flow and load, as the change from this design (all solved steady on
// the coarse grid in the worker, so the changes compare like for like), best first, with each one's conductance per
// kilogram. Clicking a row switches the design to that type at those sizes; until the next switch, the fins it
// replaced are a click away (the tile's Back button).
import { Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { FIN_DEFAULTS, FIN_TYPES, finOfType, flowIsSet } from '../../lib/thermal/design.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpText, dpUnit } from './format.js';
import { FinTypeIcon } from './FinTypeIcon.jsx';
import { Delta } from './Delta.jsx';

const HINT = 'Other fin types at their default dimensions on the same base, flow and load, as changes from the current design. W/(K·kg): watts per kelvin of the hottest source\'s rise, per kilogram of sink (1 / (thermal resistance × mass)); higher gets more cooling from each gram. Click a row to switch the design to that fin type.';
const label = (type) => FIN_TYPES.find((t) => t.value === type).label;
// its sizes in a few words
const sizes = (f) => (f.type.startsWith('pin') ? `${f.nx} × ${f.ny} pins, ${f.D} mm` : `${f.N} fins × ${f.t} mm${f.type === 'strip' ? `, ${f.Ls} mm strips` : ''}`) + `, ${f.H} mm tall`;
const signed = (v, dec, unit) => `${fmt(v, dec, true).replace(/^[+−]?0(\.0+)?$/, '0')} ${unit}`;
const same = (a, b) => Object.keys(b).every((k) => a[k] === b[k]);
const perMass = (q) => 1 / (q.Rth * q.mass);

export function FinTypes({ compare, busy, design, result }) {
  const before = useThermal((s) => s.finBefore), st = useThermal.getState();
  const now = compare?.find((c) => c.current);
  // the other types, and this one at its defaults when the design's sizes differ from them
  const rows = (compare || []).filter((c) => !c.current && (c.type !== design.fin.type || !same(design.fin, FIN_DEFAULTS[c.type])));
  const d = (c) => (now?.ok && c.ok ? { T: c.Tpeak - now.Tpeak, dp: c.dp - now.dp, mass: c.mass - now.mass, G: perMass(c) / perMass(now) } : null);
  rows.sort((a, b) => (d(a)?.T ?? Infinity) - (d(b)?.T ?? Infinity));
  const s = result.summary, gains = rows.map((c) => -(d(c)?.T ?? 0)), max = Math.max(0, ...gains), unit = dpUnit(s.dp);
  const G = 1 / (s.Rth * result.mass), dpShown = flowIsSet(design);
  const back = before && !same(design.fin, before) && (
    <Button size="sm" icon="undo" title={`Back to ${label(before.type).toLowerCase()}, ${sizes(before)}`} onClick={st.restoreFin}>Back to {label(before.type).toLowerCase()}</Button>
  );
  return (
    <Tile span={7} spanXl={4} flush title="Fin type comparison" hint={HINT} actions={back} className="alt-fins" busy={busy}>
      <Table variant="readout" aria-label="Each fin type against this design">
        <thead><tr><th scope="col">Fin type</th><th scope="col">Peak source</th>{dpShown && <th scope="col">Δp</th>}<th scope="col">Mass</th><th scope="col">W/(K·kg)</th></tr></thead>
        <tbody>
          <tr className="is-current">
            <th scope="row"><Name type={design.fin.type} name="Current design" sub={`${label(design.fin.type)}, ${sizes(design.fin)}`} /></th>
            <td>{fmt(s.Tpeak, 1)} °C</td>{dpShown && <td>{dpText(s.dp)}</td>}<td>{fmt(result.mass * 1000, 0)} g</td><td>{fmt(G, 1)}</td>
          </tr>
          {!compare && <tr><th scope="row">…</th><td colSpan={dpShown ? 4 : 3} /></tr>}
          {rows.map((c) => {
            const x = d(c), T = s.Tpeak + (x?.T ?? 0), state = T > design.limit ? 'crit' : design.limit - T < 5 ? 'warn' : null;
            const fin = c.fin ?? finOfType(c.type, design.fin), use = () => st.setFinType(c.type, true);
            return (
              <tr key={c.type} className="alt-fins__row" onClick={use}>
                <th scope="row">
                  <Name type={c.type} name={<button type="button" className="sensitivity__pick" title={`Switch to ${label(c.type).toLowerCase()}, ${sizes(fin)}`}>{label(c.type)}</button>} sub={sizes(fin)} />
                </th>
                {x ? <>
                  <td>
                    <span className="sensitivity__gain">
                      {state && <Status state={state} size="sm" label={state === 'crit' ? 'over the limit' : 'near the limit'} />}
                      <span className="sensitivity__track" aria-hidden="true">{x.T < 0 && <span className="sensitivity__bar" style={{ width: `${(100 * -x.T) / max}%` }} />}</span>
                      <Delta text={signed(x.T, 1, '°C')} v={x.T} />
                    </span>
                  </td>
                  {dpShown && <td><Delta text={signed(dpOut(x.dp, s.dp), unit === 'kPa' ? 2 : 1, unit)} v={x.dp} /></td>}
                  <td><Delta text={signed(x.mass * 1000, 0, 'g')} v={x.mass} /></td>
                  <td><span className={x.G > 1.005 ? 'delta delta--better' : x.G < 0.995 ? 'delta delta--worse' : undefined}>{fmt(G * x.G, 1)}</span></td>
                </> : <td colSpan={dpShown ? 4 : 3} className="sensitivity__none">{c.ok ? '…' : c.error.split(/[:.]/)[0]}</td>}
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
