// The best standard section for this beam (lib/beam/optimize): the catalog ranked by an objective (mass, deflection
// for the mass, or outer bounds) under the design's own loads and its two criteria. Shown by the one ranking
// component (components/calc/Ranking), as the Fasteners page's design changes are.
import { useMemo, useState } from 'react';
import { Ranking } from '../../components/calc/Ranking.jsx';
import { deflectionLimit, requiredSafety } from '../../lib/beam/design.js';
import { SERIES, rankSections, verdict } from '../../lib/beam/optimize.js';
import { standardName } from '../../lib/beam/sections.js';
import { sectionOutline } from '../../engine/beam/section.js';
import { useBeam } from '../../state/beam.js';
import { requiredText } from '../../lib/format.js';
import { num, useUnits } from './format.js';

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

export function BeamOptimize({ design, result, stale }) {
  const U = useUnits(), [series, setSeries] = useState('all'), [goal, setGoal] = useState('mass'), g = GOALS[goal];
  const ranked = useMemo(() => result && rankSections(design, { series: series === 'all' ? null : [series], objective: goal }), [result, design, series, goal]);
  const need = requiredSafety(design), limit = deflectionLimit(design), [lu, lk] = U.unit('length');
  // the section in use, when it is not one of the catalog's: its own row
  const now = useMemo(() => {
    if (!result) return null;
    const o = sectionOutline(design.section);
    return { name: 'Current section', ...verdict(design, result), depth: o.h, width: o.w, size: o.h * o.w };
  }, [design, result]);
  return <Ranking title={g.title} state={result ? undefined : 'empty'} unit={`factor of safety ≥ ${requiredText(need)}${limit > 0 ? `, deflection ≤ L/${limit}` : ''}`} hint={HINT[goal] + UNCHECKED}
    nameLabel="Section" firstTag={g.tag} none="No size in this series meets both criteria."
    pickers={[{ label: 'Objective', value: goal, onChange: setGoal, options: GOAL_OPTIONS }, { label: 'Series', value: series, onChange: setSeries, options: SERIES_OPTIONS }]}
    columns={[
      { key: 'perMetre', label: 'Mass', text: (r) => U.lineMass(r.perMetre) },
      { key: 'safety', label: 'Factor of safety', text: (r) => (Number.isFinite(r.safety) ? num(r.safety) : '–'), fails: 'safety' },
      { key: 'deflection', label: 'Deflection', text: (r) => (Number.isFinite(r.ratio) ? `L/${num(r.ratio)}` : '–'), fails: 'deflection' },
      { key: 'size', label: 'Depth × width', text: (r) => `${num(r.depth / lk)} × ${num(r.width / lk)} ${lu}` },
    ]}
    bar={{ key: g.bar, value: (r) => r[g.bar] }} passing={ranked?.passing} failing={ranked?.failing} current={now} inUse={standardName(design.section)}
    onUse={stale ? undefined : (r) => useBeam.getState().setStandard(r.name)} />;
}
