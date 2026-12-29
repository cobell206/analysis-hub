// Would another kind of fin do better here? This design first, as the headline numbers have it, then each other fin
// type at its default sizes on the same base, flow and load, as the change from this design (all solved steady on
// the coarse grid in the worker, so the changes compare like for like), best first, with each one's conductance per
// kilogram. Clicking a row switches the design to that type at those sizes; until the next switch, the fins it
// replaced are a click away (the tile's Back button).
import { Tile } from '../../components/layout/Bento.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Ph, Status } from '../../components/ui/display.jsx';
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

// Both the picture buttons and the table switch to default sizes and share one undo.
function useFinBack(fin) {
  const before = useThermal((s) => s.finBefore), restore = useThermal((s) => s.restoreFin);
  return before && !same(fin, before) && (
    <Button size="sm" icon="undo" title={`Back to ${label(before.type).toLowerCase()}, ${sizes(before)}`} onClick={restore}>Back to {label(before.type).toLowerCase()}</Button>
  );
}

const pictures = {
  plate: new URL('../../assets/m-fin0-420.webp', import.meta.url).href,
  strip: new URL('../../assets/m-fin1-420.webp', import.meta.url).href,
  'pin-inline': new URL('../../assets/m-fin2-420.webp', import.meta.url).href,
  'pin-staggered': new URL('../../assets/m-fin3-420.webp', import.meta.url).href,
};
const PICK_HINT = 'Peak source temperature for the current design and coarse estimates for the other types at default sizes. Choosing another type applies those sizes. The pictures illustrate fin shapes. Their colours do not show calculated temperatures.';

export function FinPicker({ solve, design, state }) {
  const setFinType = useThermal((s) => s.setFinType);
  const { fin } = design;
  // A switch marks the new type immediately. Never label it with the last design's temperature or the coarse result
  // for this type at its default sizes. An edit within the same type keeps the last numbers, dimmed, like the other tiles.
  const last = solve.resultDesign, fresh = last === design, sameType = last?.fin.type === fin.type;
  const result = fresh || sameType ? solve.result : null;
  const compare = result && (fresh ? solve.compareId === solve.id : sameType) ? solve.compare : null;
  const tileState = state === 'held' || state === 'empty' ? 'empty' : compare ? (state === 'stale' ? 'stale' : undefined) : 'loading';
  const options = FIN_TYPES.map(({ value, short }) => {
    const selected = value === fin.type;
    const row = compare?.find((c) => !c.current && c.type === value);
    const peak = selected ? result?.summary.Tpeak : row?.ok ? row.Tpeak : null;
    return {
      value, title: selected ? sizes(fin) : row?.error ?? sizes(finOfType(value, fin)),
      label: <>
        <img src={pictures[value]} alt="" />
        <b>{short}</b>
        {Number.isFinite(peak) ? <span><span className="visually-hidden">Peak source temperature </span>{fmt(peak, 1)} °C</span> : <Ph n={7} />}
      </>,
    };
  });
  return (
    <Tile span={4} spanMd={6} className="fin-picker" title="Fin type" hint={PICK_HINT} actions={useFinBack(fin)}
      state={tileState}>
      <Segmented className="fin-picker__choices" label="Fin type" value={fin.type} options={options}
        onChange={(type) => { if (type !== fin.type) setFinType(type, true); }} />
    </Tile>
  );
}

