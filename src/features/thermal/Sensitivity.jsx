// Which small change helps most: each setting moved 10% either way with the rest held (lib/thermal/sensitivity,
// solved in the worker on the coarse grid). Each row is the better way and what it costs, in order of how much it
// cools the hottest source. Under it, the picked row's setting (the top row until one is picked) from half to double
// its value: the hottest source, the pressure drop and the mass, on one x axis with a shared crosshair.
import { useMemo, useState } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { Note } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { STEP } from '../../lib/thermal/sensitivity.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpUnit } from './format.js';

const HINT = `Each setting moved ${STEP * 100}% either way with the rest held, solved steady on the coarse grid. A row shows the better way and what it costs; the rows are in order of how much it cools the hottest source. Pick a row to see that setting over a wider range in the charts under the table.`;

const val = (v, unit) => `${+v.toPrecision(3)}${unit ? ` ${unit}` : ''}`;
// a change: signed, or a muted 0 when it doesn't move
const Delta = ({ text }) => (/^[+−]/.test(text) ? text : <span className="sensitivity__zero">{text}</span>);
const dpDelta = (x, at) => { const v = dpOut(x, at), u = dpUnit(at); return `${fmt(v, u === 'kPa' ? 2 : Math.abs(v) < 10 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} ${u}`; };
const gDelta = (kg) => `${fmt(kg * 1000, Math.abs(kg) < 0.01 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} g`;

export function Sensitivity({ solve, design }) {
  const rows = solve.sensitivity, pick = useThermal((s) => s.sensPick), dp = solve.result.summary.dp;
  const stale = solve.sensitivityId !== solve.id;
  const max = Array.isArray(rows) ? Math.max(0, ...rows.map((r) => (r.verdict === 'better' ? r.gain : 0))) : 0;
  // the row the curve is for: the one picked, else the top one
  const chosen = Array.isArray(rows) ? (rows.some((r) => r.path === pick) ? pick : rows[0]?.path) : null;
  const curve = solve.curve;
  return (
    <Section id="th-sensitivity" title="Sensitivity" hint={HINT} className={stale ? 'is-stale' : undefined}>
      <Bento>
        <Tile flush>
          {rows?.error
            ? <p className="sensitivity__none">Couldn't move the settings: {rows.error}</p>
            : (
              <Table variant="readout" aria-label="Each setting moved either way">
                <thead><tr><th scope="col">Setting</th><th scope="col">Change</th><th scope="col">Hottest source</th><th scope="col">Pressure drop</th><th scope="col">Mass</th></tr></thead>
                <tbody>
                  {!rows && <tr><th scope="row">…</th><td /><td /><td /><td /></tr>}
                  {rows?.map((r) => {
                    const s = r.sides.find((x) => x.dir === r.better), on = r.path === chosen;
                    // the whole row picks it; its name is the button for the keyboard (a click on it reaches the row)
                    return (
                      <tr key={r.path} className={on ? 'is-current' : undefined} onClick={() => useThermal.getState().setSensPick(r.path)}>
                        <th scope="row"><button type="button" className="sensitivity__pick" aria-pressed={on}>{r.label}</button></th>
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
        {curve && !curve.error && <Curves curve={curve} design={design} stale={stale || curve.path !== chosen || solve.curveId !== solve.id} />}
      </Bento>
    </Section>
  );
}

// The curve's points as a line: from its first solved point to its last, a design that can't be solved between them a
// gap (NaN); and why it stops short of the range at either end, if a design there can't be solved.
function trimmed(points) {
  const a = points.findIndex((p) => !p.why), b = points.findLastIndex((p) => !p.why);
  return { line: points.slice(a, b + 1), below: a > 0 ? points[a - 1] : null, above: b < points.length - 1 ? points[b + 1] : null };
}

function Curves({ curve, design, stale }) {
  const C = usePalette();
  const [hoverX, setHoverX] = useState(null);
  const { label, unit, value } = curve;
  const plots = useMemo(() => {
    const { line } = trimmed(curve.points);
    const at = (f) => line.map((p) => [p.value, p.why ? NaN : f(p)]);
    const own = line.find((p) => p.value === value);
    const mark = (f) => (own ? [{ x: value, y: f(own), color: C.accent }] : []);
    const T = line.filter((p) => !p.why).map((p) => p.Tpeak), lo = Math.min(...T), hi = Math.max(...T);
    // the limit, when it is near enough to draw without flattening the curve
    const limitShown = design.limit <= hi + 0.5 * Math.max(hi - lo, 1);
    const top = Math.max(...line.filter((p) => !p.why).map((p) => p.dp)), du = dpUnit(top);
    const Tf = (p) => p.Tpeak, Pf = (p) => dpOut(p.dp, top), Mf = (p) => p.mass * 1000;
    return {
      limitShown,
      T: {
        dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1, series: [{ name: 'Hottest source', color: C['t-peak'], pts: at(Tf) }], marks: mark(Tf),
        limits: limitShown ? [{ y: design.limit, side: 'above', state: 'crit', label: `Limit ${design.limit} °C` }] : [],
      },
      P: { dec: du === 'kPa' ? 2 : 1, sfx: ` ${du}`, yUnit: du, zero: true, minSpan: 1, series: [{ name: 'Pressure drop', color: C['t-fluid'], pts: at(Pf) }], marks: mark(Pf) },
      M: { dec: 0, sfx: ' g', yUnit: 'g', zero: true, minSpan: 1, series: [{ name: 'Mass', color: C['t-base'], pts: at(Mf) }], marks: mark(Mf) },
    };
  }, [curve, value, design.limit, C]);
  const { below, above } = trimmed(curve.points);
  const ends = [below, above].filter(Boolean).map((p) => `At ${val(p.value, unit)}, ${p.why}.`).join(' ');
  const share = { hoverX, onHoverX: setHoverX, xLabel: label, xUnit: unit };
  return <>
    <Tile span={6} className={stale ? 'sensitivity__curve is-stale' : 'sensitivity__curve'} title="Hottest source"
      unit={plots.limitShown ? undefined : `${design.limit} °C limit is above the scale`}
      hint={`${label} from half to double this design's value (the dot), the rest held, solved steady on the coarse grid.`}>
      <Chart plot={plots.T} label={`The hottest source against ${label.toLowerCase()}`} height={190} {...share} />
      {ends && <Note>{ends}</Note>}
    </Tile>
    <Tile span={3} spanMd={6} className={stale ? 'sensitivity__curve is-stale' : 'sensitivity__curve'} title="Pressure drop">
      <Chart plot={plots.P} label={`The pressure drop against ${label.toLowerCase()}`} height={190} {...share} />
    </Tile>
    <Tile span={3} spanMd={6} className={stale ? 'sensitivity__curve is-stale' : 'sensitivity__curve'} title="Mass">
      <Chart plot={plots.M} label={`The mass against ${label.toLowerCase()}`} height={190} {...share} />
    </Tile>
  </>;
}
