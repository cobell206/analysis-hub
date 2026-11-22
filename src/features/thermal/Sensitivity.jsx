// Which small change helps most: each setting moved 10% either way with the rest held (lib/thermal/sensitivity,
// solved in the worker on the coarse grid). Each row is the better way and what it costs, in order of how much it
// cools the hottest source, with its change in conductance per kilogram, W/(K·kg) (whether it cools for its weight);
// the table scrolls when its rows outrun its tile. Beside the table, the picked row's setting (the top row until one
// is picked) from half to double its value: the hottest source, the pressure drop, the mass and the conductance per
// kilogram, stacked on one x axis. (The other fin types against this design are a section of their own: FinTypes.)
import { useMemo } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { Note, Ph } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { STEP, tweakable } from '../../lib/thermal/sensitivity.js';
import { useThermal } from '../../state/thermal.js';
import { flowIsSet } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpOut, dpUnit } from './format.js';
import { Delta } from './Delta.jsx';

const HINT = `One parameter at a time, ±${STEP * 100}% with the rest held; steady, coarse grid; ranked by the drop in peak source temperature. W/(K·kg): watts per kelvin of the hottest source's rise, per kilogram of sink; up means more cooling for the weight. Click a row to plot it from 0.5× to 2× its value.`;

const val = (v, unit) => `${+v.toPrecision(3)}${unit ? ` ${unit}` : ''}`;

const dpDelta = (x, at) => { const v = dpOut(x, at), u = dpUnit(at); return `${fmt(v, u === 'kPa' ? 2 : Math.abs(v) < 10 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} ${u}`; };
const gDelta = (kg) => `${fmt(kg * 1000, Math.abs(kg) < 0.01 ? 1 : 0, true).replace(/^0(\.0+)?$/, '0')} g`;
const gkDelta = (v) => fmt(v, Math.abs(v) < 1 ? 2 : 1, true).replace(/^[+−]?0(\.0+)?$/, '0');

export function Sensitivity({ solve, design, state }) {
  const { id } = solve, pick = useThermal((s) => s.sensPick);
  // A reply that failed has nothing to show for this design, and nothing more is on its way: the rows and the axes
  // stay, empty, with its error text, whatever an earlier design's reply left behind.
  const tableError = !state && solve.sensitivityError?.id === id ? solve.sensitivityError?.text : null;
  const sensitivity = tableError ? null : solve.sensitivity;
  // The worker ranks these same tweak paths. Keep the rank of any results on screen and fill the rest from the plan.
  const plan = tweakable(design), known = new Set(plan.map(([path]) => path));
  const ranked = (sensitivity ?? []).filter(({ path }) => known.has(path));
  const answered = new Set(ranked.map(({ path }) => path));
  const rows = [...ranked, ...plan.filter(([path]) => !answered.has(path)).map(([path, label, unit]) => ({ path, label, unit }))];
  const max = Math.max(0, ...ranked.map((x) => (x.verdict === 'better' ? x.gain : 0)));
  const chosen = rows.find(({ path }) => path === pick) ?? rows[0];
  const current = !state && solve.sensitivityId === id;
  const curveError = !state && solve.curveError?.id === id && solve.curveError?.path === chosen?.path ? solve.curveError.text : null;
  const curve = tableError || curveError ? null : solve.curve;
  // (held: the design cannot be solved, so the last rows and curve stay dimmed and none are on their way)
  const kept = state === 'held' ? 'held' : 'stale', idle = state === 'empty' || state === 'held';
  const tableState = sensitivity ? (current ? undefined : kept) : idle || tableError ? 'empty' : 'loading';
  const curveState = curve ? (current && curve.path === chosen?.path && solve.curveId === id ? undefined : kept) : idle || tableError || curveError ? 'empty' : 'loading';
  // the pressure drop: shown while the flow is set; on a fan or pump curve the temperatures already carry it
  const dpShown = flowIsSet(design);
  const { line, below, above } = useMemo(() => trimmed(curve?.points ?? []), [curve]);
  const ends = [below, above].filter(Boolean);
  return (
    <Section id="th-sensitivity" title="Sensitivity" hint={HINT}>
      <Bento>
        <Tile span={8} flush className="sensitivity" state={tableState} style={{ '--tweak-rows': plan.length }}>
          <div className="table-wrap">
            {(tableError || curveError) && <Note className="sensitivity__notice">{tableError || curveError}</Note>}
            <Table variant="readout" wrap={false} aria-label="Each setting moved either way">
              <thead><tr><th scope="col">Parameter</th><th scope="col">Step</th><th scope="col">ΔT peak source</th>{dpShown && <th scope="col">Δp</th>}<th scope="col">Δ mass</th><th scope="col">Δ W/(K·kg)</th></tr></thead>
              <tbody>
                {rows.map((row) => <Row key={row.path} r={row} on={row.path === chosen?.path} max={max} dp={dpShown ? solve.sensitivityDp ?? 0 : null} />)}
              </tbody>
            </Table>
            {!curveState && ends.map(({ value, why }) => <Note key={value} className="sensitivity__notice">{val(value, curve.unit)} · {why}</Note>)}
          </div>
        </Tile>
        <Curves line={line} parameter={curve ?? chosen} dpShown={dpShown} limit={solve.curveLimit ?? design.limit} state={curveState} />
      </Bento>
    </Section>
  );
}

