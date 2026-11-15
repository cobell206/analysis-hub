// The Settings drawer's four tabs for the heat sink: Heat sink (shape and material), Heat load (sources and the time
// profile), Coolant (fluid, flow, duct) and Solver (grid and stepping).
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { NumberField, SelectField, Switch, TextInput } from '../../components/ui/fields.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { useThermal } from '../../state/thermal.js';
import { FIN_LAYOUTS, FIN_TYPES, FLOW_SPECS, FLUIDS, LOADS, MATERIALS, designErrors, finSpacing, isPin, runLength, totalPower } from '../../lib/thermal/design.js';
import { sinkMass, wettedArea } from '../../lib/thermal/geometry.js';
import { FinTypeIcon } from './FinTypeIcon.jsx';
import { timeText } from './format.js';
import { NUMBERS, SOURCE_NUMBERS } from '../../lib/thermal/settings.js';
import { cx, fmt } from '../../lib/format.js';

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
    <SettingGroup title="Fin type" hint={type.hint}>
      <div className="fin-types" role="radiogroup" aria-label="Fin type">
        {FIN_TYPES.map((t) => (
          <button key={t.value} type="button" role="radio" aria-checked={t.value === f.type} className={cx('fin-type', t.value === f.type && 'is-on')} onClick={() => setFinType(t.value)}>
            <FinTypeIcon type={t.value} />
            <span>{t.short}</span>
          </button>
        ))}
      </div>
    </SettingGroup>
    <SettingGroup title="Base">
      <Num path="base.L" label="Length, along the flow" unit="mm" step={5} />
      <Num path="base.W" label="Width, across the flow" unit="mm" step={5} />
      <Num path="base.t" label="Thickness" unit="mm" step={0.5} />
    </SettingGroup>
    <SettingGroup title={pin ? 'Pins' : 'Fins'}>
      <Num path="fin.H" label={pin ? 'Pin height' : 'Fin height'} unit="mm" step={1} />
      {pin ? <>
        <Num path="fin.D" label="Diameter" unit="mm" step={0.5} />
        <Num path="fin.nx" label="Rows, along the flow" unit="" step={1} />
        <Num path="fin.ny" label="Pins per row" unit="" step={1} />
      </> : <>
        <Num path="fin.t" label="Fin thickness" unit="mm" step={0.1} />
        <Num path="fin.N" label="Number of fins" unit="" step={1} />
        {f.type === 'strip' && <Num path="fin.Ls" label="Strip length" unit="mm" step={1} />}
        <Segmented label="Fins across the base" value={f.layout || 'pitch'} onChange={(v) => set('fin.layout', v)}
          options={FIN_LAYOUTS.map((l) => ({ value: l.value, label: l.label, title: l.hint }))} />
      </>}
      <KeyValues items={pin
        ? [['Pitch along / across', `${fmt(sp.SL, 2)} / ${fmt(sp.ST, 2)} mm`], ['Gap between pins', `${fmt(Math.min(sp.gapL, sp.gapT), 2)} mm`], ['Wetted area', `${fmt(wettedArea(d) * 1e4, 0)} cm²`]]
        : [['Fin pitch', `${fmt(sp.pitch, 2)} mm`], ['Gap between fins', `${fmt(sp.gap, 2)} mm`], ['Wetted area', `${fmt(wettedArea(d) * 1e4, 0)} cm²`]]} />
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
    </SettingGroup>
    <SettingGroup title="Material" hint="Conductivity sets how well heat spreads. Density and specific heat set how fast the sink warms up.">
      <SelectField row label="Alloy" value={d.material} options={Object.entries(MATERIALS).map(([k, m]) => [k, m.label])} onChange={(v) => set('material', v)} />
      <KeyValues items={[['Conductivity', `${MATERIALS[d.material].k} W/m·K`], ['Mass', `${fmt(sinkMass(d) * 1000, 0)} g`]]} />
    </SettingGroup>
    <SettingGroup title="Contact" hint="The interface material between each source and the base. A good grease is about 0.05–0.1 K·cm²/W, a gap pad 0.5–1.5.">
      <Num path="tim" label="Interface resistance" unit="K·cm²/W" step={0.05} />
    </SettingGroup>
  </>;
}

