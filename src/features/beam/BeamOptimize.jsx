// The best standard section for this beam (lib/beam/optimize): the catalog ranked by an objective (mass, deflection
// for the mass, or outer bounds) under the design's own loads and its two criteria, beside the section in use. The
// best few that pass, then the nearest few that don't with the criterion each breaks; a bar beside each row's value
// of the objective, to the scale of the largest shown; Use puts a section in the design.
import { useMemo, useState } from 'react';
import { Bento, Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { deflectionLimit, requiredSafety } from '../../lib/beam/design.js';
import { SERIES, rankSections, verdict } from '../../lib/beam/optimize.js';
import { standardName } from '../../lib/beam/sections.js';
import { sectionOutline } from '../../engine/beam/section.js';
import { useBeam } from '../../state/beam.js';
import { num, useUnits } from './format.js';

// how many of each are shown
const PASSING = 6, FAILING = 3;
const SERIES_OPTIONS = [{ value: 'all', label: 'All' }, ...SERIES.map((s) => ({ value: s, label: s }))];
// each objective: its name in the picker, the tile's title, the first row's tag, and the column its bars are in
const GOALS = {
  mass: { label: 'Mass', title: 'Lightest standard section', tag: 'lightest', bar: 'perMetre' },
  deflection: { label: 'Deflection', title: 'Least deflection for the mass', tag: 'lightest', bar: 'deflection' },
  size: { label: 'Outer bounds', title: 'Most compact standard section', tag: 'most compact', bar: 'size' },
};
const GOAL_OPTIONS = Object.entries(GOALS).map(([value, g]) => ({ value, label: g.label }));
const HINT = {
  mass: 'Every size of the series is solved under this beam\'s supports, loads and material, and ranked by mass.',
  deflection: 'Every size of the series is solved under this beam\'s supports, loads and material. The least deflection alone is the largest section, so these are the sections that deflect less than every lighter one, lightest first: each step down the list buys stiffness with mass.',
  size: 'Every size of the series is solved under this beam\'s supports, loads and material, and ranked by its outer bounds: depth × width, the rectangle the section fits in.',
};
const UNCHECKED = ' Only yielding and the deflection limit are checked: lateral-torsional buckling of the compression flange, which often governs a slender I-section, is not.';

export function BeamOptimize({ design, result }) {
  const U = useUnits(), [series, setSeries] = useState('all'), [goal, setGoal] = useState('mass'), g = GOALS[goal];
  const ranked = useMemo(() => rankSections(design, { series: series === 'all' ? null : [series], objective: goal }), [design, series, goal]);
  const need = requiredSafety(design), limit = deflectionLimit(design), inUse = standardName(design.section);
  // the section in use, when it is not one of the catalog's: its own row
  const now = useMemo(() => { const o = sectionOutline(design.section); return { ...verdict(design, result), depth: o.h, width: o.w, size: o.h * o.w }; }, [design, result]);
  // the rows shown, and the largest of them in the objective's quantity: the scale of its bars (as the heat sink's
  // sensitivity table has)
  const passing = ranked.passing.slice(0, PASSING), failing = ranked.failing.slice(0, FAILING);
  const most = Math.max(...[...passing, ...failing, ...(inUse ? [] : [now])].map((r) => r[g.bar]), 1e-12);
  const [lu, lk] = U.unit('length');
  const bar = (r, key, text) => (key !== g.bar ? text : (
    <span className="opt__bar">
      <span className="sensitivity__track" aria-hidden="true"><span className="sensitivity__bar" style={{ width: `${(100 * r[key]) / most}%` }} /></span>
      {text}
    </span>
  ));
  const mark = (r, key) => r.fails.includes(key) && <Status state="crit" size="sm" label="Not adequate" />;
  const line = (r, { name, tag, use }) => (
    <tr key={name + (tag || '')} className={use ? undefined : 'is-current'}>
      <th scope="row">{name}{tag && <span className="opt__tag">{tag}</span>}</th>
      <td className="num">{bar(r, 'perMetre', U.lineMass(r.perMetre))}</td>
      <td className="num">{mark(r, 'safety')}{Number.isFinite(r.safety) ? num(r.safety) : '–'}</td>
      <td className="num">{bar(r, 'deflection', <span>{mark(r, 'deflection')}{Number.isFinite(r.ratio) ? `L/${num(r.ratio)}` : '–'}</span>)}</td>
      <td className="num">{bar(r, 'size', `${num(r.depth / lk)} × ${num(r.width / lk)} ${lu}`)}</td>
      <td className="opt__use">{use && <Button size="sm" onClick={() => useBeam.getState().setStandard(name)}>Use</Button>}</td>
    </tr>
  );
  const rows = (list, first) => list.map((r, i) => line(r, { name: r.name, tag: r.name === inUse ? 'in use' : first && i === 0 ? g.tag : null, use: r.name !== inUse }));
  return (
    <Bento>
      <Tile className="opt" title={g.title} unit={`factor of safety ≥ ${+need.toFixed(2)}${limit > 0 ? `, deflection ≤ L/${limit}` : ''}`} hint={HINT[goal] + UNCHECKED}
        actions={<div className="opt__pickers"><Segmented label="Objective" value={goal} onChange={setGoal} options={GOAL_OPTIONS} /><Segmented label="Series" value={series} onChange={setSeries} options={SERIES_OPTIONS} /></div>}>
        <Table className="opt__table">
          <thead><tr><th>Section</th><th className="num">Mass</th><th className="num">Factor of safety</th><th className="num">Deflection</th><th className="num">Depth × width</th><th /></tr></thead>
          <tbody>
            {!inUse && line(now, { name: 'Current section', use: false })}
            {rows(passing, true)}
            {!passing.length && <tr><td colSpan="6" className="opt__none">No size in this series meets both criteria.</td></tr>}
          </tbody>
          {failing.length > 0 && <tbody className="opt__failing">
            <tr><th colSpan="6" scope="rowgroup">Not adequate</th></tr>
            {rows(failing, false)}
          </tbody>}
        </Table>
      </Tile>
    </Bento>
  );
}
