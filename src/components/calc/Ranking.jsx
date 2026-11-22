// An optimization shown as a ranking, as every page shows one: candidates (the standard sections of a catalog, the
// single changes that can be made to a joint, the heat sink optimizer's best design and those that tie with it) tried
// on the design and ranked by an objective. The best few that meet the design's criteria,
// then the nearest few that don't with what each breaks; the design in use marked in the list, or on a row of its
// own when it isn't one of the catalog's; a bar beside each row's value of the objective, to the scale of the
// largest shown; Use puts a candidate in the design.
//   title, unit (the criteria, as words), hint       the tile's
//   pickers   [{ label, value, onChange, options }]: what is ranked by, and which of the catalog (segmented controls)
//   nameLabel the first column's heading: what a candidate is ("Section", "Change")
//   columns   [{ key, label, text: (row) => what the cell says, fails: the criterion whose failure the cell marks }]
//   bar       { key, value: (row) => number }: the column the bars are in ('name': the first) and each row's size;
//             none: no bars (values too alike for a bar to tell apart)
//   passing, failing   the rows, best first (lib/optimize/rank): { name, fails: [criteria], … }; current: the design's
//             own row, shown on top whenever inUse (the name of the row in use) is none of those shown
//   firstTag  what the best row is ("lightest"); none: what to say when nothing passes
//   onUse     (row) => puts it in the design
//   shown     how many of each to show: { passing, failing }
//   busy      the ranking is being worked out again (as a Tile's)
//   state     an empty ranking keeps its controls and table headings; without onUse, a candidate cannot be applied
//   children  what goes between the tile's head and the table (a search's settings, its progress); no passing
//             (null): no table yet, children alone
import { Bento, Tile } from '../layout/Bento.jsx';
import { Button } from '../ui/Button.jsx';
import { Ph, Status } from '../ui/display.jsx';
import { Segmented } from '../ui/Segmented.jsx';
import { Table } from '../ui/Table.jsx';

export function Ranking({ title, unit, hint, pickers = [], nameLabel, columns, bar, passing, failing = [], current, inUse, firstTag, none, onUse, shown = { passing: 6, failing: 3 }, busy, state, children }) {
  const empty = state === 'empty';
  const pass = (passing || []).slice(0, shown.passing), fail = failing.slice(0, shown.failing);
  // the design's own row, whenever the one in use isn't among those shown (not the catalog's, past the few shown, or
  // of a series not picked)
  const own = current && !(inUse && [...pass, ...fail].some((r) => r.name === inUse)) ? [{ ...current, name: inUse ?? current.name }] : [];
  const most = bar ? Math.max(...[...pass, ...fail, ...own].map(bar.value), 1e-300) : 1;
  const withBar = (r, key, content) => (!bar || key !== bar.key ? content : (
    <span className="ranking__value">
      <span className="ranking__track" aria-hidden="true"><span className="ranking__bar" style={{ width: `${(100 * bar.value(r)) / most}%` }} /></span>
      {content}
    </span>
  ));
  const line = (r, { tag, use, key }) => (
    <tr key={key} className={use ? undefined : 'is-current'}>
      <th scope="row">{withBar(r, 'name', <span>{r.name}{tag && <span className="ranking__tag">{tag}</span>}</span>)}</th>
      {columns.map((c) => (
        <td key={c.key} className="num">{withBar(r, c.key, <span>{c.fails && r.fails.includes(c.fails) && <Status state="crit" size="sm" label="Not adequate" />}{c.text(r)}</span>)}</td>
      ))}
      <td className="ranking__use">{use && <Button size="sm" disabled={!onUse} onClick={() => onUse?.(r)}>Use</Button>}</td>
    </tr>
  );
  const rows = (list, first) => list.map((r, i) => line(r, { key: r.name, tag: r.name === inUse ? 'in use' : first && i === 0 ? firstTag : null, use: r.name !== inUse }));
  const span = columns.length + 2;
  return (
    <Bento>
      <Tile className="ranking" title={title} unit={unit} hint={hint} busy={busy} state={state}
        actions={pickers.length > 0 && <div className="ranking__pickers">{pickers.map((p) => <Segmented key={p.label} label={p.label} value={p.value} onChange={p.onChange} options={p.options} />)}</div>}>
        {children}
        {(passing || empty) && <Table className="ranking__table">
          <thead><tr><th>{nameLabel}</th>{columns.map((c) => <th key={c.key} className="num">{c.label}</th>)}<th /></tr></thead>
          <tbody>
            {own.map((r) => line(r, { key: 'current', use: false, tag: inUse ? 'in use' : null }))}
            {rows(pass, true)}
            {empty ? <tr><th scope="row"><Ph /></th>{columns.map((c) => <td key={c.key} className="num"><Ph /></td>)}<td /></tr>
              : !pass.length && <tr><td colSpan={span} className="ranking__none">{none}</td></tr>}
          </tbody>
          {fail.length > 0 && <tbody className="ranking__failing">
            <tr><th colSpan={span} scope="rowgroup">Not adequate</th></tr>
            {rows(fail, false)}
          </tbody>}
        </Table>}
      </Tile>
    </Bento>
  );
}