export function LoadSettings() {
  const d = useThermal((s) => s.design), st = useThermal.getState(), L = d.load, tauE = useThermal((s) => s.solve.result?.summary.tauE);
  const P = totalPower(d);
  const errs = designErrors(d).filter((e) => /source|heat|hangs/i.test(e));
  const srcNum = (s, key, label, unit, step, lim) => <NumberField row label={label} value={s[key]} unit={unit} step={step} min={lim[0]} max={lim[1]}
    onCommit={(x) => { if (x < lim[0] || x > lim[1]) return `Enter ${lim[0]}–${lim[1]}.`; st.setSource(s.id, key, x); return ''; }} />;
  return <>
    {d.sources.map((s, i) => (
      <SettingGroup key={s.id} title={`Source ${i + 1}`} tag={`${fmt(s.P / (s.w * s.l / 100), 1)} W/cm²`}>
        <div className="source-name">
          <TextInput value={s.name} label="Source name" maxLength={24} onChange={(v) => st.setSource(s.id, 'name', v)} />
          <IconButton icon="trash" label={`Remove ${s.name}`} disabled={d.sources.length < 2} onClick={() => st.removeSource(s.id)} />
        </div>
        {srcNum(s, 'P', 'Power', 'W', 5, LIM.P)}
        {srcNum(s, 'x', 'Center, along the flow', 'mm', 1, LIM.pos)}
        {srcNum(s, 'y', 'Center, across', 'mm', 1, LIM.pos)}
        {srcNum(s, 'l', 'Length, along the flow', 'mm', 1, LIM.size)}
        {srcNum(s, 'w', 'Width, across', 'mm', 1, LIM.size)}
      </SettingGroup>
    ))}
    <div className="settings-drawer__foot"><Button size="sm" icon="plus" onClick={st.addSource}>Add a source</Button></div>
    {(d.sources.length > 1 || errs.length > 0) && <SettingGroup title="All sources">
      {d.sources.length > 1 && <KeyValues items={[['Total power', `${fmt(P, 1)} W`]]} />}
      {errs.map((e) => <Warn key={e}>{e}</Warn>)}
    </SettingGroup>}
    <SettingGroup title="Time profile" hint="Steady solves the final state only. Step holds full power, Pulse drops to idle after the on time, and Cycle repeats full power for the duty fraction of each period.">
      <Segmented label="Load profile" value={L.kind} onChange={(v) => st.set('load.kind', v)} options={LOADS} />
      {L.kind !== 'steady' && <>
        <Switch checked={L.auto} onChange={(v) => st.set('load.auto', v)}>Automatic run length</Switch>
        {L.auto ? <KeyValues items={[['Run length', tauE ? timeText(runLength(L, tauE)) : '…'], ['Time constant τ = E / P', tauE ? timeText(tauE) : '…']]} /> : <Num path="load.tEnd" label="Run length" unit="s" step={30} />}
      </>}
      {L.kind === 'pulse' && <Num path="load.tOn" label="On time" unit="s" step={5} />}
      {L.kind === 'cycle' && <><Num path="load.period" label="Period" unit="s" step={5} /><Num path="load.duty" label="Duty, full power" unit="×" step={0.05} /></>}
      {(L.kind === 'pulse' || L.kind === 'cycle') && <Num path="load.idle" label="Idle power" unit="×" step={0.05} />}
    </SettingGroup>
    <SettingGroup title="Limit" hint="The hottest a source's surface may get. Results are marked against it.">
      <Num path="limit" label="Highest source temperature" unit="°C" step={5} />
    </SettingGroup>
  </>;
}

