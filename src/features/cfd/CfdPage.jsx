// The CFD page with Run and Save controls, the duct results, convergence charts and saved calculation's runs.
import { lazy, Suspense, useEffect } from 'react';
import { SaveBar } from '../../components/calc/SaveBar.jsx';
import { Bento, PageHeader, Section, Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { StatusNote } from '../../components/ui/display.jsx';
import { validSetup } from '../../lib/cfd/placement.js';
import { cancel, initPart, openRun, run, usePart } from '../../state/part.js';
import { useProjects } from '../../state/projects.js';
import { DropZone } from './DropZone.jsx';
import { Checks, Convergence, KeyNumbers, LayerPanel, ResultOpen, RunStatus } from './result/index.js';
import { cdText, FIDELITIES, finishedRuns, numberText, resultRun } from './result/format.js';

const SECTIONS = [['cfd-results', 'Results'], ['cfd-convergence', 'Convergence'], ['cfd-runs', 'Runs']];
const hasRuns = (s) => !!s.open.cfd && s.cfdRuns.length > 0;
const CfdViewport = lazy(() => import('./CfdViewport.jsx').then(({ CfdViewport }) => ({ default: CfdViewport })));

export function CfdNav() {
  const showRuns = useProjects(hasRuns);
  return <nav className="navbar__links cfd-nav" aria-label="Sections">
    {SECTIONS.map(([id, label]) => (showRuns || id !== 'cfd-runs') && <a key={id} href={`#${id}`}>{label}</a>)}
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
  return <Button size="sm" variant={active ? undefined : 'primary'} icon={active ? 'close' : 'play'}
    disabled={active ? !canCancel : Boolean(reason)} title={active ? undefined : reason || undefined} onClick={active ? cancel : run}>
    {active ? 'Cancel' : 'Run'}
  </Button>;
}

const submittedAt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const RUN_STATUS = { queued: 'Queued', running: 'Running', failed: 'Failed', cancelled: 'Cancelled' };

function RunHistory() {
  const visible = useProjects(hasRuns), runs = useProjects((s) => s.cfdRuns);
  const job = usePart((s) => s.job);
  if (!visible) return null;
  return (
    <Section id="cfd-runs" title="Runs">
      <Tile flush>
        <Table className="ranking__table">
          <thead><tr><th scope="col">Submitted</th><th scope="col">Physics</th><th scope="col" className="num">Air speed</th>
            <th scope="col">Mesh</th><th scope="col" className="num">Result</th><th scope="col">Status</th></tr></thead>
          <tbody>{runs.map(({ id, submitted, request, result, status }) => {
            const current = id === job?.id, drag = request.physics === 'drag';
            const mesh = (current && resultRun(job)) || result?.runs.at(-1);
            const answer = mesh ? drag ? `Cd ${cdText(mesh.numbers.cd)}` : `${numberText(mesh.numbers.R, 2)} K/W` : '–';
            const open = () => openRun(id);
            return <tr key={id} className={current ? 'is-current' : undefined} aria-current={current ? 'true' : undefined}
              tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>
              <th scope="row"><time dateTime={submitted}>{submittedAt.format(new Date(submitted))}</time></th>
              <td>{drag ? 'Drag' : 'Heat'}</td><td className="num">{request.U} m/s</td>
              <td>{FIDELITIES[mesh?.fidelity] ?? '–'}</td><td className="num">{answer}</td>
              <td>{RUN_STATUS[current ? job.status : status]}</td>
            </tr>;
          })}</tbody>
        </Table>
      </Tile>
    </Section>
  );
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
        <div className="cfd-head__actions"><RunButton /><SaveBar kind="cfd" /></div>
      </div>
      <Section id="cfd-results" title="Results">
        <Bento className="cfd-results">
          <Tile flush className="cfd-stage">
            <Suspense fallback={null}><CfdViewport /></Suspense>
            <div className="cfd-overlay cfd-overlay--status">
              <ResultOpen />
              {error && <div className="cfd-alert glass glass--strong" role="alert"><StatusNote as="div" state="crit">{error}</StatusNote></div>}
            </div>
            <div className="cfd-overlay cfd-overlay--bottom"><LayerPanel /></div>
          </Tile>
          {results && <div className="cfd-side"><KeyNumbers /><Checks /></div>}
        </Bento>
      </Section>
      <Convergence />
      <RunHistory />
    </main>
    <DropZone />
  </div>;
}
