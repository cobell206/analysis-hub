// The Settings drawer: every typed input of the page on screen, in tabs, beside the page (which makes room for it on
// wide windows). Opened by the gear in the page's title row.
import { useDrawer } from '../../hooks/useDrawer.js';
import { IconButton } from '../../components/ui/Button.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';
import { CoolantSettings, LoadSettings, SinkSettings, SolverSettings } from '../thermal/ThermalSettings.jsx';
import { CfdSettings } from '../cfd/CfdSettings.jsx';
import { BeamSettings, LoadSettings as BeamLoads } from '../beam/BeamSettings.jsx';
import { JointLoads, JointSettings, TightenSettings } from '../joint/JointSettings.jsx';
import { useJoint } from '../../state/joint.js';

export function SettingsButton({ className, size }) {
  const open = useSettingsDrawer((s) => s.open);
  return <IconButton className={className} size={size} icon="settings" label={open ? 'Close settings' : 'Settings'} aria-expanded={open} aria-controls="settings-drawer" onClick={() => useSettingsDrawer.getState().setOpen(!open)} />;
}

const TABS = {
  cfd: [{ value: 'cfd', label: 'CFD' }],
  thermal: [
    { value: 'sink', label: 'Heat sink' },
    { value: 'load', label: 'Heat load' },
    { value: 'coolant', label: 'Coolant' },
    { value: 'solver', label: 'Solver' },
  ],
  beam: [
    { value: 'beam', label: 'Beam' },
    { value: 'loads', label: 'Loads' },
  ],
  // (a pinned joint has no tightening)
  joint: [
    { value: 'joint', label: 'Joint' },
    { value: 'tighten', label: 'Tightening', only: 'bolt' },
    { value: 'joint-loads', label: 'Loads' },
  ],
};
const HELP = 'Every change is solved at once and saved on this device.';

export function SettingsDrawer({ page = 'thermal' }) {
  const { open, section: picked, setSection } = useSettingsDrawer();
  // the tab picked, if this page has it: else its first
  const kind = useJoint((s) => s.design.kind);
  const tabs = TABS[page].filter((t) => !t.only || t.only === kind), section = tabs.some((t) => t.value === picked) ? picked : tabs[0].value;
  const close = () => useSettingsDrawer.getState().setOpen(false);
  const { shown, closing, closeRef } = useDrawer(open, close);
  return (
    <aside id="settings-drawer" className={`settings-drawer glass${open ? ' is-open' : ''}${closing ? ' is-closing' : ''}`} role="dialog" aria-label="Settings" hidden={!shown} inert={closing || undefined}>
      <header className="settings-drawer__head">
        <div className="settings-drawer__title"><h2>Settings</h2>{page !== 'cfd' && <InfoTip label="Settings">{HELP}</InfoTip>}</div>
        <IconButton ref={closeRef} icon="close" label="Close settings" onClick={close} />
      </header>
      {page !== 'cfd' && <div className="settings-drawer__sections"><Segmented label="Settings section" value={section} onChange={setSection} options={tabs} /></div>}
      <div className="settings-drawer__body">
        {section === 'cfd' && <CfdSettings />}
        {section === 'sink' && <SinkSettings />}
        {section === 'load' && <LoadSettings />}
        {section === 'coolant' && <CoolantSettings />}
        {section === 'solver' && <SolverSettings />}
        {section === 'beam' && <BeamSettings />}
        {section === 'loads' && <BeamLoads />}
        {section === 'joint' && <JointSettings />}
        {section === 'tighten' && <TightenSettings />}
        {section === 'joint-loads' && <JointLoads />}
      </div>
    </aside>
  );
}
