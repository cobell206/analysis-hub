// The Stress page's Setup tabs: Part (the STEP file, its material and the mesh), Supports (the faces held still) and
// Loads (the load case on show and its forces and pressures). A card's Faces button sends the view's clicks to it.
import { useRef } from 'react';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, Ph } from '../../components/ui/display.jsx';
import { Field, NumberField, Switch, TextInput } from '../../components/ui/fields.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { PickerField } from '../../components/ui/Picker.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { cx } from '../../lib/format.js';
import { areaOf, axisOf, facesOf, facesText, normalOf } from '../../lib/fea/faces.js';
import { MATERIALS } from '../../lib/fea/materials.js';
import { caseTitle, forceVector, materialKey, MAX_CASES, MAX_ITEMS, meshEstimate, meshSize, OFFERED } from '../../lib/fea/setup.js';
import { addCase, addLoad, addSupport, openFile, pickCase, removeCase, removeLoad, removeSupport, setCase, setLoad, setMaterial, setMesh, setSupport, setTarget, useFea } from '../../state/fea.js';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { areaText, countText, durationText, numberText, plainText, vectorText } from './format.js';

const NAME_MAX = 48;
const above = (least, what) => (commit) => (v) => (v > least ? commit(v) : `${what} must be above ${least}.`);

function Geometry() {
  const file = useRef(null), part = useFea((s) => s.part), uploading = useFea((s) => s.uploading), loading = uploading ? 'is-loading' : undefined;
  const { problems = [] } = part ?? {};
  return <SettingGroup title="Geometry" tag={problems.length > 0 && <InfoTip tone="warn" icon="alert" label={`${problems.length} geometry ${problems.length === 1 ? 'warning' : 'warnings'}`}>
    <span className="cfd-settings-warnings">{problems.map((text) => <span key={text}>{text}</span>)}</span>
  </InfoTip>}>
    <div className={cx('field field--row', loading)} aria-busy={uploading || undefined}>
      <div className="cfd-file" title={part?.name}>{part?.name ?? <Ph n={15} />}</div>
      <Button className="cfd-open" icon="upload" disabled={uploading} onClick={() => file.current.click()}>Open STEP</Button>
      <input ref={file} type="file" accept=".step,.stp" hidden onChange={(e) => {
        if (e.target.files[0]) openFile(e.target.files[0]);
        e.target.value = '';
      }} />
    </div>
    <KeyValues className={loading} items={[
      ['Faces', part && String(part.faces.length)],
      ['Size', part ? `${part.size.map(plainText).join(' × ')} mm` : <Ph n={15} />],
      ['Volume', part && `${plainText(part.volume / 1000)} cm³`],
    ]} />
  </SettingGroup>;
}

function Material() {
  const { material } = useFea((s) => s.setup), key = materialKey(material), custom = key === 'custom';
  // (an agent's study may name a material the list leaves out)
  const keys = custom || OFFERED.includes(key) ? OFFERED : [key, ...OFFERED];
  const set = (patch) => setMaterial({ ...material, ...patch });
  return <SettingGroup title="Material">
    <PickerField row label="Grade" value={key} options={[...keys.map((value) => ({ value, label: MATERIALS[value].name })), { value: 'custom', label: 'Custom' }]}
      onChange={(value) => (value === 'custom' ? set({ name: 'Custom' }) : setMaterial(MATERIALS[value]))} />
    {custom
      ? <>
          <NumberField row label="Young's modulus" unit="GPa" value={material.E / 1000} step={1} onCommit={above(0, 'The modulus')((E) => set({ E: E * 1000 }))} />
          <NumberField row label="Poisson's ratio" value={material.nu} step={0.01} min={0} max={0.49} onCommit={(nu) => (nu >= 0 && nu <= 0.49 ? set({ nu }) : 'From 0 to 0.49.')} />
          <NumberField row label="Yield strength" unit="MPa" value={material.yield ?? NaN} step={5} onCommit={above(0, 'The yield strength')((v) => set({ yield: v }))} />
          <NumberField row label="Density" unit="g/cm³" value={material.density ?? NaN} step={0.1} onCommit={above(0, 'The density')((density) => set({ density }))} />
        </>
      : <KeyValues items={[["Young's modulus", `${plainText(material.E / 1000)} GPa`], ["Poisson's ratio", String(material.nu)],
          ['Yield strength', `${numberText(material.yield, 0)} MPa`], ['Density', `${material.density} g/cm³`]]} />}
  </SettingGroup>;
}

const MESH = 'The part is filled with elements of about this size, smaller where it curves. Stress is found better with more of them across a wall, at the cost of time and memory.';
function Mesh() {
  const part = useFea((s) => s.part), setup = useFea((s) => s.setup), size = meshSize(setup, part);
  const { check } = setup.mesh, plan = meshEstimate(part, size, check), limits = part?.mesh;
  return <SettingGroup title="Mesh" hint={MESH}>
    <NumberField row label="Element size" unit="mm" value={size ?? NaN} step={size < 2 ? 0.1 : 0.5} min={limits?.min} max={limits?.max}
      onCommit={(v) => (limits && !(v >= limits.min && v <= limits.max) ? `From ${limits.min} to ${limits.max} mm for this part.` : setMesh({ size: v }))} />
    <Switch checked={check} onChange={(on) => setMesh({ check: on })}>Check on a finer mesh</Switch>
    <KeyValues items={[
      ['Elements across a wall', plan && `~${numberText(plan.across, 1)}`],
      ['Elements', plan && `~${countText(plan.elements)}`],
      ['Run time', plan && durationText(plan.seconds)],
    ]} />
  </SettingGroup>;
}

export function FeaPart() { return <><Geometry /><Material /><Mesh /></>; }