export function CoolantSettings() {
  const d = useThermal((s) => s.design), st = useThermal.getState(), c = d.coolant;
  const liquid = FLUIDS[c.fluid].liquid, qUnit = liquid ? 'L/min' : 'CFM';
  return <>
    <SettingGroup title="Fluid" hint="Air for a fan-cooled sink, a liquid for a sealed cold plate. Properties follow the temperature along the flow.">
      <SelectField row label="Coolant" value={c.fluid} options={Object.entries(FLUIDS).map(([k, f]) => [k, f.label])} onChange={st.setFluid} />
      <Num path="coolant.Tin" label="Inlet temperature" unit="°C" step={1} />
    </SettingGroup>
    <SettingGroup title="Flow" hint={liquid ? 'A fixed flow, or a pump curve that falls as a parabola from shut-off pressure to free delivery.' : 'Approach velocity is the air speed just upstream, over the sink\'s whole face. A fan curve falls as a parabola from shut-off pressure to free delivery.'}>
      <SelectField row label="Set by" value={c.spec} options={FLOW_SPECS[liquid ? 'liquid' : 'air']} onChange={(v) => st.set('coolant.spec', v)} />
      {c.spec === 'velocity' && <Num path="coolant.U" label="Approach velocity" unit="m/s" step={0.5} />}
      {c.spec === 'flow' && <Num path="coolant.Q" label="Volume flow" unit={qUnit} step={liquid ? 0.5 : 5} />}
      {c.spec === 'fan' && <><Num path="coolant.fan.dp" label="Shut-off pressure" unit="Pa" step={10} /><Num path="coolant.fan.Q" label="Free delivery" unit="CFM" step={5} /></>}
      {c.spec === 'pump' && <><Num path="coolant.pump.dp" label="Shut-off pressure" unit="kPa" step={5} /><Num path="coolant.pump.Q" label="Free delivery" unit="L/min" step={0.5} /></>}
    </SettingGroup>
    {d.fin.type === 'plate' && <SettingGroup title="Inlet flow" hint="Pick Turbulent right behind a fan or past blunt fin edges, otherwise Smooth. Smooth is the cautious choice, with higher temperatures and pressure drop between Re 2300 and 4000.">
      <Segmented label="Inlet flow" value={c.inlet || 'smooth'} onChange={(v) => st.set('coolant.inlet', v)} options={[{ value: 'smooth', label: 'Smooth' }, { value: 'turbulent', label: 'Turbulent (behind a fan)' }]} />
    </SettingGroup>}
    {!liquid && <SettingGroup title="Duct" hint="Ducted forces all the air through the fins; Open leaves room for some to go around. After a ducted sink, a duct that carries on recovers some of the pressure drop.">
      <Segmented label="Duct" value={c.duct} onChange={(v) => st.set('coolant.duct', v)} options={[{ value: 'ducted', label: 'Ducted' }, { value: 'open', label: 'Open, with bypass' }]} />
      {c.duct !== 'open' && <Segmented label="After the sink" value={c.exit || 'free'} onChange={(v) => st.set('coolant.exit', v)} options={[{ value: 'free', label: 'Into open air' }, { value: 'duct', label: 'A duct carries on' }]} />}
      {c.duct === 'open' && <><Num path="coolant.tip" label="Clearance over the fins" unit="mm" step={1} /><Num path="coolant.side" label="Clearance each side" unit="mm" step={1} /></>}
      {c.duct === 'open' && c.spec !== 'velocity' && <Warn>The flow is taken over the sink's face and the clearances around it.</Warn>}
    </SettingGroup>}
  </>;
}

export function SolverSettings() {
  const res = useThermal((s) => s.design.solver.res), r = useThermal((s) => s.solve.result);
  return <>
    <SettingGroup title="Grid" hint="Coarse for quick changes, Fine for the last check. Normal and Fine should agree to well under a degree.">
      <Segmented label="Grid" value={res} onChange={(v) => useThermal.getState().set('solver.res', v)} options={[{ value: 'coarse', label: 'Coarse' }, { value: 'normal', label: 'Normal' }, { value: 'fine', label: 'Fine' }]} />
      {r && <KeyValues items={[
        ['Unknowns', r.stats.unknowns.toLocaleString()],
        ['Steady solve', `${fmt(r.stats.msSteady, 0)} ms`],
        ['Transient', r.stats.steps ? `${r.stats.steps} steps, ${fmt(r.stats.msTransient, 0)} ms` : 'none (steady load)'],
      ]} />}
    </SettingGroup>
  </>;
}
