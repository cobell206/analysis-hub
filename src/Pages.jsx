// The app: the navbar with the page links and the page's section links, the page on screen (the heat sink at /, its
// sections at #th-*; the beam calculator at /beam), the Settings drawer beside it and, on the heat sink page, an
// agent's cards over it (where to look, a design to load).
import { useEffect } from 'react';
import { Navbar } from './components/layout/Navbar.jsx';
import { SettingsDrawer } from './features/settings/SettingsDrawer.jsx';
import { ThermalNav, ThermalPage } from './features/thermal/ThermalPage.jsx';
import { BeamNav, BeamPage } from './features/beam/BeamPage.jsx';
import { useSettingsDrawer } from './state/settingsDrawer.js';
import { ProposalBanner } from './features/agent/ProposalBanner.jsx';
import { PointerCard } from './features/agent/PointerCard.jsx';
import { usePage } from './lib/route.js';
import { startSolver } from './state/solver.js';
import { startBeamLive, startLive } from './state/live.js';
import { useBeam } from './state/beam.js';
import { restoreCfd } from './state/cfd.js';

// The heat sink's solver, its link to the server and its last CFD check start the first time its page is shown
// (the beam page's link to the server likewise, the first time it is). The beam page is all inputs and their answer,
// so it opens with Settings showing where the window has room for the drawer beside the page.
const started = {};
function start(page) {
  if (started[page]) return;
  started[page] = true;
  if (page === 'thermal') { startSolver(); startLive(); restoreCfd(); return; }
  startBeamLive(useBeam);
  if (window.matchMedia('(min-width: 1100px)').matches) useSettingsDrawer.getState().setOpen(true);
}

export default function Pages() {
  const open = useSettingsDrawer((s) => s.open), page = usePage(), thermal = page === 'thermal';
  useEffect(() => { start(page); }, [page]);
  return <>
    <div className={open ? 'workspace workspace--open' : 'workspace'}>
      <Navbar page={page}>{thermal ? <ThermalNav /> : <BeamNav />}</Navbar>
      {thermal ? <ThermalPage /> : <BeamPage />}
    </div>
    <SettingsDrawer page={page} />
    {thermal && <div className="agent-cards">
      <PointerCard />
      <ProposalBanner />
    </div>}
  </>;
}
