// The Setup drawer's tabs for the Fasteners page: Joint (the bolt and the plates it clamps; or the pin and the
// parts it joins), Tightening (a bolted joint's preload, friction and scatter) and Loads (with the factor of safety they
// need). Every number is typed in the page's unit system and kept in the design's own units (lib/joint/design).
import { useMemo } from 'react';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { NumberField, Switch } from '../../components/ui/fields.jsx';
import { PickerField } from '../../components/ui/Picker.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { solveJoint } from '../../engine/joint/index.js';
import { useBeam } from '../../state/beam.js';
import { useJoint } from '../../state/joint.js';
import { FASTENINGS, FRICTION, KINDS, MAX_PLATES, NUT_FACTORS, PATTERNS, PIN_KINDS, PIN_SHEAR, SCATTER, TIGHTEN_BY, boltLengths, designErrors, partNames, plateName, requiredSafety } from '../../lib/joint/design.js';
import { GRADES, gradeOf } from '../../lib/joint/grades.js';
import { MATERIALS, materialOf } from '../../lib/joint/materials.js';
import { SPRING_PINS } from '../../lib/joint/pins.js';
import { THREADS, threadOf } from '../../lib/joint/threads.js';
import { num, useUnits } from './format.js';

const Warn = ({ children }) => <StatusNote state="warn" label="Caution">{children}</StatusNote>;
const UNIT_OPTIONS = [{ value: 'si', label: 'Metric: mm, N' }, { value: 'us', label: 'US: in, lbf' }];
const MATERIAL_OPTIONS = Object.entries(MATERIALS).map(([value, x]) => ({ value, label: x.label }));
const THREAD_OPTIONS = [...THREADS.map(({ name }) => ({ value: name, label: name })), { value: 'custom', label: 'Custom' }];
const GRADE_OPTIONS = Object.entries(GRADES).map(([value, g]) => ({ value, label: g.label }));
const SPRING_OPTIONS = SPRING_PINS.map(({ d }) => ({ value: d, label: `${d} mm` }));
const LAYOUT_OPTIONS = PATTERNS.filter((x) => x.value !== 'custom');
// a preset in a picker, and the entry shown (not picked) when the number typed is none of them
const CUSTOM = { value: '', label: 'Custom', disabled: true };
const K_OPTIONS = [...NUT_FACTORS.map((x) => ({ value: String(x.K), label: `${x.label}: ${x.K}` })), CUSTOM];
const SCATTER_OPTIONS = [...SCATTER.map((x) => ({ value: String(x.scatter), label: `${x.label}: ±${x.scatter} %` })), CUSTOM];
const preset = (options, v) => (options.some((o) => o.value === String(v)) ? String(v) : '');
const SAFETY_LABEL = 'Min. factor of safety';

// One setting row: label left, number right. kind: the quantity (lib/beam/units), so the row shows and takes the
// page's unit of it; value, min and max are in the design's units; steps: the stepper's step in [metric, US] units.
function Num({ label, value, kind, steps, min = 0, max = 1e9, onChange }) {
  const U = useUnits(), [unit, k] = U.unit(kind), lo = min / k, hi = max / k;
  return <NumberField row label={label} value={value / k} unit={unit} step={steps[U.system === 'us' ? 1 : 0]} min={lo} max={hi}
    onCommit={(x) => { if (x < lo - 1e-9 || x > hi + 1e-9) return `Enter ${num(lo)}–${num(hi)}.`; onChange(x * k); return ''; }} />;
}

// a plain number with no unit of its own (a factor, a count, a per cent)
function Plain({ label, value, unit, step, min, max, onChange }) {
  return <NumberField row label={label} value={value} unit={unit} step={step} min={min} max={max}
    onCommit={(x) => { if (x < min - 1e-9 || x > max + 1e-9) return `Enter ${min}–${max}.`; onChange(x); return ''; }} />;
}

// A part's material as rows: the choice and, for a custom one, its three values. path: the part's path in the design.
function MaterialRows({ path, part }) {
  const set = useJoint.getState().set;
  return <>
    <PickerField row label="Material" value={part.material} options={MATERIAL_OPTIONS} onChange={(v) => set(`${path}.material`, v)} />
    {part.material === 'custom' && <>
      <Num label="Young's modulus" value={part.E} kind="modulus" steps={[5, 0.5]} min={0.01} max={2000} onChange={(v) => set(`${path}.E`, v)} />
      <Num label="Yield strength" value={part.Sy} kind="stress" steps={[10, 1]} min={1} max={1e5} onChange={(v) => set(`${path}.Sy`, v)} />
      <Num label="Tensile strength" value={part.Su} kind="stress" steps={[10, 1]} min={1} max={1e5} onChange={(v) => set(`${path}.Su`, v)} />
    </>}
  </>;
}

