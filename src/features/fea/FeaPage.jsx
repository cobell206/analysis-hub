// The Stress page: a STEP part in 3D, set up by picking its faces, with Run and Save in the design card; the solved
// load case on the part beside its numbers; and every load case in a table. Its solver runs in Docker on this machine,
// so the hosted server and the demo have no such page (lib/route.js).
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { SaveBar, SaveName } from '../../components/calc/SaveBar.jsx';
import { Bento, Section, Tile, TitleRow, TitleStatus } from '../../components/layout/Bento.jsx';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { Status, StatusNote } from '../../components/ui/display.jsx';
import { missing } from '../../lib/fea/setup.js';
import { cancel, canShowResult, initFea, isActive, loadSample, openFile, restorePrevious, run, setView, useFea } from '../../state/fea.js';
import { DropZone } from '../cfd/DropZone.jsx';
import { FeaCases, FeaNumbers } from './FeaResults.jsx';
import { FacePanel, ResultPanel } from './FeaPanel.jsx';
import { jobText } from './format.js';

const FeaViewport = /* @__PURE__ */ lazy(() => import('./FeaViewport.jsx').then(({ FeaViewport }) => ({ default: FeaViewport })));
const VIEWS = [{ value: 'setup', label: 'Setup' }, { value: 'result', label: 'Result' }];

// What keeps the study from running, while something does; then the run's progress, or why it stopped.
export function FeaStatus() {
  const [job, setup, part, uploading] = useFea(useShallow((s) => [s.job, s.setup, s.part, s.uploading]));
  const lack = uploading ? null : missing(setup, part), text = jobText(job);
  if (isActive(job)) return <TitleStatus icon={<Icon name="spinner" className="icon-spin" />} text={text.text}>
    {text.stage ? <><span className="cfd-run-stage">{text.stage}</span> {text.time}</> : text.text}
  </TitleStatus>;
  if (lack) return <TitleStatus icon={<Status state="warn" size="sm" label="Before it can run" />} text={lack} />;
  return text?.failed ? <TitleStatus icon={<Status state="crit" size="sm" label="Run failed" />} text={text.text} /> : null;
}

// In the design card's reset slot: the study an agent's link replaced, when it had work no save had kept.
export function RestoreStudy() {
  const held = useFea((s) => !!s.previous);
  return <span className="title-row__reset">{held && <IconButton size="sm" icon="undo" label="Back to your unsaved study" onClick={restorePrevious} />}</span>;
}

function RunButton() {
  const [job, setup, part, uploading] = useFea(useShallow((s) => [s.job, s.setup, s.part, s.uploading]));
  const active = isActive(job), reason = uploading ? 'Loading the part' : missing(setup, part);
  return <Button className="cfd-run-button" size="sm" variant={active ? undefined : 'primary'} icon={active ? 'close' : 'play'}
    disabled={active ? !job.id : !!reason} title={active ? undefined : reason || undefined} onClick={active ? cancel : run}>
    {active ? 'Cancel' : 'Run'}
  </Button>;
}

// (exported for its markup test)
export function OpenPart() {
  const file = useRef(null);
  return <div className="fea-open">
    <Button icon="upload" onClick={() => file.current.click()}>Open STEP</Button>
    <Button onClick={loadSample}>Sample part</Button>
    <input ref={file} type="file" accept=".step,.stp" hidden onChange={(e) => {
      if (e.target.files[0]) openFile(e.target.files[0]);
      e.target.value = '';
    }} />
  </div>;
}

export function FeaStage() {
  const [part, partError, uploading, error, view, loading] = useFea(useShallow((s) => [s.part, s.partError, s.uploading, s.error, s.view, s.fieldLoading && !s.field]));
  const ready = useFea(canShowResult), [renderError, setRenderError] = useState(null);
  const message = renderError || (uploading ? 'Loading the part…' : loading ? 'Loading result…' : null);
  return (
    <Tile flush span={8} className="cfd-stage fea-stage">
      <Suspense fallback={null}><FeaViewport onError={setRenderError} /></Suspense>
      {message && <div className="cfd-message glass glass--strong" role={renderError ? 'alert' : 'status'}>{message}</div>}
      {!message && !part && <OpenPart />}
      <div className="cfd-overlay cfd-overlay--status">
        <Segmented className="glass fea-view" label="View" value={view} onChange={setView}
          options={VIEWS.map((v) => ({ ...v, disabled: v.value === 'result' ? !ready : !part }))} />
        {(partError || error) && <div className="cfd-alert glass glass--strong" role="alert"><StatusNote as="div" state="crit">{partError || error}</StatusNote></div>}
      </div>
      {part && <div className="cfd-overlay cfd-overlay--bottom">{view === 'result' ? <ResultPanel /> : <FacePanel />}</div>}
    </Tile>
  );
}

export function FeaPage() {
  useEffect(() => { initFea(); }, []);
  return <div className="page cfd-page fea-page">
    <main className="page__body">
      <TitleRow title="Stress" name={<SaveName kind="fea" />} status={<FeaStatus />} actions={<><RestoreStudy /><RunButton /><SaveBar kind="fea" /></>} />
      <Section id="fea-results" title="Results">
        <Bento>
          <FeaStage />
          <FeaNumbers />
        </Bento>
      </Section>
      <Section id="fea-cases" title="Load cases">
        <Bento><FeaCases /></Bento>
      </Section>
    </main>
    <DropZone onFile={openFile} />
  </div>;
}
