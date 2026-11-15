// Which small change helps most: each setting moved 10% either way with the rest held (lib/thermal/sensitivity,
// solved in the worker on the coarse grid). Each row is the better way and what it costs, in order of how much it
// cools the hottest source, with its change in conductance per kilogram, W/(K·kg) (whether it cools for its weight);
// the table scrolls when its rows outrun its tile. Beside the table, the picked row's setting (the top row until one
// is picked) from half to double its value: the hottest source, the pressure drop, the mass and the conductance per
// kilogram, stacked on one x axis. Then the other fin types against this design (FinTypes).
import { useMemo } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { Note } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { STEP } from '../../lib/thermal/sensitivity.js';
import { useThermal } from '../../state/thermal.js';
import { flowIsSet } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpUnit } from './format.js';
import { Delta } from './Delta.jsx';
import { FinTypes } from './FinTypes.jsx';

const HINT = `One parameter at a time, ±${STEP * 100}% with the rest held; steady, coarse grid; ranked by the drop in peak source temperature. W/(K·kg): watts per kelvin of the hottest source's rise, per kilogram of sink; up means more cooling for the weight. Click a row to plot it from 0.5× to 2× its value.`;

const val = (v, unit) => `${+v.toPrecision(3)}${unit ? ` ${unit}` : ''}`;

const dpDelta = (x, at) => { const v = dpOut(x, at), u = dpUnit(at); return `${fmt(v, u === 'kPa' ? 2 : Math.abs(v) < 10 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} ${u}`; };
const gDelta = (kg) => `${fmt(kg * 1000, Math.abs(kg) < 0.01 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} g`;
const gkDelta = (v) => fmt(v, Math.abs(v) < 1 ? 2 : 1, true).replace(/^[+−]?0(\.0+)?$/, '0');

export function Sensitivity({ solve, design }) {
  const rows = solve.sensitivity, pick = useThermal((s) => s.sensPick), r = solve.result;
  // busy: the design's steady solve, or this table's, still to come
  const steady = solve.status !== 'error' && !solve.steady, stale = steady || solve.sensitivityId !== solve.id;
  const list = Array.isArray(rows) ? rows : null;
  const max = list ? Math.max(0, ...list.map((x) => (x.verdict === 'better' ? x.gain : 0))) : 0;
  // the row the curve is for: the one picked, else the top one
  const chosen = list ? (list.some((x) => x.path === pick) ? pick : list[0]?.path) : null;
  // the pressure drop: shown while the flow is set; on a fan or pump curve the temperatures already carry it
  const curve = solve.curve, dpShown = flowIsSet(design);
  return (
    <Section id="th-sensitivity" title="Sensitivity" hint={HINT}>
      <Bento>
        <Tile span={7} spanXl={5} flush className="sensitivity" busy={stale}>
          {rows?.error
            ? <p className="sensitivity__none">Couldn't move the settings: {rows.error}</p>
            : (
              <Table variant="readout" aria-label="Each setting moved either way">
                <thead><tr><th scope="col">Parameter</th><th scope="col">Step</th><th scope="col">ΔT peak source</th>{dpShown && <th scope="col">Δp</th>}<th scope="col">Δ mass</th><th scope="col">Δ W/(K·kg)</th></tr></thead>
                <tbody>
                  {!rows && <tr><th scope="row">…</th><td colSpan={dpShown ? 5 : 4} /></tr>}
                  {list?.map((x) => <Row key={x.path} r={x} on={x.path === chosen} max={max} dp={dpShown ? r.summary.dp : null} />)}
                </tbody>
              </Table>
            )}
        </Tile>
        {curve && !curve.error && <Curves curve={curve} design={design} busy={stale || curve.path !== chosen || solve.curveId !== solve.id} />}
        <FinTypes compare={solve.compare} busy={steady || solve.compareId !== solve.id} design={design} result={r} />
      </Bento>
    </Section>
  );
}

