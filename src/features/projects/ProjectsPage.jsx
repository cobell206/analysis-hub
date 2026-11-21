// The Projects page: the user's projects (of the organization shown, where they are in several) and the picked
// project's calculations: what each is, its name, its headline results as saved, and when. A calculation opens on
// its own page, where it is made and saved; here calculations are renamed and
// deleted, projects are made, and deleted projects and calculations can be restored.
import { useEffect, useState } from 'react';
import { Bento, PageHeader, Section, Tile } from '../../components/layout/Bento.jsx';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { StatusNote } from '../../components/ui/display.jsx';
import { TextInput } from '../../components/ui/fields.jsx';
import { Picker } from '../../components/ui/Picker.jsx';
import { cx, plural } from '../../lib/format.js';
import { go, navigate } from '../../lib/route.js';
import { KINDS } from '../../state/kinds.js';
import {
  addProject, loadProjects, openCalculation, removeCalculation, removeProject, renameCalculation, renameProject,
  restoreCalculation, restoreProject, selectProject, setOrg, unsaved, useProjects,
} from '../../state/projects.js';

const NAME_MAX = 48;
const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// A name being changed: the field, then keep it or leave it.
function Rename({ label, from, onDone, onSave }) {
  const [name, setName] = useState(from), nm = name.trim();
  const save = async (e) => { e.preventDefault(); if (nm && (nm === from || await onSave(nm))) onDone(); };
  return (
    <form className="rename" onSubmit={save}>
      <TextInput value={name} onChange={setName} label={label} maxLength={NAME_MAX} size="sm" />
      <IconButton type="submit" size="sm" variant="primary" icon="check" label="Save the name" disabled={!nm} />
      <IconButton size="sm" icon="close" label="Leave the name" onClick={onDone} />
    </form>
  );
}

function NewProject() {
  const [name, setName] = useState(''), nm = name.trim();
  const add = async (e) => { e.preventDefault(); if (nm && await addProject(nm)) setName(''); };
  return (
    <form className="new-project" onSubmit={add}>
      <TextInput value={name} onChange={setName} label="New project's name" placeholder="New project" maxLength={NAME_MAX} />
      <Button type="submit" icon="plus" disabled={!nm}>Add</Button>
    </form>
  );
}

// One calculation. Opening it replaces what its page holds: if that is work no save has kept, it asks first.
function Calculation({ c, isOpen }) {
  const [mode, setMode] = useState(null), k = KINDS[c.kind];
  const open = () => {
    if (unsaved(c.kind)) setMode('replace');
    else if (isOpen && c.kind !== 'cfd') navigate(k.path);
    else openCalculation(c.id);
  };
  const meta = [c.results && k.headline(c.results), when(c.updatedAt), c.runs > 0 && plural(c.runs, c.kind === 'cfd' ? 'run' : 'CFD check')].filter(Boolean).join(' · ');
  return (
    <li className="calc-row">
      <span className="calc-row__kind">{k.label}</span>
      {mode === 'rename'
        ? <Rename label={`${c.name}: new name`} from={c.name} onDone={() => setMode(null)} onSave={(name) => renameCalculation(c.id, name)} />
        : <div className="calc-row__text">
            <span className="calc-row__name">{c.name}{isOpen && <span className="calc-row__tag">Open</span>}</span>
            <span className="calc-row__meta">{meta}</span>
          </div>}
      {mode === 'replace' && <div className="calc-row__actions">
        <Button size="sm" onClick={() => { setMode(null); openCalculation(c.id); }}>{`Discard the ${k.label.toLowerCase()} page's edits`}</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </div>}
      {mode === 'delete' && <div className="calc-row__actions">
        <Button size="sm" onClick={() => { setMode(null); removeCalculation(c.id); }}>Delete</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </div>}
      {!mode && <div className="calc-row__actions">
        <Button size="sm" onClick={open}>Open</Button>
        <IconButton size="sm" icon="edit" label={`Rename ${c.name}`} onClick={() => setMode('rename')} />
        <IconButton size="sm" icon="trash" label={`Delete ${c.name}`} onClick={() => setMode('delete')} />
      </div>}
    </li>
  );
}

