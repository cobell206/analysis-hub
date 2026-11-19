// The app: the navbar with the page links and the page's section links, the page on screen (the heat sink at /, its
// sections at #th-*; the duct solver at /cfd; the beam calculator at /beam; the fasteners at /joints; projects at /projects), the
// Settings drawer beside a calculator and, on the heat sink page, an agent's cards over it (where to look, a design
// to load).
import { useEffect } from 'react';
import { Navbar } from './components/layout/Navbar.jsx';
import { SettingsDrawer } from './features/settings/SettingsDrawer.jsx';
import { ThermalNav, ThermalPage } from './features/thermal/ThermalPage.jsx';
import { CfdNav, CfdPage } from './features/cfd/CfdPage.jsx';
import { BeamNav, BeamPage } from './features/beam/BeamPage.jsx';
import { JointNav, JointPage } from './features/joint/JointPage.jsx';
import { ProjectsPage } from './features/projects/ProjectsPage.jsx';
import { useSettingsDrawer } from './state/settingsDrawer.js';
import { ProposalBanner } from './features/agent/ProposalBanner.jsx';
import { PointerCard } from './features/agent/PointerCard.jsx';
import { usePage } from './lib/route.js';
import { startSolver } from './state/solver.js';
import { startLive, startPageLive } from './state/live.js';
import { useBeam } from './state/beam.js';
import { useJoint } from './state/joint.js';
import { restoreCfd } from './state/cfd.js';

// The heat sink's solver, its link to the server and its last CFD check start the first time its page is shown
// (the beam and fasteners pages' links to the server likewise, the first time each is). The beam, fasteners and
// duct solver open with Settings showing where the window has room for the drawer beside the page.
const started = {};
function start(page) {
  if (started[page]) return;
  started[page] = true;
  if (page === 'projects') return;
  if (page === 'thermal') { startSolver(); startLive(); restoreCfd(); return; }
  if (page === 'beam') startPageLive(useBeam, 'beam');
  if (page === 'joint') startPageLive(useJoint, 'joint');
  if (window.matchMedia('(min-width: 1100px)').matches) useSettingsDrawer.getState().setOpen(true);
}

export default function Pages() {
  const page = usePage(), thermal = page === 'thermal', calculator = page !== 'projects', open = useSettingsDrawer((s) => s.open) && calculator;
  useEffect(() => { start(page); }, [page]);
  return <>
    <div className={open ? 'workspace workspace--open' : 'workspace'}>
      <Navbar page={page}>{thermal ? <ThermalNav /> : page === 'cfd' ? <CfdNav /> : page === 'beam' ? <BeamNav /> : page === 'joint' ? <JointNav /> : null}</Navbar>
      {thermal ? <ThermalPage /> : page === 'cfd' ? <CfdPage /> : page === 'beam' ? <BeamPage /> : page === 'joint' ? <JointPage /> : <ProjectsPage />}
    </div>
    {calculator && <SettingsDrawer page={page} />}
    {thermal && <div className="agent-cards">
      <PointerCard />
      <ProposalBanner />
    </div>}
  </>;
}
