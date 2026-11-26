// The CFD set-up in the Setup drawer, with readout rows sized before the CAD and mesh estimate arrive: the physics
// and its conditions, the part, how it sits in the duct, the duct and the mesh.
import { useRef } from 'react';
import { Button } from '../../components/ui/Button.jsx';
import { KeyValues, Ph, Status } from '../../components/ui/display.jsx';
import { NumberField } from '../../components/ui/fields.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { PickerField } from '../../components/ui/Picker.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { cx } from '../../lib/format.js';
import { AXES, placement } from '../../lib/cfd/placement.js';
import { openFile, setSetup, usePart } from '../../state/part.js';
import { useNeedsSignIn } from '../../state/auth.js';
import { SettingGroup } from '../settings/SettingGroup.jsx';

const PHYSICS = [{ value: 'heat', label: 'Heat' }, { value: 'drag', label: 'Drag' }];
const MOUNTS = {
  heat: [{ value: 'floor', label: 'Floor' }, { value: 'float', label: 'Floating' }],
  drag: [{ value: 'floor', label: 'Ground' }, { value: 'float', label: 'Free air' }],
};
const MARGINS = [['up', 'Upstream'], ['down', 'Downstream'], ['side', 'Side'], ['top', 'Top']];
const LEVELS = [['draft', 'Draft'], ['standard', 'Standard'], ['fine', 'Fine']];
const integer = new Intl.NumberFormat();
const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const millions = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hours = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 2 });
// cells as a short count with its unit: 70k cells, 1.3M cells
const cellCount = (n) => `${n < 1e6 ? `${integer.format(Math.round(n / 1e4) * 10)}k` : `${millions.format(n / 1e6)}M`} cells`;
const duration = (minutes) => minutes < 60 ? `${integer.format(Math.round(minutes))} min` : `${hours.format(minutes / 60)} h`;

// A signed axis; the other axis's line can't be picked.
function AxisField({ label, value, other, onChange }) {
  const axisOf = (axis) => axis.at(-1).toLowerCase();
  const selected = value.startsWith('-') ? `-${axisOf(value)}` : `+${axisOf(value)}`;
  const options = AXES.map((axis) => ({ value: axis, label: axis.replace('-', '−'), disabled: axisOf(axis) === axisOf(other) }));
  return <PickerField row label={label} value={selected} options={options} onChange={onChange} />;
}

// The part: its file beside the button that opens another, then what it is.
function Geometry({ part, dimensions, uploading }) {
  // (an upload goes to the server: hosted, it needs the user signed in)
  const file = useRef(null), signedOut = useNeedsSignIn(), loading = uploading ? 'is-loading' : undefined;
  const extent = dimensions && `${dimensions.map((v) => v >= 100 ? integer.format(Math.round(v)) : number.format(v)).join(' × ')} mm`;
  return <SettingGroup title="Geometry" tag={warningTip('Geometry', part?.problems)}>
    <div className={cx('field field--row', loading)} aria-busy={uploading || undefined}>
      <div className="cfd-file" title={part?.name}>{part?.name ?? <Ph n={15} />}</div>
      <Button className="cfd-open" icon="upload" disabled={uploading || signedOut} title={signedOut ? 'Sign in to upload' : undefined} onClick={() => file.current.click()}>Open CAD</Button>
      <input ref={file} type="file" accept=".step,.stp,.stl" hidden onChange={(e) => {
        const picked = e.target.files[0];
        if (picked) openFile(picked);
        e.target.value = '';
      }} />
    </div>
    <KeyValues className={loading} items={[
      ['Triangles', part && integer.format(part.triangles)],
      ['L × W × H', extent ?? <Ph n={15} />],
      ['Surface', part && <SurfaceState closed={part.closed} />],
    ]} />
  </SettingGroup>;
}