// One setting moved either way: the better way and what it costs. The whole row picks it for the curve; its name is
// the button for the keyboard (a click on it reaches the row). dp: the design's pressure drop, null to leave its column
// out.
function Row({ r, on, max, dp }) {
  const s = r.sides.find((x) => x.dir === r.better);
  return (
    <tr className={on ? 'is-current' : undefined} onClick={() => useThermal.getState().setSensPick(r.path)}>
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
            <Delta text={`${fmt(s.delta.Tpeak, 2, true)} °C`} v={s.delta.Tpeak} />
          </span>
        </td>
        {dp !== null && <td><Delta text={dpDelta(s.delta.dp, dp)} v={s.delta.dp} /></td>}
        <td><Delta text={gDelta(s.delta.mass)} v={s.delta.mass} /></td>
        <td><Delta text={gkDelta(s.delta.perMass)} v={s.delta.perMass} better={1} /></td>
      </> : <>
        <td>{val(r.value, r.unit)}</td>
        <td className="sensitivity__none">{r.verdict === 'best' ? 'Best as is' : 'At a limit'}</td>
        <td colSpan={dp !== null ? 3 : 2} />
      </>}
    </tr>
  );
}

// The curve's points as a line: from its first solved point to its last, a design that can't be solved between them a
// gap (NaN); and why it stops short of the range at either end, if a design there can't be solved.
function trimmed(points) {
  const a = points.findIndex((p) => !p.why), b = points.findLastIndex((p) => !p.why);
  return { line: points.slice(a, b + 1), below: a > 0 ? points[a - 1] : null, above: b < points.length - 1 ? points[b + 1] : null };
}

// The picked setting from half to double: the hottest source, the pressure drop, the mass and the conductance per
// kilogram on one x axis, this
// design a dot on each, the limit drawn when it is near the curve.
function Curves({ curve, design, busy }) {
  const C = usePalette();
  const { label, unit, value } = curve;
  const plots = useMemo(() => {
    const { line } = trimmed(curve.points);
    const at = (f) => line.map((p) => [p.value, p.why ? NaN : f(p)]);
    const own = line.find((p) => p.value === value);
    const mark = (f) => (own ? [{ x: value, y: f(own), color: C.accent }] : []);
    const ok = line.filter((p) => !p.why), T = ok.map((p) => p.Tpeak), lo = Math.min(...T), hi = Math.max(...T);
    const limitShown = design.limit <= hi + 0.5 * Math.max(hi - lo, 1);
    const top = Math.max(...ok.map((p) => p.dp)), du = dpUnit(top);
    const Tf = (p) => p.Tpeak, Pf = (p) => dpOut(p.dp, top), Mf = (p) => p.mass * 1000, Gf = (p) => p.perMass;
    return [
      { key: 'T', name: 'Peak source temperature', height: 110, plot: { dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1, series: [{ name: 'Peak source temperature', color: C['t-peak'], pts: at(Tf) }], marks: mark(Tf),
        limits: limitShown ? [{ y: design.limit, side: 'above', state: 'crit', label: `Limit ${design.limit} °C` }] : [] } },
      flowIsSet(design) && { key: 'P', name: 'Pressure drop', height: 80, plot: { dec: du === 'kPa' ? 2 : 1, sfx: ` ${du}`, yUnit: du, zero: true, minSpan: 1, series: [{ name: 'Pressure drop', color: C['t-fluid'], pts: at(Pf) }], marks: mark(Pf) } },
      { key: 'M', name: 'Mass', height: 80, plot: { dec: 0, sfx: ' g', yUnit: 'g', zero: true, minSpan: 1, series: [{ name: 'Mass', color: C['t-base'], pts: at(Mf) }], marks: mark(Mf) } },
      { key: 'G', name: 'Conductance per mass', height: 80, plot: { dec: 1, sfx: ' W/(K·kg)', yUnit: 'W/(K·kg)', minSpan: 0.5, series: [{ name: 'Conductance per mass', color: C['t-fin'], pts: at(Gf) }], marks: mark(Gf) } },
    ].filter(Boolean);
  }, [curve, value, design, C]);
  const { below, above } = trimmed(curve.points);
  const ends = [below, above].filter(Boolean).map((p) => `At ${val(p.value, unit)}, ${p.why}.`).join(' ');
  return (
    <Tile span={5} spanXl={3} className="sensitivity__curve" busy={busy}>
      <ChartStack plots={plots} label={`The hottest source, pressure drop, mass and conductance per mass against ${label.toLowerCase()}`} xLabel={label} xUnit={unit} />
      {ends && <Note>{ends}</Note>}
    </Tile>
  );
}