// ...and the same values as readouts for a listed material (a custom one has them as rows). stiff: with Young's
// modulus, for a part whose stiffness the joint uses (a plate; a pin's checks are strength only).
function materialReadouts(part, U, stiff) {
  if (part.material === 'custom') return [];
  const m = materialOf(part);
  return [...(stiff ? [["Young's modulus", m && U.modulus(m.E)]] : []), ['Yield strength', m && U.stress(m.Sy)], ['Tensile strength', m && U.stress(m.Su)]];
}

// the card's readouts, last; none where everything is typed in its rows
const Readouts = ({ items }) => (items.length ? <KeyValues items={items} /> : null);

function Units() {
  const units = useBeam((s) => s.units);
  return (
    <SettingGroup title="Units">
      <Segmented label="Units" value={units} onChange={useBeam.getState().setUnits} options={UNIT_OPTIONS} />
    </SettingGroup>
  );
}

// bolted or pinned: a row of the fastener's own card, under its first (a card's one segmented control)
function JointKind({ kind }) {
  return <PickerField row label="Joint" value={kind} options={KINDS} onChange={(v) => useJoint.getState().set('kind', v)} />;
}

function BoltSettings({ d }) {
  const { set, setSeat, addPlate, removePlate, movePlate } = useJoint.getState(), U = useUnits(), b = d.bolt;
  const t = threadOf(b), ok = t && t.d > 0 && t.P > 0, g = ok ? gradeOf(b, t.d) : null, l = ok ? boltLengths(b) : null, standardSeat = b.head === null && b.hole === null;
  // the solver's grip, as the drawing dimensions it (in a tapped hole it reaches into the tapped plate); unknown while
  // the joint does not solve
  const grip = useMemo(() => { try { return solveJoint(d).geometry.grip; } catch { return null; } }, [d]);
  const n = b.members.length, tapped = b.fastening === 'tapped', clamped = n - (tapped ? 1 : 0);
  return <>
    <SettingGroup title="Bolt">
      <Segmented label="Fastened by" value={b.fastening} onChange={(v) => set('bolt.fastening', v)} options={FASTENINGS} />
      <JointKind kind="bolt" />
      <PickerField row label="Thread" value={b.thread} options={THREAD_OPTIONS} onChange={(v) => set('bolt.thread', v)} />
      {b.thread === 'custom' && <>
        <Num label="Diameter" value={b.custom.d} kind="length" steps={[1, 0.0625]} min={0.5} max={300} onChange={(v) => set('bolt.custom.d', v)} />
        <Num label="Pitch" value={b.custom.P} kind="length" steps={[0.25, 0.005]} min={0.05} max={50} onChange={(v) => set('bolt.custom.P', v)} />
      </>}
      <PickerField row label="Grade" value={b.grade} options={GRADE_OPTIONS} onChange={(v) => set('bolt.grade', v)} />
      {b.grade === 'custom' && <>
        <Num label="Proof strength" value={b.customGrade.Sp} kind="stress" steps={[10, 1]} min={1} max={1e4} onChange={(v) => set('bolt.customGrade.Sp', v)} />
        <Num label="Yield strength" value={b.customGrade.Sy} kind="stress" steps={[10, 1]} min={1} max={1e4} onChange={(v) => set('bolt.customGrade.Sy', v)} />
        <Num label="Tensile strength" value={b.customGrade.Su} kind="stress" steps={[10, 1]} min={1} max={1e4} onChange={(v) => set('bolt.customGrade.Su', v)} />
        <Num label="Young's modulus" value={b.customGrade.E} kind="modulus" steps={[5, 0.5]} min={1} max={1000} onChange={(v) => set('bolt.customGrade.E', v)} />
      </>}
      <Num label="Length under the head" value={b.length} kind="length" steps={[5, 0.25]} min={1} max={2000} onChange={(v) => set('bolt.length', v)} />
      {!b.pattern.on && <Plain label="Bolts sharing the load" value={b.count} step={1} min={1} max={500} onChange={(v) => set('bolt.count', Math.round(v))} />}
      <Switch checked={b.fullThread} onChange={(v) => set('bolt.fullThread', v)}>Threaded to the head</Switch>
      <Switch checked={standardSeat} onChange={(v) => (v ? setSeat(null, null) : setSeat(l?.dw ?? 15, l?.dh ?? 11))}>Standard head and hole</Switch>
      {!standardSeat && <>
        <Num label="Head bearing diameter" value={b.head ?? l?.dw ?? 0} kind="length" steps={[1, 0.0625]} min={0.5} max={1000} onChange={(v) => set('bolt.head', v)} />
        <Num label="Hole diameter" value={b.hole ?? l?.dh ?? 0} kind="length" steps={[0.5, 0.03125]} min={0.5} max={1000} onChange={(v) => set('bolt.hole', v)} />
      </>}
      <KeyValues items={[
        ['Stress area', ok ? U.smallArea(t.At) : null], ['Proof load', g ? U.force(g.Sp * t.At) : null], ['Thread length', l && U.length(l.LT)],
        ...(standardSeat ? [['Head bearing diameter', l && U.length(l.dw)], ['Hole', l && U.length(l.dh)]] : []),
        ['Grip length', grip === null ? null : U.length(grip)],
      ]} />
    </SettingGroup>
    {b.members.map((m, i) => {
      const name = plateName(b, i), lower = name.toLowerCase(), last = tapped && i === n - 1;
      // where the plate sits: under the head, or on the nut; the tapped plate's title says it
      const tag = i === 0 ? 'Head' : !tapped && i === n - 1 ? 'Nut' : undefined;
      return (
        <SettingGroup key={i} title={name} tag={tag} actions={<>
          {/* the order of the clamped plates matters (the head, the nut and each interface); the tapped plate stays last */}
          {!last && <>
            <IconButton variant="ghost" icon="arrowUp" label={`Move ${lower} up`} disabled={i === 0} onClick={() => movePlate(i, -1)} />
            <IconButton variant="ghost" icon="arrowDown" label={`Move ${lower} down`} disabled={i >= clamped - 1} onClick={() => movePlate(i, 1)} />
          </>}
          <IconButton variant="ghost" icon="trash" label={`Remove ${lower}`} disabled={n <= 2} onClick={() => removePlate(i)} />
        </>}>
          <Num label="Thickness" value={m.t} kind="length" steps={[1, 0.0625]} min={0.1} max={2000} onChange={(v) => set(`bolt.members.${i}.t`, v)} />
          <MaterialRows path={`bolt.members.${i}`} part={m} />
          <Readouts items={[...materialReadouts(m, U, true), ...(last ? [['Thread engaged', l && U.length(Math.max(0, l.engagement))]] : [])]} />
        </SettingGroup>
      );
    })}
    <Button className="setting-add" icon="plus" disabled={n >= MAX_PLATES} onClick={addPlate}>Add plate</Button>
  </>;
}