// The one part problem that blocks a run, as a row that is always present; its detail is in the group's warnings.
function SurfaceState({ closed }) {
  return <span className="cfd-surface"><Status state={closed ? 'good' : 'crit'} size="sm" />{closed ? 'Closed' : 'Needs repair'}</span>;
}

function warningTip(label, warnings) {
  const unique = [...new Set(warnings)];
  if (!unique.length) return null;
  const count = unique.length;
  return <InfoTip tone="warn" icon="alert" label={`${count} ${label} ${count === 1 ? 'warning' : 'warnings'}`}>
    <span className="cfd-settings-warnings">
      {unique.map((warning) => <span key={warning}>{warning}</span>)}
    </span>
  </InfoTip>;
}

// One choice on a card of its own: each fidelity shows its cells and run time beside the others', and the choice
// stays usable before there is a part (the duct's rows do not).
function Mesh({ fidelity, plan, planning }) {
  const options = LEVELS.map(([value, label]) => {
    const level = plan?.levels?.[value];
    return { value, label: <>
      {label}
      <span className="cfd-mesh__estimate">{level ? cellCount(level.cells) : <Ph n={8} />}</span>
      <span className="cfd-mesh__estimate">{level ? duration(level.minutes) : <Ph />}</span>
    </> };
  });
  const warnings = plan && [...plan.warnings, ...(plan.levels?.[fidelity]?.warnings ?? [])];
  return <SettingGroup title="Mesh" tag={warningTip('Mesh', warnings)}>
    <div aria-busy={planning || undefined} className={planning ? 'cfd-mesh is-loading' : 'cfd-mesh'}>
      <Segmented label="Mesh fidelity" value={fidelity} options={options} onChange={(value) => setSetup({ fidelity: value })} />
    </div>
  </SettingGroup>;
}

export function CfdSettings() {
  const part = usePart((s) => s.part), uploading = usePart((s) => s.uploading), setup = usePart((s) => s.setup);
  const plan = usePart((s) => s.plan), planning = usePart((s) => s.uploading || s.planning);
  let place = plan?.place;
  if (part && !place) {
    try { place = placement(part.bounds, { ...setup, margins: undefined }); } catch { /* a degenerate CAD part has no duct */ }
  }
  const dimensions = place?.dimensions ?? part?.bounds.hi.map((v, i) => v - part.bounds.lo[i]);
  return <>
    {/* the page's mode first, with the conditions it is solved at (a heat run's power) */}
    <SettingGroup title="Physics">
      <Segmented label="Physics" value={setup.physics} options={PHYSICS} onChange={(physics) => setSetup({ physics })} />
      <NumberField row label="Air speed" unit="m/s" value={setup.U} step={0.1} onCommit={(U) => setSetup({ U })} />
      {setup.physics === 'heat' && <NumberField row label="Power" unit="W" value={setup.W} step={1} onCommit={(W) => setSetup({ W })} />}
    </SettingGroup>
    <Geometry part={part} dimensions={dimensions} uploading={uploading} />
    <fieldset className="cfd-part-settings" aria-label="Part settings" disabled={!part}>
      <SettingGroup title="Orientation">
        <AxisField label="Flow axis" value={setup.flow} other={setup.up} onChange={(flow) => setSetup({ flow })} />
        <AxisField label="Up axis" value={setup.up} other={setup.flow} onChange={(up) => setSetup({ up })} />
        <PickerField row label="Mount" value={setup.mount} options={MOUNTS[setup.physics]} onChange={(mount) => setSetup({ mount })} />
      </SettingGroup>
      <SettingGroup title="Duct">
        {MARGINS.map(([key, label]) => <NumberField key={key} row label={label} unit="mm" step={1}
          value={Math.round(setup.margins?.[key] ?? place?.margins[key])} onCommit={(value) => setSetup({ margins: { [key]: value } })} />)}
      </SettingGroup>
    </fieldset>
    <Mesh fidelity={setup.fidelity} plan={plan} planning={planning} />
  </>;
}
