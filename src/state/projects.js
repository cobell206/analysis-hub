// What the user keeps (server/projects.js): their organizations, an organization's projects, the project picked and
// its calculations; what the organization can still restore; and, for each calculator page, the saved calculation
// its design is (open), so the page can save over it and say whether it has been edited since. The organization and
// project picked and the open calculations are remembered on this device.
import { useMemo } from 'react';
import { create } from 'zustand';
import { api } from '../lib/api.js';
import { loadJSON, saveJSON } from '../lib/format.js';
import { navigate } from '../lib/route.js';
import { KINDS } from './kinds.js';

const KEY = 'analysis-projects-v1', kept = loadJSON(KEY, {});

export const useProjects = create(() => ({
  // [{ id, name, role }]; the one shown; its projects [{ id, name, note, updatedAt, calculations (how many) }]
  orgs: null, org: kept.org || null, projects: null, projectsLoading: true,
  // A previous organization's list is display-only while the current list is read.
  previousProjects: null,
  // the project picked (its id: also where a new calculation is saved by default) and, once read, the project with
  // its calculations [{ id, kind, name, results, updatedAt, runs }]
  selected: kept.selected || null, project: null, projectLoading: false,
  deleted: null,
  // by kind: { id, name, version, project { id, name }, saved (the design as saved, as text) }
  open: kept.open || {},
  cfdRuns: [],
  error: null,
}));
const get = useProjects.getState, set = useProjects.setState;
const keep = () => { const { org, selected, open } = get(); saveJSON(KEY, { org, selected, open }); };

const call = async (url, method = 'GET', body) => {
  const res = await api(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }), data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'The server could not do that.'), { status: res.status });
  return data;
};
// fn's value (true if it has none), or null with the error shown
const guard = async (fn) => {
  try { const v = await fn(); set({ error: null }); return v ?? true; } catch (e) { set({ error: e.message === 'Failed to fetch' ? 'The server is not reachable.' : e.message }); return null; }
};

const pageDesign = (k) => k.design(k.store.getState());
let runsRead = 0;
const link = (kind, c) => {
  if (kind === 'cfd') runsRead++;
  const saved = JSON.stringify(kind === 'cfd' ? c.inputs : pageDesign(KINDS[kind]));
  set((s) => ({ open: { ...s.open, [kind]: { id: c.id, name: c.name, version: c.version, project: c.project, saved } },
    ...(kind === 'cfd' ? { cfdRuns: c.runs ?? [] } : {}) }));
  keep();
};
const unlink = (match) => {
  const open = Object.fromEntries(Object.entries(get().open).filter(([, o]) => !match(o)));
  set({ open, ...(open.cfd ? {} : { cfdRuns: [] }) }); keep();
};
const relink = (fn) => { set((s) => ({ open: Object.fromEntries(Object.entries(s.open).map(([k, o]) => [k, fn(o)])) })); keep(); };

export async function refreshCfdRuns(id) {
  if (!id || get().open.cfd?.id !== id) return;
  const read = ++runsRead;
  try {
    const { runs } = await call(`/api/calculations/${id}`);
    if (read === runsRead && get().open.cfd?.id === id) set({ cfdRuns: runs });
  } catch { /* the last list remains usable */ }
}

// Reads can overlap when the user picks another organization or project.
let projectsRead = 0, projectRead = 0;
const showProject = async (id, lists = {}) => {
  const read = ++projectRead, org = lists.org ?? get().org;
  set({ ...lists, selected: id, projectLoading: !!id, ...(id ? {} : { project: null }) }); keep();
  if (!id) return;
  try {
    const project = await call(`/api/projects/${id}`);
    if (read === projectRead && org === get().org && id === get().selected) set({ project, projectLoading: false });
  } catch (e) {
    // A read that failed has nothing to show for the project picked: another project's calculations go with the
    // loading flag, so they are not left on screen under its name. The picked project's own last rows stay.
    if (read === projectRead) set((s) => ({ projectLoading: false, project: s.project?.id === id ? s.project : null }));
    throw e;
  } finally {
    if (read === projectRead && get().projectLoading) set({ projectLoading: false });
  }
};

// The live and deleted lists for the organization shown, and the picked project's calculations.
const refreshProjects = async () => {
  const read = ++projectsRead;
  set({ projectsLoading: true });
  try {
    const orgs = await call('/api/orgs');
    if (read !== projectsRead) return;
    const org = orgs.some((o) => o.id === get().org) ? get().org : orgs[0].id, query = `?org=${encodeURIComponent(org)}`;
    // The deleted list is read alongside and put in place when it arrives: the two live tiles do not wait for it.
    // (it settles to its error, if any, so a failure of the live list first leaves no rejection unhandled)
    const removed = call(`/api/deleted${query}`).then(
      (value) => { if (read === projectsRead) set({ deleted: { ...value, readAt: Date.now() } }); },
      (reason) => { if (read === projectsRead) set({ deleted: null }); return reason; });
    const projects = await call(`/api/projects${query}`);
    if (read !== projectsRead) return;
    const selected = projects.some((p) => p.id === get().selected) ? get().selected : projects[0]?.id || null;
    const [shown, deletedError] = await Promise.allSettled([
      showProject(selected, { orgs, org, projects, previousProjects: null, projectsLoading: false }), removed]);
    if (shown.status === 'rejected') throw shown.reason;
    if (read === projectsRead && deletedError.value) throw deletedError.value;
  } finally {
    // A read that failed has nothing to put in place of the previous rows: they go, with the project they belong to,
    // so one organisation's rows are never left on screen under another's name.
    if (read === projectsRead && get().projectsLoading) set({ projectsLoading: false, ...(get().projects ? {} : { previousProjects: null, project: null }) });
  }
};
export const loadProjects = () => guard(refreshProjects);
export const setOrg = (org) => {
  projectRead++;
  set((s) => ({ org, projects: null, previousProjects: s.projects ?? s.previousProjects, projectsLoading: true,
    projectLoading: false, selected: null, deleted: null }));
  return loadProjects();
};
export const selectProject = (id) => guard(() => showProject(id));