// One setting moved either way: the better way and what it costs. The whole row picks it for the curve; its name is
// the button for the keyboard (a click on it reaches the row). dp: the design's pressure drop, null to leave its column
// out.
function Row({ r, on, max, dp }) {
  const s = r.sides?.find((x) => x.dir === r.better);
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
      </> : r.sides ? <>
        <td>{val(r.value, r.unit)}</td>
        <td className="sensitivity__none">{r.verdict === 'best' ? 'Best as is' : 'At a limit'}</td>
        <td colSpan={dp !== null ? 3 : 2} />
      </> : <>
        <td><Ph /></td><td><Ph /></td>{dp !== null && <td><Ph /></td>}<td><Ph /></td><td><Ph /></td>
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
// kilogram on one x axis, with this design a dot on each and the limit drawn when it is near the curve.
function Curves({ line, parameter, dpShown, limit, state }) {
  const C = usePalette();
  const { label, unit, value } = parameter ?? {};
  const plots = useMemo(() => {
    const at = (f) => line.map((p) => [p.value, p.why ? NaN : f(p)]);
    const own = line.find((p) => p.value === value);
    const mark = (f) => (own ? [{ x: value, y: f(own), color: C.accent }] : []);
    const ok = line.filter((p) => !p.why), T = ok.map((p) => p.Tpeak), lo = Math.min(...T), hi = Math.max(...T);
    const limitShown = ok.length && limit <= hi + 0.5 * Math.max(hi - lo, 1);
    const top = Math.max(0, ...ok.map((p) => p.dp)), du = dpUnit(top);
    const Tf = (p) => p.Tpeak, Pf = (p) => dpOut(p.dp, top), Mf = (p) => p.mass * 1000, Gf = (p) => p.perMass;
    return [
      { key: 'T', name: 'Peak source temperature', height: 110, plot: { dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 1, series: [{ name: 'Peak source temperature', color: C['t-peak'], pts: at(Tf) }], marks: mark(Tf),
        limits: limitShown ? [{ y: limit, side: 'above', state: 'crit', label: `Limit ${limit} °C` }] : [] } },
      dpShown && { key: 'P', name: 'Pressure drop', height: 80, plot: { dec: du === 'kPa' ? 2 : 1, sfx: ` ${du}`, yUnit: du, zero: true, minSpan: 1, series: [{ name: 'Pressure drop', color: C['t-fluid'], pts: at(Pf) }], marks: mark(Pf) } },
      { key: 'M', name: 'Mass', height: 80, plot: { dec: 0, sfx: ' g', yUnit: 'g', zero: true, minSpan: 1, series: [{ name: 'Mass', color: C['t-base'], pts: at(Mf) }], marks: mark(Mf) } },
      { key: 'G', name: 'Conductance per mass', height: 80, plot: { dec: 1, sfx: ' W/(K·kg)', yUnit: 'W/(K·kg)', minSpan: 0.5, series: [{ name: 'Conductance per mass', color: C['t-fin'], pts: at(Gf) }], marks: mark(Gf) } },
    ].filter(Boolean);
  }, [line, value, dpShown, limit, C]);
  return (
    <Tile span={4} className="sensitivity__curve" state={state}>
      <ChartStack plots={plots} label="Sensitivity curves" xLabel={label} xUnit={unit} />
    </Tile>
  );
}