// The faces a card holds: its button sends the clicks in the view to it, until it is pressed again. On a window where
// the drawer covers the view, it makes way.
function FacesRow({ kind, index, faces }) {
  const target = useFea((s) => s.target), part = useFea((s) => s.part), on = target?.kind === kind && target.index === index;
  const toggle = () => {
    setTarget(on ? null : { kind, index });
    const { wide, setOpen } = useSettingsDrawer.getState();
    if (!on && !wide) setOpen(false);
  };
  return <Field row label="Faces">
    <Button className="fea-faces" disabled={!part} aria-pressed={on} title={facesText(part, faces) ?? undefined} onClick={toggle}>
      <span>{facesText(part, faces) ?? 'Pick'}</span>
    </Button>
  </Field>;
}
const NameRow = ({ value, onChange }) => <Field row label="Name"><TextInput label="Name" value={value} maxLength={NAME_MAX} onChange={onChange} /></Field>;

const HELD = 'A held face cannot move in any direction. Stress climbs without limit along its edges, so peaks there are left out of the factor of safety.';
export function FeaSupports() {
  const part = useFea((s) => s.part), { supports } = useFea((s) => s.setup);
  return <>
    {supports.map(({ name, faces }, i) => (
      <SettingGroup key={i} title={`Support ${i + 1}`} hint={i === 0 ? HELD : undefined}
        actions={<IconButton variant="ghost" icon="trash" label={`Remove support ${i + 1}`} disabled={supports.length === 1} onClick={() => removeSupport(i)} />}>
        <NameRow value={name} onChange={(name) => setSupport(i, { name })} />
        <FacesRow kind="support" index={i} faces={faces} />
        <KeyValues items={[['Area', faces.length > 0 && part ? areaText(areaOf(facesOf(part, faces))) : null]]} />
      </SettingGroup>
    ))}
    <Button className="setting-add" icon="plus" disabled={supports.length >= MAX_ITEMS} onClick={() => addSupport()}>Add support</Button>
  </>;
}

const TYPES = [{ value: 'force', label: 'Force' }, { value: 'pressure', label: 'Pressure' }];
const AXES = ['X', 'Y', 'Z'];
function Load({ load, i, only }) {
  const part = useFea((s) => s.part), faces = facesOf(part, load.faces), area = faces.length ? areaOf(faces) : null, set = (patch) => setLoad(i, patch);
  const pressure = load.type === 'pressure', vector = pressure ? null : forceVector(load, faces);
  const directions = [{ value: 'xyz', label: 'Components' }, { value: 'normal', label: 'Into the face', disabled: !normalOf(faces) }, { value: 'axis', label: 'Along the axis', disabled: !axisOf(faces) }];
  // (a new way to give the same force starts from its size)
  const turn = (by) => set({ by, ...(by !== 'xyz' && load.by === 'xyz' ? { size: Number(Math.hypot(...load.vector).toPrecision(6)) } : {}) });
  return <SettingGroup title={`Load ${i + 1}`} actions={<IconButton variant="ghost" icon="trash" label={`Remove load ${i + 1}`} disabled={only} onClick={() => removeLoad(i)} />}>
    <Segmented label="Load type" options={TYPES} value={load.type} onChange={(type) => set({ type })} />
    <NameRow value={load.name} onChange={(name) => set({ name })} />
    <FacesRow kind="load" index={i} faces={load.faces} />
    {pressure ? <NumberField row label="Pressure" unit="MPa" value={load.value} step={0.1} onCommit={(value) => set({ value })} /> : <>
      <PickerField row label="Direction" value={load.by} options={directions} onChange={turn} />
      {load.by === 'xyz'
        ? AXES.map((axis, k) => <NumberField key={axis} row label={`Force ${axis}`} unit="N" value={load.vector[k]} step={10} onCommit={(v) => set({ vector: load.vector.map((x, j) => (j === k ? v : x)) })} />)
        : <NumberField row label="Magnitude" unit="N" value={load.size} step={10} onCommit={(size) => set({ size })} />}
    </>}
    <KeyValues items={[['Area', area && areaText(area)],
      pressure ? ['Pressure × area', area && load.value ? `${numberText(load.value * area, 0)} N` : null]
        : load.by === 'xyz' ? ['Magnitude', vector?.some(Boolean) ? `${numberText(Math.hypot(...vector), 0)} N` : null]
          : ['X, Y, Z', vector?.some(Boolean) ? vectorText(vector) : null]]} />
  </SettingGroup>;
}

const CASES = 'Each load case is solved on its own, with the same part, material and supports.';
export function FeaLoads() {
  const { cases } = useFea((s) => s.setup), index = Math.min(useFea((s) => s.caseIndex), cases.length - 1), { name, loads } = cases[index];
  return <>
    <SettingGroup title="Load case" hint={CASES} tag={`${index + 1} of ${cases.length}`}
      actions={<IconButton variant="ghost" icon="trash" label={`Remove ${caseTitle(cases[index], index)}`} disabled={cases.length === 1} onClick={removeCase} />}>
      <PickerField row label="Case" value={index} options={cases.map((c, value) => ({ value, label: caseTitle(c, value) }))} onChange={pickCase} />
      <NameRow value={name} onChange={(name) => setCase({ name })} />
    </SettingGroup>
    {loads.map((load, i) => <Load key={`${index}-${i}`} load={load} i={i} only={loads.length === 1} />)}
    <Button className="setting-add" icon="plus" disabled={loads.length >= MAX_ITEMS} onClick={() => addLoad()}>Add load</Button>
    <Button className="setting-add" icon="plus" disabled={cases.length >= MAX_CASES} onClick={addCase}>Add load case</Button>
  </>;
}
