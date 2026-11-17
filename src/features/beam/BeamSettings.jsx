// The Settings drawer's two tabs for the beam: Beam (the units, how it is held, its length, section and material)
// and Loads. Every number is typed in the page's unit system and kept in the design's own units (lib/beam/units).
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { NumberField, SelectField, Switch } from '../../components/ui/fields.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { useBeam } from '../../state/beam.js';
import { LOAD_KINDS, MATERIALS, SUPPORTS, designErrors, materialOf } from '../../lib/beam/design.js';
import { DIM_LABELS, SHAPES, sectionErrors, sectionProps } from '../../engine/beam/section.js';
import { STANDARD_SECTIONS, standardName } from '../../lib/beam/sections.js';
import { num, useUnits } from './format.js';

const Warn = ({ children }) => <StatusNote state="warn" label="Caution">{children}</StatusNote>;
// the standard sizes, after the choice of typing the sizes
const STANDARD_OPTIONS = [['', 'Custom sizes'], ...STANDARD_SECTIONS.map((s) => [s.name, s.name])];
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
    <SettingGroup title="Supports">
      <SelectField row label="Held" value={d.support} options={SUPPORTS.map((x) => [x.value, x.label])} onChange={(v) => set('support', v)} />
      <Num label="Length" value={d.L} kind="length" steps={[100, 6]} min={1} max={1e6} onChange={setLength} />
      {d.support === 'overhang' && <>
        <Num label="First support at" value={d.a} kind="length" steps={[50, 2]} max={d.L} onChange={(v) => set('a', v)} />
        <Num label="Second support at" value={d.b} kind="length" steps={[50, 2]} max={d.L} onChange={(v) => set('b', v)} />
      </>}
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
    </SettingGroup>
    <SettingGroup title="Section">
      <SelectField row label="Shape" value={s.shape} options={SHAPES.map((x) => [x.value, x.label])} onChange={(v) => set('section.shape', v)} />
      {s.shape === 'ibeam' && <SelectField row label="Standard size" value={standardName(s) || ''} options={STANDARD_OPTIONS} onChange={(v) => { if (v) setStandard(v); }} />}
      {shape.dims.map((k) => <Num key={k} label={DIM_LABELS[k]} value={s[k]} kind="length" steps={k.startsWith('t') ? [0.5, 0.0625] : [5, 0.25]} min={0.1} max={1e4} onChange={(v) => set(`section.${k}`, v)} />)}
      {(shape.optional || []).map((k) => <Num key={k} label={DIM_LABELS[k]} value={s[k] || 0} kind="length" steps={[1, 0.0625]} max={1e3} onChange={(v) => set(`section.${k}`, v)} />)}
      {p && <KeyValues items={[['Area', U.area(p.A)], ['Second moment I', U.inertia(p.I)], ['Section modulus S', U.sectionModulus(p.S)]]} />}
      {sErr.map((e) => <Warn key={e}>{e}</Warn>)}
    </SettingGroup>
    <SettingGroup title="Material">
      <SelectField row label="Material" value={d.material} options={Object.entries(MATERIALS).map(([k, x]) => [k, x.label])} onChange={(v) => set('material', v)} />
      {d.material === 'custom' ? <>
        <Num label="Young's modulus" value={d.custom.E} kind="modulus" steps={[5, 0.5]} min={0.01} max={2000} onChange={(v) => set('custom.E', v)} />
        <Num label="Yield strength" value={d.custom.Sy} kind="stress" steps={[10, 1]} max={1e5} onChange={(v) => set('custom.Sy', v)} />
        <Num label="Density" value={d.custom.rho} kind="density" steps={[50, 5]} max={1e5} onChange={(v) => set('custom.rho', v)} />
      </> : <KeyValues items={[['Young\'s modulus', U.modulus(m.E)], ['Yield strength', U.stress(m.Sy)], ['Density', U.density(m.rho)]]} />}
      <Switch checked={d.selfWeight} onChange={(v) => set('selfWeight', v)}>Include its own weight</Switch>
    </SettingGroup>
  </>;
}

export function LoadSettings() {
  const d = useBeam((s) => s.design), st = useBeam.getState(), U = useUnits();
  const errs = designErrors(d).filter((e) => /^Load/.test(e));
  // what a load is, beside its title
  const tag = (l) => (l.kind === 'dist' ? (l.w0 === l.w1 ? U.dist(l.w0) : `${U.dist(l.w0)} to ${U.dist(l.w1)}`) : l.kind === 'moment' ? U.momentIn(l.M) : U.force(l.P));
  // the largest load an input takes, either way: far past anything a beam here carries
  const BIG = 1e9;
  return <>
    {d.loads.map((l, i) => {
      const put = (key) => (v) => st.setLoad(l.id, key, v);
      const at = (label, key, max = d.L) => <Num label={label} value={l[key]} kind="length" steps={[50, 2]} max={max} onChange={put(key)} />;
      return (
        <SettingGroup key={l.id} title={`Load ${i + 1}`} tag={tag(l)}>
          <div className="load-kind">
            <Segmented label={`Load ${i + 1} kind`} value={l.kind} onChange={(v) => st.setLoadKind(l.id, v)} options={LOAD_KINDS} />
            <IconButton icon="trash" label={`Remove load ${i + 1}`} onClick={() => st.removeLoad(l.id)} />
          </div>
          {l.kind === 'point' && <>
            <Num label="Force, downward" value={l.P} kind="force" steps={[100, 25]} min={-BIG} max={BIG} onChange={put('P')} />
            {at('At', 'x')}
          </>}
          {l.kind === 'moment' && <>
            <Num label="Moment, clockwise" value={l.M} kind="momentIn" steps={[10, 10]} min={-BIG} max={BIG} onChange={put('M')} />
            {at('At', 'x')}
          </>}
          {l.kind === 'dist' && <>
            {at('From', 'x0')}
            {at('To', 'x1')}
            <Num label="Load at its start" value={l.w0} kind="dist" steps={[0.5, 25]} min={-1e6} max={1e6} onChange={put('w0')} />
            <Num label="Load at its end" value={l.w1} kind="dist" steps={[0.5, 25]} min={-1e6} max={1e6} onChange={put('w1')} />
          </>}
        </SettingGroup>
      );
    })}
    {errs.length > 0 && <SettingGroup title="Check">{errs.map((e) => <Warn key={e}>{e}</Warn>)}</SettingGroup>}
    <div className="settings-drawer__foot"><Button size="sm" icon="plus" onClick={st.addLoad}>Add a load</Button></div>
  </>;
}