// → the new project (picked)
export const addProject = (name) => guard(async () => {
  const p = await call('/api/projects', 'POST', { org: get().org, name });
  set((s) => ({ projects: [p, ...(s.projects || [])] }));
  await showProject(p.id);
  return p;
});
export const renameProject = (id, name) => guard(async () => {
  const p = await call(`/api/projects/${id}`, 'PATCH', { name });
  set((s) => ({ projects: s.projects?.map((x) => (x.id === id ? { ...x, name: p.name } : x)), project: s.project?.id === id ? { ...s.project, name: p.name } : s.project }));
  relink((o) => (o.project.id === id ? { ...o, project: { ...o.project, name: p.name } } : o));
});
export const removeProject = (id) => guard(async () => {
  await call(`/api/projects/${id}`, 'DELETE');
  unlink((o) => o.project.id === id);
  await refreshProjects();
});
export const restoreProject = (id) => guard(async () => {
  const p = await call(`/api/projects/${id}/restore`, 'POST');
  if (p.org === get().org) { set({ selected: p.id }); keep(); }
  await refreshProjects();
  return p;
});
export const renameCalculation = (id, name) => guard(async () => {
  const c = await call(`/api/calculations/${id}`, 'PUT', { name });
  set((s) => ({ project: s.project && { ...s.project, calculations: s.project.calculations.map((x) => (x.id === id ? { ...x, name: c.name } : x)) } }));
  relink((o) => (o.id === id ? { ...o, name: c.name, version: c.version } : o));
});
export const removeCalculation = (id) => guard(async () => {
  await call(`/api/calculations/${id}`, 'DELETE');
  unlink((o) => o.id === id);
  await refreshProjects();
});
export const restoreCalculation = (id) => guard(async () => {
  const c = await call(`/api/calculations/${id}/restore`, 'POST');
  await refreshProjects();
  return c;
});

// The design on a kind's page, saved as a new calculation in a project; saved over the calculation it is; and a
// saved calculation put on its page (which the app then shows).
export const saveNew = (kind, project, name) => guard(async () => {
  const k = KINDS[kind];
  const c = await call(`/api/projects/${project}/calculations`, 'POST', { kind, name, inputs: pageDesign(k), results: k.results() });
  link(kind, c);
  set({ selected: project }); keep();
  if (kind === 'cfd') { await k.saved(c); await refreshCfdRuns(c.id); }
});
export const saveOpen = (kind) => guard(async () => {
  const k = KINDS[kind], o = get().open[kind];
  try { link(kind, await call(`/api/calculations/${o.id}`, 'PUT', { inputs: pageDesign(k), results: k.results(), version: o.version })); } catch (e) {
    // deleted since: the page's design is no longer anyone's, and can be saved as new
    if (e.status === 404) { unlink((x) => x.id === o.id); throw new Error('It was deleted. Save it again to keep it.', { cause: e }); }
    throw e;
  }
  if (kind === 'cfd') await refreshCfdRuns(o.id);
});
export const openCalculation = (id) => guard(async () => {
  const c = await call(`/api/calculations/${id}`), k = KINDS[c.kind];
  if (c.kind === 'cfd') {
    // (its part is fetched: linked first, so the page is this calculation's while it loads)
    link(c.kind, c);
    await k.load(c.inputs, c);
    if (get().open.cfd?.id !== id) return;
  } else {
    k.load(c.inputs);
    link(c.kind, c);
  }
  navigate(k.path);
});
// a kind's page back to a new design, no one's yet
export const startNew = (kind) => { KINDS[kind].reset(); unlink((o) => o === get().open[kind]); };

// whether a kind's page holds work a save hasn't kept: edits to its calculation, or a design of no calculation that
// isn't the one a new page starts from
export function unsaved(kind) {
  const o = get().open[kind], text = JSON.stringify(pageDesign(KINDS[kind]));
  return o ? text !== o.saved : text !== KINDS[kind].blank;
}

// A kind's page: { open (its calculation, or null), dirty (edited since the save) }
export function useOpen(kind) {
  const open = useProjects((s) => s.open[kind]) || null, design = KINDS[kind].store(KINDS[kind].design);
  const text = useMemo(() => JSON.stringify(design), [design]);
  return { open, dirty: !!open && text !== open.saved };
}
