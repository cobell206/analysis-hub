// The Projects page reserves space for the organization's projects and the picked project's saved calculations.
// Projects and calculations can be renamed and deleted here, with restorable items listed below both tiles. Hosted
// and signed out, the page reads nothing: both tiles stay empty, with Sign in at the head of the project list.
import { useLayoutEffect, useState } from 'react';
import { Bento, Section, Tile, TitleStatus } from '../../components/layout/Bento.jsx';
import { SignIn } from '../../components/calc/SignIn.jsx';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { Ph, Status, StatusNote } from '../../components/ui/display.jsx';
import { TextInput } from '../../components/ui/fields.jsx';
import { Picker } from '../../components/ui/Picker.jsx';
import { cx, plural } from '../../lib/format.js';
import { go, navigate } from '../../lib/route.js';
import { useAuth, useNeedsSignIn } from '../../state/auth.js';
import { KINDS } from '../../state/kinds.js';
import {
  addProject, loadProjects, openCalculation, removeCalculation, removeProject, renameCalculation, renameProject,
  restoreCalculation, restoreProject, selectProject, setOrg, unsaved, useProjects,
} from '../../state/projects.js';

const NAME_MAX = 48;
const ROW_COUNT = 3, ROWS = { '--rows': ROW_COUNT };
const placeholderRows = Array.from({ length: ROW_COUNT }, (_, i) => i);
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

function NewProject({ disabled }) {
  const [name, setName] = useState(''), nm = name.trim();
  const add = async (e) => { e.preventDefault(); if (!disabled && nm && await addProject(nm)) setName(''); };
  return (
    <form className="new-project" onSubmit={add}>
      <TextInput value={name} onChange={setName} label="New project's name" placeholder="New project" maxLength={NAME_MAX} disabled={disabled} />
      <Button type="submit" icon="plus" disabled={disabled || !nm}>Add</Button>
    </form>
  );
}

// One calculation. Opening it replaces what its page holds: if that is work no save has kept, it asks first.
function Calculation({ c, isOpen, inactive }) {
  const [editing, setMode] = useState(null), mode = inactive ? null : editing, k = c && KINDS[c.kind];
  // (an edit under way ends when the row goes inactive, so it cannot come back later with a stale draft)
  if (inactive && editing) setMode(null);
  const open = () => {
    if (unsaved(c.kind)) setMode('replace');
    else if (isOpen && !k.remote) navigate(k.path);
    else openCalculation(c.id);
  };
  const meta = c && [c.results && k.headline(c.results), when(c.updatedAt), c.runs > 0 && plural(c.runs, k.remote ? 'run' : 'CFD check')].filter(Boolean).join(' · ');
  return (
    <li className="calc-row" aria-hidden={c ? undefined : true}>
      <span className="calc-row__kind">{k?.label ?? <Ph />}</span>
      {mode === 'rename'
        ? <Rename label={`${c.name}: new name`} from={c.name} onDone={() => setMode(null)} onSave={(name) => renameCalculation(c.id, name)} />
        : <div className="calc-row__text">
            <span className="calc-row__name">
              <span className="calc-row__label" title={c?.name}>{c?.name ?? <Ph n={14} />}</span>
              {isOpen && <span className="calc-row__tag">Open</span>}
            </span>
            <span className="calc-row__meta">{meta ?? <Ph n={18} />}</span>
          </div>}
      {mode === 'replace' && <div className="calc-row__actions">
        <Button size="sm" onClick={() => { setMode(null); openCalculation(c.id); }}>{`Discard the ${k.label.toLowerCase()} page's edits`}</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </div>}
      {mode === 'delete' && <div className="calc-row__actions">
        <Button size="sm" onClick={() => { setMode(null); removeCalculation(c.id); }}>Delete</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </div>}
      {c && !mode && <div className="calc-row__actions">
        <Button size="sm" onClick={open} disabled={inactive}>Open</Button>
        <IconButton size="sm" icon="edit" label={`Rename ${c.name}`} onClick={() => setMode('rename')} disabled={inactive} />
        <IconButton size="sm" icon="trash" label={`Delete ${c.name}`} onClick={() => setMode('delete')} disabled={inactive} />
      </div>}
    </li>
  );
}

