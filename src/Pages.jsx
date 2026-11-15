// The app: the navbar with the page's section links, the one page (Thermal, its sections at #th-*), the Settings
// drawer beside it and an agent's cards over it (where to look, a design to load).
import { Navbar } from './components/layout/Navbar.jsx';
import { SettingsDrawer } from './features/settings/SettingsDrawer.jsx';
import { ThermalNav, ThermalPage } from './features/thermal/ThermalPage.jsx';
import { useSettingsDrawer } from './state/settingsDrawer.js';
import { ProposalBanner } from './features/agent/ProposalBanner.jsx';
import { PointerCard } from './features/agent/PointerCard.jsx';

export default function Pages() {
  const open = useSettingsDrawer((s) => s.open);
  return <>
    <div className={open ? 'workspace workspace--open' : 'workspace'}>
      <Navbar><ThermalNav /></Navbar>
      <ThermalPage />
    </div>
    <SettingsDrawer />
    <div className="agent-cards">
      <PointerCard />
      <ProposalBanner />
    </div>
  </>;
}
