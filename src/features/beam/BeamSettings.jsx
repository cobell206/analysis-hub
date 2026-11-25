// The Setup drawer's two tabs for the beam: Beam (the units, how it is held, its length, section and material)
// and Loads. Every number is typed in the page's unit system and kept in the design's own units (lib/beam/units).
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { NumberField, Switch } from '../../components/ui/fields.jsx';
import { PickerField } from '../../components/ui/Picker.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { useBeam } from '../../state/beam.js';
import { LOAD_KINDS, MATERIALS, SUPPORTS, deflectionLimit, designErrors, materialOf, requiredSafety } from '../../lib/beam/design.js';
import { DIM_LABELS, SHAPES, sectionErrors, sectionProps } from '../../engine/beam/section.js';
import { STANDARD_SECTIONS, standardName } from '../../lib/beam/sections.js';
import { num, useUnits } from './format.js';
import { SectionIcon, SupportIcon } from './icons.jsx';

const Warn = ({ children }) => <StatusNote state="warn" label="Caution">{children}</StatusNote>;
// the standard sizes, after the entry shown (not picked) while the sizes are typed
const STANDARD_OPTIONS = [{ value: '', label: 'Custom sizes', disabled: true }, ...STANDARD_SECTIONS.map(({ name }) => ({ value: name, label: name }))];
// how it is held and its shape, each with its picture
const SUPPORT_OPTIONS = SUPPORTS.map((x) => ({ value: x.value, label: x.label, icon: <SupportIcon support={x.value} /> }));
const SHAPE_OPTIONS = SHAPES.map((x) => ({ value: x.value, label: x.label, icon: <SectionIcon shape={x.value} /> }));
const MATERIAL_OPTIONS = Object.entries(MATERIALS).map(([value, x]) => ({ value, label: x.label }));
const UNIT_OPTIONS = [{ value: 'si', label: 'Metric: mm, N' }, { value: 'us', label: 'US: in, lbf' }];

// One setting row: label left, number right. kind: the quantity (lib/beam/units), so the row shows and takes the
// page's unit of it; value, min and max are in the design's units; steps: the stepper's step in [metric, US] units.
function Num({ label, value, kind, steps, min = 0, max = 1e9, onChange }) {
  const U = useUnits(), [unit, k] = U.unit(kind), lo = min / k, hi = max / k;
  return <NumberField row label={label} value={value / k} unit={unit} step={steps[U.system === 'us' ? 1 : 0]} min={lo} max={hi}
    onCommit={(x) => { if (x < lo - 1e-9 || x > hi + 1e-9) return `Enter ${num(lo)}–${num(hi)}.`; onChange(x * k); return ''; }} />;
}

