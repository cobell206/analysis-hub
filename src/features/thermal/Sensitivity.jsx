// Which small change helps most: each setting moved 10% either way with the rest held (lib/thermal/sensitivity,
// solved in the worker on the coarse grid). Each row is the better way and what it costs, in order of how much it
// cools the hottest source.
import { Section, Tile } from '../../components/layout/Bento.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { STEP } from '../../lib/thermal/sensitivity.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpUnit } from './format.js';

const HINT = `Each setting moved ${STEP * 100}% either way with the rest held, solved steady on the coarse grid. A row shows the better way and what it costs; the rows are in order of how much it cools the hottest source.`;

const val = (v, unit) => `${+v.toPrecision(3)}${unit ? ` ${unit}` : ''}`;
// a change: signed, or a muted 0 when it doesn't move
const Delta = ({ text }) => (/^[+−]/.test(text) ? text : <span className="sensitivity__zero">{text}</span>);
const dpDelta = (x, at) => { const v = dpOut(x, at), u = dpUnit(at); return `${fmt(v, u === 'kPa' ? 2 : Math.abs(v) < 10 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} ${u}`; };
const gDelta = (kg) => `${fmt(kg * 1000, Math.abs(kg) < 0.01 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} g`;

export function Sensitivity({ rows, stale, dp }) {
  const max = Array.isArray(rows) ? Math.max(0, ...rows.map((r) => (r.verdict === 'better' ? r.gain : 0))) : 0;
  return (
    <Section id="th-sensitivity" title="Sensitivity" hint={HINT} className={stale ? 'is-stale' : undefined}>
      <Tile flush>
        {rows?.error
          ? <p className="sensitivity__none">Couldn't move the settings: {rows.error}</p>
          : (
            <Table variant="readout" aria-label="Each setting moved either way">
              <thead><tr><th scope="col">Setting</th><th scope="col">Change</th><th scope="col">Hottest source</th><th scope="col">Pressure drop</th><th scope="col">Mass</th></tr></thead>
              <tbody>
                {!rows && <tr><th scope="row">…</th><td /><td /><td /><td /></tr>}
                {rows?.map((r) => {
                  const s = r.sides.find((x) => x.dir === r.better);
                  return (
                    <tr key={r.path}>
                      <th scope="row">{r.label}</th>
                      {s ? <>
                        <td>
                          <span className="sensitivity__change">
                            <Icon name={s.dir > 0 ? 'arrowUp' : 'arrowDown'} className="sensitivity__dir" />
                            <span className="visually-hidden">{s.dir > 0 ? 'raise' : 'lower'}</span>
                            {+r.value.toPrecision(3)} → {val(s.value, r.unit)}
                          </span>
                        </td>
                        <td>
                          <span className="sensitivity__gain">
                            <span className="sensitivity__track" aria-hidden="true"><span className="sensitivity__bar" style={{ width: `${(100 * r.gain) / max}%` }} /></span>
                            {fmt(s.delta.Tpeak, 2, true)} °C
                          </span>
                        </td>
                        <td><Delta text={dpDelta(s.delta.dp, dp)} /></td>
                        <td><Delta text={gDelta(s.delta.mass)} /></td>
                      </> : <>
                        <td>{val(r.value, r.unit)}</td>
                        <td className="sensitivity__none">{r.verdict === 'best' ? 'Best as is' : 'At a limit'}</td>
                        <td /><td />
                      </>}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
      </Tile>
    </Section>
  );
}
