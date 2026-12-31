// The Setup drawer: every typed input, in tabs, beside the page (which makes room for it on wide windows), and on a
// narrower window, where it covers the bar at the window's top right, the design on the page as its first card
// (components/layout TitleRow). Opened and closed by Setup in that bar (Pages).
import { useDrawer } from '../../hooks/useDrawer.js';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { Tabs } from '../../components/ui/Tabs.jsx';
import { setCardSlot, useSettingsDrawer } from '../../state/settingsDrawer.js';
import { CoolantSettings, LoadSettings, SinkSettings, SolverSettings } from '../thermal/ThermalSettings.jsx';
import { CfdSettings } from '../cfd/CfdSettings.jsx';
import { FeaLoads, FeaPart, FeaSupports } from '../fea/FeaSettings.jsx';
import { BeamSettings, LoadSettings as BeamLoads } from '../beam/BeamSettings.jsx';
import { JointLoads, JointSettings, TightenSettings } from '../joint/JointSettings.jsx';
import { useJoint } from '../../state/joint.js';
import { DEMO } from '../../lib/demo.js';

// (in view with the drawer open only on a wide window, where it shows pressed; on a narrower one the drawer covers it
// and its own close button shuts it)
export function SettingsButton({ open = false }) {
  return <Button size="sm" icon="settings" aria-expanded={open} aria-controls="settings-drawer" onClick={() => useSettingsDrawer.getState().setOpen(!open)}>Setup</Button>;
}

// Each page's tabs: the label, its icon (Icon.jsx) and what the tab's panel holds. A page with one tab has no tab bar.
export const TABS = {
  ...(!DEMO && {
    cfd: [{ value: 'cfd', label: 'CFD', icon: 'grid', Content: CfdSettings }],
    fea: [
      { value: 'fea-part', label: 'Part', icon: 'viewIso', Content: FeaPart },
      { value: 'fea-supports', label: 'Supports', icon: 'support', Content: FeaSupports },
      { value: 'fea-loads', label: 'Loads', icon: 'load', Content: FeaLoads },
    ],
  }),
  thermal: [
    { value: 'sink', label: 'Heat sink', icon: 'heatsink', Content: SinkSettings },
    { value: 'load', label: 'Heat load', icon: 'heatSource', Content: LoadSettings },
    { value: 'coolant', label: 'Coolant', icon: 'flow', Content: CoolantSettings },
    { value: 'solver', label: 'Solver', icon: 'grid', Content: SolverSettings },
  ],
  beam: [
    { value: 'beam', label: 'Beam', icon: 'beam', Content: BeamSettings },
    { value: 'loads', label: 'Loads', icon: 'load', Content: BeamLoads },
  ],
  // (a pinned joint has no tightening)
  joint: [
    { value: 'joint', label: 'Joint', icon: 'bolt', Content: JointSettings },
    { value: 'tighten', label: 'Tightening', icon: 'wrench', Content: TightenSettings, only: 'bolt' },
    { value: 'joint-loads', label: 'Loads', icon: 'load', Content: JointLoads },
  ],
};
const HELP = 'Every change is solved at once and saved on this device.';
// (these pages solve when they are run)
const RUN = new Set(['cfd', 'fea']);

export function SettingsDrawer({ page = 'thermal' }) {
  const { open, shown: onScreen, setShown, section: picked, setSection } = useSettingsDrawer();
  // the tab picked, if this page has it: else its first
  const kind = useJoint((s) => s.design.kind);
  const tabs = TABS[page].filter((t) => !t.only || t.only === kind)
    .map((t) => ({ ...t, id: `settings-tab-${t.value}`, controls: `settings-panel-${t.value}` }));
  const section = tabs.some((t) => t.value === picked) ? picked : tabs[0].value, tabbed = tabs.length > 1;
  const close = () => useSettingsDrawer.getState().setOpen(false);
  const { shown, closing, closeRef } = useDrawer(open, close, onScreen, setShown);
  return (
    <aside id="settings-drawer" className={`settings-drawer glass${open ? ' is-open' : ''}${closing ? ' is-closing' : ''}`} role="dialog" aria-label="Setup" hidden={!shown} inert={closing || undefined}>
      <header className="settings-drawer__head">
        <div className="settings-drawer__title"><h2>Setup</h2>{!RUN.has(page) && <InfoTip label="Setup">{HELP}</InfoTip>}</div>
        <IconButton ref={closeRef} icon="close" label="Close setup" onClick={close} />
      </header>
      {/* the design card (TitleRow) is put here by the page */}
      <div className="settings-drawer__design" ref={setCardSlot} />
      {tabbed && <div className="settings-drawer__sections"><Tabs label="Setup section" value={section} onChange={setSection} options={tabs} /></div>}
      {/* every tab has its panel, which its aria-controls names; only the chosen one is filled and shown. A panel is in
          the Tab order: it starts with a card's title, which is not. */}
      <div className="settings-drawer__body">
        {tabs.map(({ value, id, controls, Content }) => tabbed ? (
          <div key={value} className="settings-drawer__panel" id={controls} role="tabpanel" aria-labelledby={id} hidden={value !== section} tabIndex={0}>
            {value === section && <Content />}
          </div>
        ) : <Content key={value} />)}
      </div>
    </aside>
  );
}
