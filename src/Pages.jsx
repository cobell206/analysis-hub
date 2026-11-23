// The app: the navbar with the page links, beside it the page on screen (the heat sink at /, its
// sections at #th-*; the duct solver at /cfd; the beam calculator at /beam; the fasteners at /joints; projects at /projects;
// the hosted server's account at /profile), the Settings drawer beside a calculator and, on the heat sink page, an
// agent's cards over it (where to look, a design to load).
import { useEffect, useRef } from 'react';
import { Navbar } from './components/layout/Navbar.jsx';
import { SettingsDrawer } from './features/settings/SettingsDrawer.jsx';
import { ThermalPage } from './features/thermal/ThermalPage.jsx';
import { CfdPage } from './features/cfd/CfdPage.jsx';
import { BeamPage } from './features/beam/BeamPage.jsx';
import { JointPage } from './features/joint/JointPage.jsx';
import { ProjectsPage } from './features/projects/ProjectsPage.jsx';
import { ProfilePage } from './features/profile/ProfilePage.jsx';
import { CALCULATORS, useSettingsDrawer } from './state/settingsDrawer.js';
import { ProposalBanner } from './features/agent/ProposalBanner.jsx';
import { PointerCard } from './features/agent/PointerCard.jsx';
import { startSolver } from './state/solver.js';
import { startLive, startPageLive } from './state/live.js';
import { useBeam } from './state/beam.js';
import { useJoint } from './state/joint.js';
import { restoreCfd } from './state/cfd.js';
import { needsSignIn, useAuth } from './state/auth.js';

// The heat sink's solver, its link to the server and its last CFD check start the first time its page is shown
// (the beam and fasteners pages' links to the server likewise, the first time each is). Hosted and signed out, the
// page has no link to the server: the solver alone. (Signing in reloads the page.)
const started = {};
function start(page) {
  if (started[page]) return;
  started[page] = true;
  const server = !needsSignIn(useAuth.getState());
  if (page === 'thermal') startSolver();
  if (!server || !CALCULATORS.has(page)) return;
  if (page === 'thermal') { startLive(); restoreCfd(); }
  if (page === 'beam') startPageLive(useBeam, 'beam');
  if (page === 'joint') startPageLive(useJoint, 'joint');
}

export default function Pages() {
  const page = useSettingsDrawer((s) => s.page), thermal = page === 'thermal', calculator = CALCULATORS.has(page), open = useSettingsDrawer((s) => s.open) && calculator;
  useEffect(() => { start(page); }, [page]);
  // a failed sign-in's status (lib/auth.js) lasts until the user goes to another page
  const firstPage = useRef(page);
  useEffect(() => { if (page !== firstPage.current) useAuth.setState({ error: null }); }, [page]);
  return <>
    <Navbar page={page} />
    <div className={open ? 'workspace workspace--open' : 'workspace'}>
      {thermal ? <ThermalPage /> : page === 'cfd' ? <CfdPage /> : page === 'beam' ? <BeamPage /> : page === 'joint' ? <JointPage />
        : page === 'profile' ? <ProfilePage /> : <ProjectsPage />}
    </div>
    {calculator && <SettingsDrawer page={page} />}
    {thermal && <div className="agent-cards">
      <PointerCard />
      <ProposalBanner />
    </div>}
  </>;
}
