// The Setup drawer's four tabs for the heat sink: Heat sink (shape and material), Heat load (the sources, their
// interface and limit), Coolant (fluid, flow, duct) and Solver (the time profile and grid).
import { useId } from 'react';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { Field, NumberField, Switch, TextInput } from '../../components/ui/fields.jsx';
import { PickerField } from '../../components/ui/Picker.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_LAYOUTS, FIN_TYPES, FLOW_SPECS, FLUIDS, LOADS, MATERIALS, designErrors, finSpacing, isPin, runLength, totalPower } from '../../lib/thermal/design.js';
import { sinkMass, wettedArea } from '../../lib/thermal/geometry.js';
import { FinTypeIcon } from './FinTypeIcon.jsx';
import { timeText } from './format.js';
import { NUMBERS, SOURCE_NUMBERS } from '../../lib/thermal/settings.js';
import { fmt } from '../../lib/format.js';

const FIN_OPTIONS = FIN_TYPES.map(({ value, label }) => ({ value, label, icon: <FinTypeIcon type={value} /> }));
const MATERIAL_OPTIONS = Object.entries(MATERIALS).map(([value, { label }]) => ({ value, label }));
const FLUID_OPTIONS = Object.entries(FLUIDS).map(([value, { label }]) => ({ value, label }));
const FLOW_OPTIONS = Object.fromEntries(Object.entries(FLOW_SPECS).map(([fluid, specs]) =>
  [fluid, specs.map(([value, label]) => ({ value, label }))]));
const INLET_OPTIONS = [{ value: 'smooth', label: 'Smooth' }, { value: 'turbulent', label: 'Turbulent (behind a fan)' }];
const OUTLET_OPTIONS = [{ value: 'free', label: 'Into open air' }, { value: 'duct', label: 'A duct carries on' }];
const GRID_OPTIONS = [{ value: 'coarse', label: 'Coarse' }, { value: 'normal', label: 'Normal' }, { value: 'fine', label: 'Fine' }];

// [min, max] of each typed input: the shared catalog (lib/thermal/settings), so the page and the agents' tools
// refuse the same values
const LIM = {
  ...Object.fromEntries(NUMBERS.map(([p, , , a, b]) => [p, [a, b]])),
  ...Object.fromEntries(SOURCE_NUMBERS.map(([k, , , a, b]) => [k === 'P' ? 'P' : k, [a, b]])),
  pos: [0, 400], size: [1, 400],
};
const INTS = new Set(NUMBERS.filter((n) => n[5]).map((n) => n[0]));

// One setting row bound to a path in the design: label left, number right.
function Num({ path, label, unit, step, limits = LIM[path] }) {
  const v = useThermal((s) => path.split('.').reduce((o, k) => o[k], s.design));
  const [min, max] = limits;
  return <NumberField row label={label} value={v} unit={unit} min={min} max={max} step={step}
    onCommit={(x) => {
      if (x < min || x > max) return `Enter ${min}–${max}.`;
      if (INTS.has(path) && !Number.isInteger(x)) return 'Enter a whole number.';
      useThermal.getState().set(path, x);
      return '';
    }} />;
}
const Warn = ({ children }) => <StatusNote state="warn" label="Caution">{children}</StatusNote>;

