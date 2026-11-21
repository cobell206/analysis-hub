// The CFD page: the title row with what is run and the Run button; the results (the duct view in a tile on two thirds,
// the key numbers over the checks on the third beside it) and the convergence charts.
import { lazy, Suspense, useEffect } from 'react';
import { Bento, PageHeader, Section, Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { StatusNote } from '../../components/ui/display.jsx';
import { validSetup } from '../../lib/cfd/placement.js';
import { cancel, initPart, run, usePart } from '../../state/part.js';
import { DropZone } from './DropZone.jsx';
import { Checks, Convergence, KeyNumbers, LayerToggles, LegendBar, Probe, ResultOpen, RunStatus } from './result/index.js';
import { finishedRuns } from './result/format.js';

const SECTIONS = [['cfd-results', 'Results'], ['cfd-convergence', 'Convergence']];
const CfdViewport = lazy(() => import('./CfdViewport.jsx').then(({ CfdViewport }) => ({ default: CfdViewport })));

export function CfdNav() {
  return <nav className="navbar__links cfd-nav" aria-label="Sections">
    {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
  </nav>;
}

// The line beside the title: the part, the physics and the air speed (and a heat run's power), then the run's progress.
function SolveLine() {
  const part = usePart((s) => s.part), setup = usePart((s) => s.setup);
  const what = part && [part.name, setup.physics, `${setup.U} m/s`, ...(setup.physics === 'heat' ? [`${setup.W} W`] : [])].join(', ');
  return <div className="solve-line">
    <span className="solve-line__what">{what}</span>
    <span className="solve-line__status" aria-live="polite"><RunStatus /></span>
  </div>;
}

function RunButton() {
  const part = usePart((s) => s.part), uploading = usePart((s) => s.uploading), setup = usePart((s) => s.setup);
  const active = usePart((s) => s.job?.status === 'queued' || s.job?.status === 'running');
  const canCancel = usePart((s) => Boolean(s.job?.id));
  const reason = uploading ? 'Loading CAD' : !part ? 'No CAD part' : !part.closed ? 'The part is open' : validSetup(setup);
  return <Button variant={active ? undefined : 'primary'} icon={active ? 'close' : 'play'}
    disabled={active ? !canCancel : Boolean(reason)} title={active ? undefined : reason || undefined} onClick={active ? cancel : run}>
    {active ? 'Cancel' : 'Run'}
  </Button>;
}

export function CfdPage() {
  const error = usePart((s) => s.error);
  const results = usePart((s) => finishedRuns(s.job).length > 0);
  useEffect(() => { initPart(); }, []);
  return <div className="page cfd-page">
    <main className="page__body">
      <div className="thermal-head">
        <PageHeader title="CFD" />
        <SolveLine />
        <RunButton />
      </div>
      <Section id="cfd-results" title="Results">
        <Bento className="cfd-results">
          <Tile flush className="cfd-stage">
            <Suspense fallback={null}><CfdViewport /></Suspense>
            <div className="cfd-overlay cfd-overlay--status">
              <ResultOpen />
              {error && <div className="cfd-alert glass glass--strong" role="alert"><StatusNote as="div" state="crit">{error}</StatusNote></div>}
            </div>
            <div className="cfd-overlay cfd-overlay--probe"><Probe /></div>
            <div className="cfd-overlay cfd-overlay--bottom"><LayerToggles /><LegendBar /></div>
          </Tile>
          {results && <div className="cfd-side"><KeyNumbers /><Checks /></div>}
        </Bento>
      </Section>
      <Convergence />
    </main>
    <DropZone />
  </div>;
}
