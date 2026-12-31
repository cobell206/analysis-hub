// A calculator page's place in the user's projects, in its design card (components/layout TitleRow): SaveName, the
// project and name of the calculation on the page, or Untitled; and SaveBar, Save (lit when it has been edited since)
// and New (the page back to a design of no one's), or, for a design not saved yet, Save, which asks for the project and
// a name. Hosted and signed out, Sign in in Save's place. kind: 'heatsink' | 'cfd' | 'fea' | 'beam' | 'joint'.
import { useRef, useState } from 'react';
import { Button, IconButton } from '../ui/Button.jsx';
import { Field, TextInput } from '../ui/fields.jsx';
import { Picker } from '../ui/Picker.jsx';
import { SignIn } from './SignIn.jsx';
import { go } from '../../lib/route.js';
import { useNeedsSignIn } from '../../state/auth.js';
import { addProject, loadProjects, saveNew, saveOpen, startNew, useOpen, useProjects } from '../../state/projects.js';

const NAME_MAX = 48, NEW = '+';

// Save for a design not saved yet: a panel with the project (one of the user's, or a new one) and the name.
function SaveNew({ kind }) {
  const panel = useRef(null), projects = useProjects((s) => s.projects), selected = useProjects((s) => s.selected), error = useProjects((s) => s.error);
  const [project, setProject] = useState(null), [projectName, setProjectName] = useState(''), [name, setName] = useState(''), [busy, setBusy] = useState(false);
  const options = [...(projects || []).map((p) => ({ value: p.id, label: p.name })), { value: NEW, label: 'New project' }];
  // the project picked here, else the one last used, else the first
  const into = project || (projects?.some((p) => p.id === selected) ? selected : options[0].value);
  const nm = name.trim(), pn = projectName.trim(), ready = !!nm && (into !== NEW || !!pn) && !busy;
  const show = () => { loadProjects(); panel.current.showPopover(); };
  const save = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const id = into === NEW ? (await addProject(pn))?.id : into;
    if (id && into === NEW) { setProject(id); setProjectName(''); }
    if (id && await saveNew(kind, id, nm)) panel.current?.hidePopover();
    setBusy(false);
  };
  return <>
    <Button size="sm" onClick={show}>Save</Button>
    <form ref={panel} popover="auto" className="save-panel glass glass--strong" aria-label="Save to a project" onSubmit={save}>
      <Field label="Project"><Picker label="Project" value={into} onChange={setProject} options={options} /></Field>
      {into === NEW && <Field label="Project name"><TextInput value={projectName} onChange={setProjectName} label="Project name" maxLength={NAME_MAX} /></Field>}
      <Field label="Name"><TextInput value={name} onChange={setName} label="Name" maxLength={NAME_MAX} /></Field>
      {error && <p className="save-panel__error" role="alert">{error}</p>}
      <Button type="submit" variant="primary" icon="check" disabled={!ready}>Save</Button>
    </form>
  </>;
}

export function SaveName({ kind }) {
  const { open } = useOpen(kind);
  if (!open) return <span className="save-bar__name is-untitled">Untitled</span>;
  return <>
    <a className="save-bar__project" href="/projects" title={open.project.name} onClick={(e) => go(e, '/projects')}>{open.project.name}</a>
    <span className="save-bar__separator" aria-hidden="true">›</span>
    <span className="save-bar__name" title={open.name}>{open.name}</span>
  </>;
}

export function SaveBar({ kind }) {
  const { open, dirty } = useOpen(kind), error = useProjects((s) => s.error);
  const [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), signedOut = useNeedsSignIn();
  if (signedOut) return <div className="save-bar"><SignIn size="sm" /></div>;
  if (!open) return <div className="save-bar"><SaveNew kind={kind} /></div>;
  const save = async () => { setBusy(true); await saveOpen(kind); setBusy(false); };
  return (
    <div className="save-bar">
      {asking
        ? <>
            <Button size="sm" onClick={() => { setAsking(false); startNew(kind); }}>Discard edits</Button>
            <Button size="sm" onClick={() => setAsking(false)}>Keep</Button>
          </>
        : <>
            <Button size="sm" variant={dirty ? 'primary' : undefined} icon={dirty ? undefined : 'check'} disabled={!dirty || busy} onClick={save}>{dirty ? 'Save' : 'Saved'}</Button>
            <IconButton size="sm" icon="plus" label="New calculation" onClick={() => (dirty ? setAsking(true) : startNew(kind))} />
          </>}
      {error && dirty && <p className="save-bar__error glass glass--strong" role="alert">{error}</p>}
    </div>
  );
}
