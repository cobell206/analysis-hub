// What to change in this joint (lib/joint/optimize): every single change a designer can make, each made alone and
// solved again, with the factor it leaves on the loads and the factor at preload. Shown by the one ranking component
// (components/calc/Ranking), as the Beam page's best section is.
import { useMemo } from 'react';
import { Ranking } from '../../components/calc/Ranking.jsx';
import { NUT_FACTORS, SCATTER, partNames, requiredSafety } from '../../lib/joint/design.js';
import { GRADES } from '../../lib/joint/grades.js';
import { designChanges } from '../../lib/joint/optimize.js';
import { threadNamed } from '../../lib/joint/threads.js';
import { useJoint } from '../../state/joint.js';
import { requiredText } from '../../lib/format.js';
import { num, useUnits } from './format.js';

const DIMS = { t: 'thickness', w: 'width', e: 'end distance' };

// what a change is called: the value it puts in the design, in the page's units
function nameOf(c, design, U) {
  const b = design.bolt, v = c.value;
  switch (c.lever) {
    case 'size': return design.kind === 'pin' ? `Pin ${U.length(v)}` : v;
    case 'pitch': return `${v}, ${threadNamed(v).fine ? 'fine' : 'coarse'} pitch`;
    case 'grade': return GRADES[v].label;
    case 'count': return v === 1 ? '1 bolt' : `${v} bolts`;
    case 'preload': return b.tighten.by === 'proof' ? `${v} % of proof` : b.tighten.by === 'torque' ? `Torque ${U.torque(v)}` : `Preload ${U.force(v)}`;
    case 'method': return SCATTER.find((s) => s.scatter === v).label;
    case 'finish': return `${NUT_FACTORS.find((f) => f.K === v).label} threads`;
    case 'length': return `Length ${U.length(v)}`;
    case 'threaded': return v ? 'Threaded to the head' : 'Standard thread length';
    case 'washer': return `Washer, ${U.length(v)}`;
    default: return `${partNames(design.pin)[c.part]}: ${DIMS[c.lever]} ${U.length(v)}`;
  }
}

const factor = (n) => (Number.isFinite(n) ? num(n) : '–');

export function JointOptimize({ design, result, stale }) {
  const U = useUnits(), bolt = design.kind === 'bolt';
  const ranked = useMemo(() => result && designChanges(design), [design, result]);
  const { now, passing, failing } = ranked ?? {};
  const named = (list) => list.map((c) => ({ ...c, name: nameOf(c, design, U) }));
  return <Ranking title="Design changes" unit="one at a time" nameLabel="Change" none="No single change meets every check." state={result ? undefined : 'empty'}
    hint={`Each row is one change to this joint, the rest as it stands, solved again. ${bolt ? `Factor on loads: the least of the checks on the applied loads, which need ${requiredText(now?.required ?? requiredSafety(design))}. Factor at preload: the least of yield while tightening, bolt tension and bearing, which the preload drives and need 1.` : 'Safety factor: the least of the checks.'} A change that moves no check is left out.`}
    columns={[
      { key: 'n', label: bolt ? 'Factor on loads' : 'Safety factor', text: (r) => factor(r.n), fails: 'load' },
      { key: 'governs', label: 'Governs', text: (r) => r.governs },
      ...(bolt ? [{ key: 'preload', label: 'Factor at preload', text: (r) => factor(r.preload), fails: 'preload' }] : []),
    ]}
    bar={{ key: 'n', value: (r) => (Number.isFinite(r.n) ? r.n : 0) }} passing={passing && named(passing)} failing={failing && named(failing)}
    current={now && { name: 'As designed', ...now }} inUse={null} shown={{ passing: 24, failing: 24 }}
    onUse={stale ? undefined : (r) => useJoint.getState().set(r.path, r.value)} />;
}
