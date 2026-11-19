// The CFD workspace: the edge-to-edge duct view, its result overlays and the sections below it.
import { lazy, Suspense, useCallback, useEffect } from 'react';
import { StatusNote } from '../../components/ui/display.jsx';
import { initPart, usePart } from '../../state/part.js';
import { DropZone } from './DropZone.jsx';
import { Checks, Convergence, LayerToggles, LegendBar, Readout, RunStatus } from './result/index.js';

const SECTIONS = [['cfd-results', 'Results'], ['cfd-convergence', 'Convergence'], ['cfd-checks', 'Checks']];
const CfdViewport = lazy(() => import('./CfdViewport.jsx').then(({ CfdViewport }) => ({ default: CfdViewport })));

export function CfdNav() {
  return <nav className="navbar__links cfd-nav" aria-label="Sections">
    {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
  </nav>;
}

export function CfdPage() {
  const error = usePart((s) => s.error);
  useEffect(() => { initPart(); }, []);
  const pageRef = useCallback((element) => {
    const navbar = element?.previousElementSibling;
    if (!navbar) return;
    const resize = () => element.style.setProperty('--cfd-navbar-h', `${navbar.offsetHeight}px`);
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(navbar);
    return () => observer.disconnect();
  }, []);

  return <main ref={pageRef} className="cfd-page">
    <section id="cfd-results" className="cfd-stage" aria-label="Results">
      <Suspense fallback={null}><CfdViewport /></Suspense>
      <div className="cfd-overlay cfd-overlay--status">
        <RunStatus />
        {error && <div className="cfd-alert glass glass--strong" role="alert"><StatusNote as="div" state="crit">{error}</StatusNote></div>}
      </div>
      <div className="cfd-overlay cfd-overlay--bottom">
        <div className="cfd-overlay__readout"><Readout /></div>
        <div className="cfd-overlay__layers"><LegendBar /><LayerToggles /></div>
      </div>
    </section>
    <div className="page page__body cfd-sections">
      <div id="cfd-convergence" className="cfd-section-anchor"><Convergence /></div>
      <div id="cfd-checks" className="cfd-section-anchor"><Checks /></div>
    </div>
    <DropZone />
  </main>;
}