// The picked project: its name (renamed and deleted here) over its calculations.
function Project({ project, open, loading, stale, inactive }) {
  const local = useAuth((s) => s.mode === 'local');
  const [editing, setMode] = useState(null), mode = inactive ? null : editing;
  if (inactive && editing) setMode(null);
  const ids = new Set(Object.values(open).map((o) => o.id)), n = project?.calculations.length ?? 0;
  const state = stale ? 'stale' : loading ? 'loading' : n ? undefined : 'empty';
  const title = mode === 'rename'
    ? <Rename label="Project's new name" from={project.name} onDone={() => setMode(null)} onSave={(name) => renameProject(project.id, name)} />
    : <h3 title={project?.name} aria-label={loading ? 'Calculations' : undefined}>{project?.name ?? (loading ? <Ph n={14} /> : 'Calculations')}</h3>;
  const actions = mode === 'delete'
    ? <>
        <Button size="sm" onClick={() => { setMode(null); removeProject(project.id); }}>{n ? `Delete it and its ${plural(n, 'calculation')}` : 'Delete'}</Button>
        <Button size="sm" onClick={() => setMode(null)}>Keep</Button>
      </>
    : project && !mode && <>
        <IconButton size="sm" icon="edit" label="Rename the project" onClick={() => setMode('rename')} disabled={inactive} />
        <IconButton size="sm" icon="trash" label="Delete the project" onClick={() => setMode('delete')} disabled={inactive} />
      </>;
  return (
    <Tile span={8} spanMd={12} title={title} actions={actions} className="project" state={state}>
      <div className="project-rows" style={ROWS}>
        {n || loading
          ? <ul className="calc-list">
              {loading ? placeholderRows.map((i) => <Calculation key={i} />)
                : project.calculations.map((c) => <Calculation key={c.id} c={c} isOpen={ids.has(c.id)} inactive={inactive} />)}
            </ul>
          : project && <div className="project__empty">
              <span>No calculations</span>
              {Object.values(KINDS).filter((k) => local || !k.local).map((k) => <a key={k.path} className="btn btn--sm" href={k.path} onClick={(e) => go(e, k.path)}>{k.label}</a>)}
            </div>}
      </div>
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

// Signed out: nothing read, nothing on its way.
const SIGNED_OUT = { orgs: null, projects: null, previousProjects: null, projectsLoading: false, project: null, projectLoading: false, deleted: null, error: null };

export function ProjectsPage() {
  const state = useProjects(), signedOut = useNeedsSignIn(), signInError = useAuth((s) => s.error);
  // Cached rows are already being refreshed when the user sees them again.
  // (before the first paint, so rows kept from an earlier visit are already marked as being refreshed when seen)
  useLayoutEffect(() => { if (!signedOut) loadProjects(); }, [signedOut]);
  return signedOut ? <ProjectsFrame {...state} {...SIGNED_OUT} signIn signInError={signInError} /> : <ProjectsFrame {...state} signInError={signInError} />;
}

// signIn: Sign in heads the project list in the organization picker's place. signInError: why the last sign-in failed
// (lib/auth.js), shown as the design card shows it, and giving way to the list's own error (layout.css).
export function ProjectsFrame({ orgs, org, projects, previousProjects, projectsLoading, project, projectLoading, selected, deleted, open, error, signIn, signInError }) {
  const shownProjects = projects ?? previousProjects;
  const listState = shownProjects ? (projectsLoading || !projects ? 'stale' : projects.length ? undefined : 'empty')
    : projectsLoading ? 'loading' : 'empty';
  const inactiveProject = !projects || project?.id !== selected;
  const loadingProject = !project && (projectLoading || (!projects && projectsLoading));
  const staleProject = !!project && (inactiveProject || projectsLoading || projectLoading);
  return (
    <div className="page projects-page">
      <main className="page__body">
        {/* the navbar marks the page; the organization (with more than one), or Sign in, and an error head the list */}
        <h1 className="visually-hidden">Projects</h1>
        <Bento>
          {/* (busy is the rows being replaced, not the head: the organization picker in it stays as it is) */}
          <Tile as="section" aria-label="Project list" span={4} spanMd={12} className="project-list" state={listState} aria-busy={undefined}
            title={(error || signInError) && <>
              {error && <StatusNote state="crit" label="Error">{error}</StatusNote>}
              {signInError && <TitleStatus className="title-row__sign-in" icon={<Status state="crit" size="sm" label="Error" />} text={signInError} />}
            </>}
            actions={signIn ? <SignIn size="sm" />
              : orgs?.length > 1 && <Picker label="Organization" value={org} onChange={setOrg} options={orgs.map((o) => ({ value: o.id, label: o.name }))} />}>
            <div className="project-rows" style={ROWS} aria-busy={listState === 'stale' || listState === 'loading' || undefined}>
              {listState === 'loading' || shownProjects?.length ? <ul>
                {listState === 'loading' ? placeholderRows.map((i) => (
                  <li key={i} className="project-item" aria-hidden="true"><Ph n={14} /><Ph n={2} /></li>
                )) : shownProjects.map((p) => (
                  <li key={p.id}>
                    <button type="button" className={cx('project-item', p.id === selected && 'is-picked')} aria-current={p.id === selected ? 'true' : undefined} onClick={() => selectProject(p.id)} disabled={!projects}>
                      <span className="project-item__name" title={p.name}>{p.name}</span>
                      <span className="project-item__count">{p.id === project?.id ? project.calculations.length : p.calculations}</span>
                    </button>
                  </li>
                ))}
              </ul> : shownProjects && <p className="project__empty">No projects</p>}
            </div>
            {/* keyed by the organization: a name typed for one is not carried into the next */}
            <NewProject key={org} disabled={!projects} />
          </Tile>
          <Project key={project?.id} project={project} open={open} loading={loadingProject} stale={staleProject} inactive={inactiveProject} />
        </Bento>
        <Deleted deleted={deleted} />
      </main>
    </div>
  );
}
