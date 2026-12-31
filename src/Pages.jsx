// The app: the navbar with the page links, beside it the page on screen (the heat sink at /, its
// sections at #th-*; the duct solver at /cfd; stress in a STEP part at /fea; the beam calculator at /beam; the fasteners at /joints; projects at /projects;
// the hosted server's account at /profile), the Setup drawer beside a calculator, a bar at the window's top right (the
// design card, TitleRow, and Setup, which opens and closes the drawer; on a wide window it slides over beside the open
// drawer) and, on the heat sink page, an agent's cards over it (where to look, a design to load).
import { useEffect, useRef } from 'react';
import { Navbar } from './components/layout/Navbar.jsx';
import { SettingsButton, SettingsDrawer } from './features/settings/SettingsDrawer.jsx';
import { ThermalPage } from './features/thermal/ThermalPage.jsx';
import { CfdPage } from './features/cfd/CfdPage.jsx';
import { FeaPage } from './features/fea/FeaPage.jsx';
import { BeamPage } from './features/beam/BeamPage.jsx';
import { JointPage } from './features/joint/JointPage.jsx';
import { ProjectsPage } from './features/projects/ProjectsPage.jsx';
import { ProfilePage } from './features/profile/ProfilePage.jsx';
import { CALCULATORS, setBarSlot, useSettingsDrawer } from './state/settingsDrawer.js';
import { ProposalBanner } from './features/agent/ProposalBanner.jsx';
import { PointerCard } from './features/agent/PointerCard.jsx';
import { startSolver } from './state/solver.js';
import { startLive, startPageLive } from './state/live.js';
import { useBeam } from './state/beam.js';
import { useJoint } from './state/joint.js';
import { restoreCfd } from './state/cfd.js';
import { needsSignIn, useAuth } from './state/auth.js';
import { DEMO } from './lib/demo.js';

// The heat sink's solver, its link to the server and its last CFD check start the first time its page is shown
// (the beam and fasteners pages' links to the server likewise, the first time each is). Hosted and signed out, the
// page has no link to the server: the solver alone. (Signing in reloads the page.)
const started = {};
export function start(page) {
  if (started[page]) return;
  started[page] = true;
  if (page === 'thermal') startSolver();
  if (DEMO || needsSignIn(useAuth.getState()) || !CALCULATORS.has(page)) return;
  if (page === 'thermal') { startLive(); restoreCfd(); }
  if (page === 'beam') startPageLive(useBeam, 'beam');
  if (page === 'joint') startPageLive(useJoint, 'joint');
}

// The bar at the window's top right: the design card's slot, then Setup. On a wide window it slides over beside the
// open drawer. On a narrower one the drawer covers it, so it is hidden while the drawer is on screen (open, or still
// sliding out), and kept so closing the drawer can give focus back to Setup.
export function PageBar({ open }) {
  const wide = useSettingsDrawer((s) => s.wide), shown = useSettingsDrawer((s) => s.shown);
  return <div className={open ? 'page-bar glass page-bar--beside' : 'page-bar glass'} hidden={(open || shown) && !wide}>
    <div className="page-bar__slot" ref={setBarSlot} /><SettingsButton open={open} />
  </div>;
}

export default function Pages() {
  const page = useSettingsDrawer((s) => s.page), thermal = page === 'thermal', calculator = CALCULATORS.has(page), open = useSettingsDrawer((s) => s.open) && calculator;
  useEffect(() => { start(page); }, [page]);
  // a failed sign-in's status (lib/auth.js) lasts until the user goes to another page
  const firstPage = useRef(page);
  useEffect(() => { if (page !== firstPage.current) useAuth.setState({ error: null }); }, [page]);
  return <>
    <Navbar page={page} />
    {calculator && <PageBar open={open} />}
    <div className={open ? 'workspace workspace--open' : 'workspace'}>
      {page === 'beam' ? <BeamPage /> : page === 'joint' ? <JointPage /> : thermal || DEMO ? <ThermalPage /> : page === 'cfd' ? <CfdPage /> : page === 'fea' ? <FeaPage />
        : page === 'profile' ? <ProfilePage /> : <ProjectsPage />}
    </div>
    {calculator && <SettingsDrawer page={page} />}
    {!DEMO && thermal && <div className="agent-cards">
      <PointerCard />
      <ProposalBanner />
    </div>}
  </>;
}