export function SinkSettings() {
  const d = useThermal((s) => s.design), { set, setFinType } = useThermal.getState();
  const f = d.fin, sp = finSpacing(d), pin = isPin(f.type), errs = designErrors(d).filter((e) => !/source|heat/i.test(e));
  const type = FIN_TYPES.find((t) => t.value === f.type);
  return <>
    <SettingGroup title="Base" hint="The alloy is used for the base and fins. Conductivity sets how well heat spreads. Density and specific heat set how fast the sink warms up.">
      <Num path="base.L" label="Length, along the flow" unit="mm" step={5} />
      <Num path="base.W" label="Width, across the flow" unit="mm" step={5} />
      <Num path="base.t" label="Thickness" unit="mm" step={0.5} />
      <PickerField row label="Alloy" value={d.material} options={MATERIAL_OPTIONS} onChange={(v) => set('material', v)} />
      <KeyValues items={[['Conductivity', `${MATERIALS[d.material].k} W/m·K`], ['Mass', `${fmt(sinkMass(d) * 1000, 0)} g`]]} />
    </SettingGroup>
    <SettingGroup title={pin ? 'Pins' : 'Fins'} hint={pin ? type.hint : `${type.hint} Even pitch leaves half a gap at each edge. Flush puts the outer fins at the edges.`}>
      <PickerField row label="Type" value={f.type} options={FIN_OPTIONS} onChange={setFinType} />
      <Num path="fin.H" label="Height" unit="mm" step={1} />
      {pin ? <>
        <Num path="fin.D" label="Diameter" unit="mm" step={0.5} />
        <Num path="fin.nx" label="Rows, along the flow" unit="" step={1} />
        <Num path="fin.ny" label="Pins per row" unit="" step={1} />
      </> : <>
        <Num path="fin.t" label="Thickness" unit="mm" step={0.1} />
        <Num path="fin.N" label="Count" unit="" step={1} />
        {f.type === 'strip' && <Num path="fin.Ls" label="Strip length" unit="mm" step={1} />}
        <PickerField row label="Layout" value={f.layout || 'pitch'} onChange={(v) => set('fin.layout', v)} options={FIN_LAYOUTS} />
      </>}
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
      <KeyValues items={pin
        ? [['Pitch along / across', `${fmt(sp.SL, 2)} / ${fmt(sp.ST, 2)} mm`], ['Gap between pins', `${fmt(Math.min(sp.gapL, sp.gapT), 2)} mm`], ['Wetted area', `${fmt(wettedArea(d) * 1e4, 0)} cm²`]]
        : [['Fin pitch', `${fmt(sp.pitch, 2)} mm`], ['Gap between fins', `${fmt(sp.gap, 2)} mm`], ['Wetted area', `${fmt(wettedArea(d) * 1e4, 0)} cm²`]]} />
    </SettingGroup>
  </>;
}

export function LoadSettings() {
  const d = useThermal((s) => s.design), st = useThermal.getState(), id = useId();
  const errs = designErrors(d).filter((e) => /source|heat|hangs/i.test(e));
  const srcNum = (s, key, label, unit, step, lim) => <NumberField row label={label} value={s[key]} unit={unit} step={step} min={lim[0]} max={lim[1]}
    onCommit={(x) => { if (x < lim[0] || x > lim[1]) return `Enter ${lim[0]}–${lim[1]}.`; st.setSource(s.id, key, x); return ''; }} />;
  return <>
    {d.sources.map((s, i) => (
      <SettingGroup key={s.id} title={`Source ${i + 1}`} tag={`${fmt(s.P / (s.w * s.l / 100), 1)} W/cm²`} actions={
        <IconButton variant="ghost" icon="trash" label={`Remove source ${i + 1}`} disabled={d.sources.length <= 1} onClick={() => st.removeSource(s.id)} />
      }>
        <Field row label="Name" htmlFor={`${id}-${s.id}`}>
          <TextInput id={`${id}-${s.id}`} value={s.name} maxLength={24} onChange={(v) => st.setSource(s.id, 'name', v)} />
        </Field>
        {srcNum(s, 'P', 'Power', 'W', 5, LIM.P)}
        {srcNum(s, 'x', 'Center, along the flow', 'mm', 1, LIM.pos)}
        {srcNum(s, 'y', 'Center, across', 'mm', 1, LIM.pos)}
        {srcNum(s, 'l', 'Length, along the flow', 'mm', 1, LIM.size)}
        {srcNum(s, 'w', 'Width, across', 'mm', 1, LIM.size)}
      </SettingGroup>
    ))}
    <Button className="setting-add" icon="plus" onClick={st.addSource}>Add source</Button>
    <SettingGroup title="All sources" hint="Interface resistance: the interface material between each source and the base; a good grease is about 0.05–0.1 K·cm²/W, a gap pad 0.5–1.5. Temperature limit: the hottest a source's surface may get; results are marked against it.">
      <Num path="tim" label="Interface resistance" unit="K·cm²/W" step={0.05} />
      <Num path="limit" label="Temperature limit" unit="°C" step={5} />
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
      {/* (one source's power is its own row already) */}
      {d.sources.length > 1 && <KeyValues items={[['Total power', `${fmt(totalPower(d), 1)} W`]]} />}
    </SettingGroup>
  </>;
}