export function BeamSettings() {
  const d = useBeam((s) => s.design), units = useBeam((s) => s.units), { set, setLength, setStandard, setUnits } = useBeam.getState(), U = useUnits();
  const s = d.section, shape = SHAPES.find((x) => x.value === s.shape), sErr = sectionErrors(s), p = sErr.length ? null : sectionProps(s);
  const m = materialOf(d), errs = designErrors(d).filter((e) => !/^Load/.test(e) && !sErr.includes(e));
  return <>
    <SettingGroup title="Units">
      <Segmented label="Units" value={units} onChange={setUnits} options={UNIT_OPTIONS} />
    </SettingGroup>
    <SettingGroup title="Support conditions">
      <PickerField row label="Type" value={d.support} options={SUPPORT_OPTIONS} onChange={(v) => set('support', v)} />
      <Num label="Length" value={d.L} kind="length" steps={[100, 6]} min={1} max={1e6} onChange={setLength} />
      {d.support === 'overhang' && <>
        <Num label="Left support position" value={d.a} kind="length" steps={[50, 2]} max={d.L} onChange={(v) => set('a', v)} />
        <Num label="Right support position" value={d.b} kind="length" steps={[50, 2]} max={d.L} onChange={(v) => set('b', v)} />
      </>}
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
    </SettingGroup>
    <SettingGroup title="Cross-section">
      <PickerField row label="Shape" value={s.shape} options={SHAPE_OPTIONS} onChange={(v) => set('section.shape', v)} />
      {s.shape === 'ibeam' && <PickerField row label="Standard size" value={standardName(s) || ''} options={STANDARD_OPTIONS} onChange={(v) => { if (v) setStandard(v); }} />}
      {shape.dims.map((k) => <Num key={k} label={DIM_LABELS[k]} value={s[k]} kind="length" steps={k.startsWith('t') ? [0.5, 0.0625] : [5, 0.25]} min={0.1} max={1e4} onChange={(v) => set(`section.${k}`, v)} />)}
      {(shape.optional || []).map((k) => <Num key={k} label={DIM_LABELS[k]} value={s[k] || 0} kind="length" steps={[1, 0.0625]} max={1e3} onChange={(v) => set(`section.${k}`, v)} />)}
      {sErr.map((e) => <Warn key={e}>{e}</Warn>)}
      <KeyValues items={[['Area, A', p && U.area(p.A)], ['Second moment of area, I', p && U.inertia(p.I)], ['Elastic section modulus, S', p && U.sectionModulus(p.S)]]} />
    </SettingGroup>
    <SettingGroup title="Material">
      <PickerField row label="Grade" value={d.material} options={MATERIAL_OPTIONS} onChange={(v) => set('material', v)} />
      {d.material === 'custom' && <>
        <Num label="Modulus of elasticity, E" value={d.custom.E} kind="modulus" steps={[5, 0.5]} min={0.01} max={2000} onChange={(v) => set('custom.E', v)} />
        <Num label="Yield strength, Sy" value={d.custom.Sy} kind="stress" steps={[10, 1]} max={1e5} onChange={(v) => set('custom.Sy', v)} />
        <Num label="Density" value={d.custom.rho} kind="density" steps={[50, 5]} max={1e5} onChange={(v) => set('custom.rho', v)} />
      </>}
      <Switch checked={d.selfWeight} onChange={(v) => set('selfWeight', v)}>Include self-weight</Switch>
      {d.material !== 'custom' && <KeyValues items={[['Modulus of elasticity, E', U.modulus(m.E)], ['Yield strength, Sy', U.stress(m.Sy)], ['Density', U.density(m.rho)]]} />}
    </SettingGroup>
    <SettingGroup title="Design criteria" hint="The factor of safety the beam must have against yield, and the deflection it may have.">
      <NumberField row label="Min. factor of safety" value={requiredSafety(d)} step={0.1} min={1} max={20}
        onCommit={(x) => { if (x < 1 || x > 20) return 'Enter 1–20.'; set('safety', x); return ''; }} />
      <NumberField row label="Deflection limit, L /" value={deflectionLimit(d)} step={20} min={0} max={10000}
        onCommit={(x) => { if (x < 0 || x > 10000) return 'Enter 0 (no limit) to 10000.'; set('deflectionLimit', x); return ''; }} />
    </SettingGroup>
  </>;
}

export function LoadSettings() {
  const d = useBeam((s) => s.design), st = useBeam.getState();
  const errs = designErrors(d).filter((e) => /^Load/.test(e));
  // the largest load an input takes, either way: far past anything a beam here carries
  const BIG = 1e9;
  return <>
    {d.loads.map((l, i) => {
      const put = (key) => (v) => st.setLoad(l.id, key, v);
      const at = (label, key, max = d.L) => <Num label={label} value={l[key]} kind="length" steps={[50, 2]} max={max} onChange={put(key)} />;
      return (
        <SettingGroup key={l.id} title={`Load ${i + 1}`} actions={
          <IconButton variant="ghost" icon="trash" label={`Remove load ${i + 1}`} onClick={() => st.removeLoad(l.id)} />
        }>
          <Segmented label={`Load ${i + 1} kind`} value={l.kind} onChange={(v) => st.setLoadKind(l.id, v)} options={LOAD_KINDS} />
          {l.kind === 'point' && <>
            <Num label="Force, downward" value={l.P} kind="force" steps={[100, 25]} min={-BIG} max={BIG} onChange={put('P')} />
            {at('Position', 'x')}
          </>}
          {l.kind === 'moment' && <>
            <Num label="Moment, clockwise" value={l.M} kind="momentIn" steps={[10, 10]} min={-BIG} max={BIG} onChange={put('M')} />
            {at('Position', 'x')}
          </>}
          {l.kind === 'dist' && <>
            {at('Start', 'x0')}
            {at('End', 'x1')}
            <Num label="Intensity at start" value={l.w0} kind="dist" steps={[0.5, 25]} min={-1e6} max={1e6} onChange={put('w0')} />
            <Num label="Intensity at end" value={l.w1} kind="dist" steps={[0.5, 25]} min={-1e6} max={1e6} onChange={put('w1')} />
          </>}
        </SettingGroup>
      );
    })}
    <Button className="setting-add" icon="plus" onClick={st.addLoad}>Add load</Button>
    {errs.length > 0 && <SettingGroup title="Check">{errs.map((e) => <Warn key={e}>{e}</Warn>)}</SettingGroup>}
  </>;
}