function PinSettings({ p }) {
  const set = useJoint.getState().set, U = useUnits(), names = partNames(p);
  // a spring pin comes in its own sizes: the nearest to the solid pin's
  const setKind = (v) => { set('pin.kind', v); if (v === 'spring') set('pin.d', SPRING_PINS.reduce((a, s) => (Math.abs(s.d - p.d) < Math.abs(a.d - p.d) ? s : a)).d); };
  return <>
    <SettingGroup title="Pin">
      <Segmented label="Pin" value={p.kind} onChange={setKind} options={PIN_KINDS} />
      <JointKind kind="pin" />
      {p.kind === 'spring'
        ? <PickerField row label="Diameter" value={p.d} options={SPRING_OPTIONS} onChange={(v) => set('pin.d', v)} />
        : <Num label="Diameter" value={p.d} kind="length" steps={[1, 0.0625]} min={0.5} max={500} onChange={(v) => set('pin.d', v)} />}
      {p.kind === 'solid' && <MaterialRows path="pin" part={p} />}
      <PickerField row label="Shear" value={p.shear} options={PIN_SHEAR} onChange={(v) => set('pin.shear', v)} />
      <Num label="Hole clearance" value={p.clearance} kind="length" steps={[0.05, 0.002]} max={p.d} onChange={(v) => set('pin.clearance', v)} />
      <Num label={p.shear === 'double' ? 'Gap, tongue to ear' : 'Gap between the plates'} value={p.gap} kind="length" steps={[0.5, 0.02]} max={1000} onChange={(v) => set('pin.gap', v)} />
      {p.kind === 'solid' && <Readouts items={materialReadouts(p, U)} />}
    </SettingGroup>
    {['inner', 'outer'].map((k) => (
      <SettingGroup key={k} title={names[k]}>
        <Num label="Thickness" value={p[k].t} kind="length" steps={[1, 0.0625]} min={0.1} max={2000} onChange={(v) => set(`pin.${k}.t`, v)} />
        <Num label="Width" value={p[k].w} kind="length" steps={[2, 0.125]} min={0.1} max={5000} onChange={(v) => set(`pin.${k}.w`, v)} />
        <Num label="Hole centre to end" value={p[k].e} kind="length" steps={[1, 0.0625]} min={0.1} max={5000} onChange={(v) => set(`pin.${k}.e`, v)} />
        <MaterialRows path={`pin.${k}`} part={p[k]} />
        <Readouts items={materialReadouts(p[k], U)} />
      </SettingGroup>
    ))}
  </>;
}