export function CoolantSettings() {
  const d = useThermal((s) => s.design), st = useThermal.getState(), c = d.coolant;
  const liquid = FLUIDS[c.fluid].liquid, qUnit = liquid ? 'L/min' : 'CFM', inlet = d.fin.type === 'plate';
  const flowHint = liquid ? 'A fixed flow, or a pump curve that falls as a parabola from shut-off pressure to free delivery.' : 'Approach velocity is the air speed just upstream, over the sink\'s whole face. A fan curve falls as a parabola from shut-off pressure to free delivery.';
  return <>
    <SettingGroup title="Fluid" hint="Air for a fan-cooled sink, a liquid for a sealed cold plate. Properties follow the temperature along the flow.">
      <PickerField row label="Coolant" value={c.fluid} options={FLUID_OPTIONS} onChange={st.setFluid} />
      <Num path="coolant.Tin" label="Inlet temperature" unit="°C" step={1} />
    </SettingGroup>
    <SettingGroup title="Flow" hint={inlet ? `${flowHint} Pick Turbulent right behind a fan or past blunt fin edges. Smooth gives higher temperatures and pressure drop between Re 2300 and 4000.` : flowHint}>
      <PickerField row label="Set by" value={c.spec} options={FLOW_OPTIONS[liquid ? 'liquid' : 'air']} onChange={(v) => st.set('coolant.spec', v)} />
      {c.spec === 'velocity' && <Num path="coolant.U" label="Approach velocity" unit="m/s" step={0.5} />}
      {c.spec === 'flow' && <Num path="coolant.Q" label="Volume flow" unit={qUnit} step={liquid ? 0.5 : 5} />}
      {c.spec === 'fan' && <><Num path="coolant.fan.dp" label="Shut-off pressure" unit="Pa" step={10} /><Num path="coolant.fan.Q" label="Free delivery" unit="CFM" step={5} /></>}
      {c.spec === 'pump' && <><Num path="coolant.pump.dp" label="Shut-off pressure" unit="kPa" step={5} /><Num path="coolant.pump.Q" label="Free delivery" unit="L/min" step={0.5} /></>}
      {inlet && <PickerField row label="Inlet regime" value={c.inlet || 'smooth'} onChange={(v) => st.set('coolant.inlet', v)} options={INLET_OPTIONS} />}
    </SettingGroup>
    {!liquid && <SettingGroup title="Duct" hint="Ducted forces all the air through the fins; Open leaves room for some to go around. After a ducted sink, a duct that carries on recovers some of the pressure drop.">
      <Segmented label="Duct configuration" value={c.duct} onChange={(v) => st.set('coolant.duct', v)} options={[{ value: 'ducted', label: 'Ducted' }, { value: 'open', label: 'Open, with bypass' }]} />
      {c.duct !== 'open' && <PickerField row label="Outlet" value={c.exit || 'free'} onChange={(v) => st.set('coolant.exit', v)} options={OUTLET_OPTIONS} />}
      {c.duct === 'open' && <><Num path="coolant.tip" label="Clearance over the fins" unit="mm" step={1} /><Num path="coolant.side" label="Clearance each side" unit="mm" step={1} /></>}
      {c.duct === 'open' && c.spec !== 'velocity' && <Warn>The flow is taken over the sink's face and the clearances around it.</Warn>}
    </SettingGroup>}
  </>;
}

export function SolverSettings() {
  const d = useThermal((s) => s.design), r = useThermal((s) => s.solve.result), { set } = useThermal.getState();
  const L = d.load, tauE = r?.summary.tauE, stats = r?.stats;
  return <SettingGroup title="Solver" hint="Steady solves the final state only. Step holds full power, Pulse drops to idle after the on time, and Cycle repeats full power for the duty fraction of each period. Use a coarse grid for quick changes and a fine grid for the last check.">
    <Segmented label="Load profile" value={L.kind} onChange={(v) => set('load.kind', v)} options={LOADS} />
    <PickerField row label="Grid resolution" value={d.solver.res} onChange={(v) => set('solver.res', v)} options={GRID_OPTIONS} />
    {L.kind !== 'steady' && <>
      <Switch checked={L.auto} onChange={(v) => set('load.auto', v)}>Automatic run length</Switch>
      {!L.auto && <Num path="load.tEnd" label="Run length" unit="s" step={30} />}
    </>}
    {L.kind === 'pulse' && <Num path="load.tOn" label="On time" unit="s" step={5} />}
    {L.kind === 'cycle' && <><Num path="load.period" label="Period" unit="s" step={5} /><Num path="load.duty" label="Duty, full power" unit="×" step={0.05} /></>}
    {(L.kind === 'pulse' || L.kind === 'cycle') && <Num path="load.idle" label="Idle power" unit="×" step={0.05} />}
    <KeyValues items={[
      ...(L.kind !== 'steady' && L.auto ? [['Run length', tauE ? timeText(runLength(L, tauE)) : null], ['Time constant τ = E / P', tauE ? timeText(tauE) : null]] : []),
      ['Unknowns', stats && stats.unknowns.toLocaleString()],
      ['Steady solve', stats && `${fmt(stats.msSteady, 0)} ms`],
      ['Transient', stats ? (stats.steps ? `${stats.steps} steps, ${fmt(stats.msTransient, 0)} ms` : 'None (steady load)') : null],
    ]} />
  </SettingGroup>;
}