// The picked project: its name (renamed and deleted here) over its calculations.
function Project({ project }) {
  const openIds = useProjects((s) => s.open), [mode, setMode] = useState(null);
  const ids = new Set(Object.values(openIds).map((o) => o.id)), n = project.calculations.length;
  const title = mode === 'rename'
    ? <Rename label="Project's new name" from={project.name} onDone={() => setMode(null)} onSave={(name) => renameProject(project.id, name)} />
    : <h3>{project.name}</h3>;
  const actions = mode === 'delete'
    ? <>
        <Button size="sm" onClick={() => { setMode(null); removeProject(project.id); }}>{n ? `Delete it and its ${plural(n, 'calculation')}` : 'Delete'}</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </>
    : !mode && <>
        <IconButton size="sm" icon="edit" label="Rename the project" onClick={() => setMode('rename')} />
        <IconButton size="sm" icon="trash" label="Delete the project" onClick={() => setMode('delete')} />
      </>;
  return (
    <Tile span={8} spanMd={12} title={title} actions={actions} className="project">
      {n
        ? <ul className="calc-list">{project.calculations.map((c) => <Calculation key={c.id} c={c} isOpen={ids.has(c.id)} />)}</ul>
        // nothing in it yet: the pages one is made on (a save there goes to this project)
        : <div className="project__empty">
            <span>No calculations yet.</span>
            {Object.values(KINDS).map((k) => <a key={k.path} className="btn btn--sm" href={k.path} onClick={(e) => go(e, k.path)}>{k.label}</a>)}
          </div>}
    </Tile>
  );
}

// One deleted item, with the time left and a way to put it back.
function DeletedRow({ item, kind, detail, readAt, restore }) {
  const [restoring, setRestoring] = useState(false);
  // whole days left, counted up (30 on the day it is deleted); under one day, today
  const left = (Date.parse(item.expiresAt) - readAt) / (24 * 60 * 60 * 1000), days = left < 1 ? 0 : Math.ceil(left);
  const putBack = async () => { setRestoring(true); await restore(item.id); setRestoring(false); };
  return (
    <li className="calc-row">
      {kind && <span className="calc-row__kind">{kind}</span>}
      <div className="calc-row__text">
        <span className="calc-row__name">{item.name}</span>
        <span className="calc-row__meta">{detail}</span>
      </div>
      <div className="calc-row__actions">
        <time className="calc-row__meta" dateTime={item.expiresAt}>{days > 0 ? plural(days, 'day') : 'today'}</time>
        <Button size="sm" aria-label={`Restore ${item.name}`} disabled={restoring} onClick={putBack}>Restore</Button>
      </div>
    </li>
  );
}

function Deleted({ deleted }) {
  if (!deleted || (!deleted.projects.length && !deleted.calculations.length)) return null;
  const { projects, calculations, readAt } = deleted;
  return (
    <Section title="Deleted">
      <Tile>
        <ul className="calc-list deleted-list">
          {projects.map((p) => (
            <DeletedRow key={p.id} item={p} detail={plural(p.calculations, 'calculation')} readAt={readAt}
              restore={restoreProject} />
          ))}
          {calculations.map((c) => (
            <DeletedRow key={c.id} item={c} kind={KINDS[c.kind].label} detail={c.project.name} readAt={readAt}
              restore={restoreCalculation} />
          ))}
        </ul>
      </Tile>
    </Section>
  );
}

export function ProjectsPage() {
  const { orgs, org, projects, project, selected, deleted, error } = useProjects();
  useEffect(() => { loadProjects(); }, []);
  return (
    <div className="page">
      <main className="page__body">
        <div className="thermal-head">
          <PageHeader title="Projects" />
          {orgs?.length > 1 && <Picker label="Organization" value={org} onChange={setOrg} options={orgs.map((o) => ({ value: o.id, label: o.name }))} />}
        </div>
        {error && <StatusNote state="crit" label="Error">{error}</StatusNote>}
        {projects && <Bento>
          <Tile span={4} spanMd={12} className="project-list">
            <ul>
              {projects.map((p) => (
                <li key={p.id}>
                  <button type="button" className={cx('project-item', p.id === selected && 'is-picked')} aria-current={p.id === selected ? 'true' : undefined} onClick={() => selectProject(p.id)}>
                    <span className="project-item__name">{p.name}</span>
                    <span className="project-item__count">{p.id === project?.id ? project.calculations.length : p.calculations}</span>
                  </button>
                </li>
              ))}
            </ul>
            <NewProject />
          </Tile>
          {project && <Project key={project.id} project={project} />}
        </Bento>}
        <Deleted deleted={deleted} />
      </main>
    </div>
  );
}