// what stops the joint being solved, under the settings that cause it
function Errors({ d }) {
  const errs = designErrors(d);
  return errs.length ? <SettingGroup title="Check">{errs.map((e) => <Warn key={e}>{e}</Warn>)}</SettingGroup> : null;
}

export function JointSettings() {
  const d = useJoint((s) => s.design);
  return <>
    <Units />
    {d.kind === 'bolt' ? <BoltSettings d={d} /> : <PinSettings p={d.pin} />}
    <Errors d={d} />
  </>;
}

export function TightenSettings() {
  const d = useJoint((s) => s.design), set = useJoint.getState().set, tg = d.bolt.tighten;
  return <>
    <SettingGroup title="Tighten to" hint="A share of the bolt's proof load (Shigley: 75 % for a joint taken apart again, 90 % for a permanent one, before any scatter), a torque, or a preload. Whichever is typed, the other two follow.">
      <Segmented label="Tighten to" value={tg.by} onChange={(v) => set('bolt.tighten.by', v)} options={TIGHTEN_BY} />
      {tg.by === 'proof' && <Plain label="Share of the proof load" value={tg.percent} unit="%" step={5} min={1} max={100} onChange={(v) => set('bolt.tighten.percent', v)} />}
      {tg.by === 'torque' && <Num label="Torque" value={tg.torque} kind="momentIn" steps={[5, 5]} min={0.001} max={1e6} onChange={(v) => set('bolt.tighten.torque', v)} />}
      {tg.by === 'preload' && <Num label="Preload" value={tg.preload} kind="force" steps={[1000, 250]} min={1} max={1e8} onChange={(v) => set('bolt.tighten.preload', v)} />}
    </SettingGroup>
    <SettingGroup title="Friction" hint="The nut factor K in T = K·d·F gathers the thread's pitch and all the friction in one number. Or give the friction in the threads and under the head, and K follows.">
      <Segmented label="Friction" value={tg.friction} onChange={(v) => set('bolt.tighten.friction', v)} options={FRICTION} />
      {tg.friction === 'nut' ? <>
        <PickerField row label="Condition" value={preset(K_OPTIONS, tg.K)} options={K_OPTIONS} onChange={(v) => { if (v) set('bolt.tighten.K', +v); }} />
        <Plain label="Nut factor K" value={tg.K} step={0.01} min={0.03} max={1} onChange={(v) => set('bolt.tighten.K', v)} />
      </> : <>
        <Plain label="In the threads" value={tg.muThread} step={0.01} min={0.01} max={1} onChange={(v) => set('bolt.tighten.muThread', v)} />
        <Plain label="Under the head" value={tg.muHead} step={0.01} min={0.01} max={1} onChange={(v) => set('bolt.tighten.muHead', v)} />
      </>}
    </SettingGroup>
    <SettingGroup title="Scatter" hint="How far the preload can be from its target, either way. Yield and stripping are checked at the highest preload this gives, separation and slip at the lowest.">
      <PickerField row label="Tightened by" value={preset(SCATTER_OPTIONS, tg.scatter)} options={SCATTER_OPTIONS} onChange={(v) => { if (v) set('bolt.tighten.scatter', +v); }} />
      <Plain label="Preload scatter, ±" value={tg.scatter} unit="%" step={5} min={0} max={60} onChange={(v) => set('bolt.tighten.scatter', v)} />
    </SettingGroup>
    <Errors d={d} />
  </>;
}