export function FinTypes({ solve, design, state }) {
  const st = useThermal.getState();
  const { compare, result, compareBase } = solve;
  const now = compare?.find((c) => c.current), byType = new Map(compare?.filter((c) => !c.current).map((c) => [c.type, c]));
  // the other types, and this one at its defaults when the design's sizes differ from them
  const rows = FIN_TYPES.filter(({ value }) => value !== design.fin.type || !same(design.fin, FIN_DEFAULTS[value])).map(({ value: type }) => {
    const c = byType.get(type);
    const delta = now?.ok && c?.ok ? { T: c.Tpeak - now.Tpeak, dp: c.dp - now.dp, mass: c.mass - now.mass, G: perMass(c) / perMass(now) } : null;
    return { type, delta, error: c?.error };
  });
  rows.sort((a, b) => (a.delta?.T ?? Infinity) - (b.delta?.T ?? Infinity));
  const s = result?.summary, max = Math.max(0, ...rows.map(({ delta }) => -(delta?.T ?? 0)));
  const own = s && { ...s, mass: result.mass, limit: solve.resultDesign?.limit ?? design.limit };
  const baseline = compareBase ?? own, at = baseline?.dp, unit = dpUnit(at);
  const dpShown = flowIsSet(design);
  // (held: the design cannot be solved, so the last comparison stays dimmed and none is on its way)
  const tileState = state === 'held' ? (compare ? 'held' : 'empty')
    : state === 'stale' || (compare && solve.compareId !== solve.id) ? 'stale' : compare ? undefined : state === 'empty' ? 'empty' : 'loading';
  return (
    <Tile flush title="Fin type comparison" hint={HINT} actions={useFinBack(design.fin)} className="alt-fins" state={tileState}>
      <Table variant="readout" aria-label="Each fin type against this design">
        <thead><tr><th scope="col">Fin type</th><th scope="col">Peak source</th>{dpShown && <th scope="col">Δp</th>}<th scope="col">Mass</th><th scope="col">W/(K·kg)</th></tr></thead>
        <tbody>
          <tr className="is-current">
            <th scope="row"><Name type={design.fin.type} name="Current design" sub={`${label(design.fin.type)}, ${sizes(design.fin)}`} /></th>
            {/* the design the rows below were compared against: the last one's until this design's comparison arrives */}
            <td>{baseline ? `${fmt(baseline.Tpeak, 1)} °C` : <Ph />}</td>{dpShown && <td>{baseline ? dpText(baseline.dp) : <Ph />}</td>}
            <td>{baseline ? `${fmt(baseline.mass * 1000, 0)} g` : <Ph />}</td><td>{baseline ? fmt(perMass(baseline), 1) : <Ph />}</td>
          </tr>
          {rows.map(({ type, delta: x, error }) => {
            const margin = baseline?.limit - baseline?.Tpeak - (x?.T ?? 0);
            const limitState = margin < 0 ? 'crit' : margin < 5 ? 'warn' : null;
            const fin = finOfType(type, design.fin), use = () => st.setFinType(type, true);
            return (
              <tr key={type} className="alt-fins__row" onClick={use}>
                <th scope="row">
                  <Name type={type} name={<button type="button" className="sensitivity__pick" title={`Switch to ${label(type).toLowerCase()}, ${sizes(fin)}`}>{label(type)}</button>} sub={sizes(fin)} />
                </th>
                {x ? <>
                  <td>
                    <span className="sensitivity__gain">
                      {limitState && <Status state={limitState} size="sm" label={limitState === 'crit' ? 'over the limit' : 'near the limit'} />}
                      <span className="sensitivity__track" aria-hidden="true">{x.T < 0 && <span className="sensitivity__bar" style={{ width: `${(100 * -x.T) / max}%` }} />}</span>
                      <Delta text={signed(x.T, 1, '°C')} v={x.T} />
                    </span>
                  </td>
                  {dpShown && <td><Delta text={signed(dpOut(x.dp, at), unit === 'kPa' ? 2 : 1, unit)} v={x.dp} /></td>}
                  <td><Delta text={signed(x.mass * 1000, 0, 'g')} v={x.mass} /></td>
                  <td><span className={x.G > 1.005 ? 'delta delta--better' : x.G < 0.995 ? 'delta delta--worse' : undefined}>{fmt(x.G * perMass(baseline), 1)}</span></td>
                </> : error ? <td colSpan={dpShown ? 4 : 3} className="sensitivity__none">{error}</td> : <>
                  <td><Ph /></td>{dpShown && <td><Ph /></td>}<td><Ph /></td><td><Ph /></td>
                </>}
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