export function JointLoads() {
  const d = useJoint((s) => s.design), set = useJoint.getState().set, b = d.bolt, pt = b.pattern, far = 1e5;
  const whole = (path) => (v) => set(path, Math.round(v));
  const safety = <Plain label={SAFETY_LABEL} value={requiredSafety(d)} step={0.1} min={1} max={20} onChange={(v) => set('safety', v)} />;
  return <>
    {d.kind === 'bolt' ? <>
      <SettingGroup title="Loads" hint={`Joint loads${pt.on ? ' over the bolt pattern' : b.count > 1 ? ` shared equally by ${b.count} bolts` : ''} · Transverse load per plate interface · Slip coefficient: friction between the plates · Min. factor of safety: for each check on the applied loads; the checks the preload drives (yield while tightening, bolt tension, bearing under the head) need 1, the scatter being in them`}>
        <Num label="Axial load" value={b.load.axial} kind="force" steps={[500, 100]} max={1e9} onChange={(v) => set('bolt.load.axial', v)} />
        <Num label="Transverse load" value={b.load.shear} kind="force" steps={[500, 100]} max={1e9} onChange={(v) => set('bolt.load.shear', v)} />
        <Plain label="Slip coefficient" value={b.muSlip} step={0.05} min={0} max={1} onChange={(v) => set('bolt.muSlip', v)} />
        {safety}
        <Switch checked={pt.on} onChange={(v) => set('bolt.pattern.on', v)}>Share the loads over a pattern</Switch>
      </SettingGroup>
      {pt.on && <SettingGroup title="Bolt pattern" hint="For loads that don't act through the middle of the bolts (a bracket, a flange under a moment): each bolt takes an equal share plus what the loads' moment about the bolts' centroid adds, and the checks use the most loaded bolt. The load point is from the pattern's centre; the transverse load's direction is from the x axis, and its height is above the joint's face.">
        {pt.layout !== 'custom' && <Segmented label="Layout" value={pt.layout} onChange={(v) => set('bolt.pattern.layout', v)} options={LAYOUT_OPTIONS} />}
        {pt.layout === 'grid' && <>
          <Plain label="Columns" value={pt.nx} step={1} min={1} max={12} onChange={whole('bolt.pattern.nx')} />
          <Plain label="Rows" value={pt.ny} step={1} min={1} max={12} onChange={whole('bolt.pattern.ny')} />
          <Num label="Column spacing" value={pt.sx} kind="length" steps={[5, 0.25]} min={0.1} max={far} onChange={(v) => set('bolt.pattern.sx', v)} />
          <Num label="Row spacing" value={pt.sy} kind="length" steps={[5, 0.25]} min={0.1} max={far} onChange={(v) => set('bolt.pattern.sy', v)} />
        </>}
        {pt.layout === 'circle' && <>
          <Plain label="Bolts" value={pt.n} step={1} min={2} max={64} onChange={whole('bolt.pattern.n')} />
          <Num label="Bolt circle diameter" value={pt.D} kind="length" steps={[5, 0.25]} min={0.1} max={far} onChange={(v) => set('bolt.pattern.D', v)} />
        </>}
        <Num label="Load point, x" value={pt.x} kind="length" steps={[10, 0.5]} min={-far} max={far} onChange={(v) => set('bolt.pattern.x', v)} />
        <Num label="Load point, y" value={pt.y} kind="length" steps={[10, 0.5]} min={-far} max={far} onChange={(v) => set('bolt.pattern.y', v)} />
        <Plain label="Transverse direction" value={pt.angle} unit="°" step={15} min={-360} max={360} onChange={(v) => set('bolt.pattern.angle', v)} />
        <Num label="Height above joint" value={pt.h} kind="length" steps={[10, 0.5]} min={-far} max={far} onChange={(v) => set('bolt.pattern.h', v)} />
        {pt.layout === 'custom' && <KeyValues items={[['Bolts, placed by an agent', String(pt.points.length)]]} />}
      </SettingGroup>}
    </> : (
      <SettingGroup title="Load" hint="The force along the joint: the tongue carries all of it, each ear half · Min. factor of safety: for every check">
        <Num label="Force" value={d.pin.load} kind="force" steps={[500, 100]} max={1e9} onChange={(v) => set('pin.load', v)} />
        {safety}
      </SettingGroup>
    )}
    <Errors d={d} />
  </>;
}
