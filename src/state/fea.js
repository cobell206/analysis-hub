// The Stress page's store: the STEP part and its drawing surface, the set-up being edited, what is picked on the part,
// the job in hand and the solved load case on show. The set-up is kept on this device; parts and jobs are the server's.
import { create } from 'zustand';
import { attachJob, cancelJob, getJob, getJobSurface, getPart, getPartSurface, latestJob, samplePart, startJob, uploadPart } from '../lib/fea/api.js';
import { inGroup, normalOf, facesOf } from '../lib/fea/faces.js';
import { DEFAULT_SETUP, MAX_CASES, MAX_ITEMS, missing, newCase, newLoad, newSupport, onPart, pointed, sameStudy, toRequest, withDefaults } from '../lib/fea/setup.js';
import { apiJSON } from '../lib/api.js';
import { loadJSON, saveJSON } from '../lib/format.js';
import { replace } from '../lib/route.js';
import { adopt, detach, unsaved, useProjects } from './projects.js';

export { DEFAULT_SETUP };
const STORED = 'analysis-fea-setup';
const lastSetup = () => { const saved = loadJSON(STORED, null); return saved ? withDefaults(saved) : DEFAULT_SETUP; };

export const useFea = create(() => ({
  part: null, surface: null, partError: null, uploading: false, setup: lastSetup(),
  // picked on the part: its faces, the last one clicked, the one under the pointer; and the card the clicks go to
  // ({ kind: 'support' | 'load', index }), if one is being edited
  selection: [], picked: null, hover: null, target: null,
  job: null, error: null,
  // the study an agent's link took the page from, while it had work no save had kept: { setup, job, calculation }
  previous: null,
  // what the view shows: the part being set up, or the job's result; the load case on show, in both
  view: 'setup', caseIndex: 0, field: null, fieldLoading: false, probe: null,
  layers: { deflection: true, peak: true, loads: true },
}));
const read = useFea.getState, write = useFea.setState;
const message = (e, fallback) => e instanceof TypeError ? fallback : e.message || fallback;
export const isActive = (job) => job?.status === 'queued' || job?.status === 'running';

// The numbers on the page: the job's, whether they are the set-up's own ('held' once it has been edited since), and
// the load case on show.
export function resultOf({ job, setup, part, caseIndex }) {
  const same = !!job && sameStudy(job.setup, setup, part), result = job?.status === 'done' ? job.result : null;
  const index = Math.min(caseIndex, (result?.cases ?? setup.cases).length - 1);
  return { result, index, step: result?.cases[index] ?? null, same,
    state: result ? same ? undefined : 'held' : isActive(job) ? 'loading' : 'empty' };
}

// ---- the result on the part ----
const fields = new Map();
let wanted = null;
function showField() {
  const { job, view, caseIndex } = read();
  if (view !== 'result' || job?.status !== 'done') { wanted = null; write({ field: null, fieldLoading: false, probe: null }); return; }
  const index = Math.min(caseIndex, job.result.cases.length - 1), key = `${job.id}/${index}`;
  // (the case asked for is noted first, so an answer for another case that is still on its way is not shown)
  wanted = key;
  if (read().field?.key === key) { write({ fieldLoading: false }); return; }
  for (const old of fields.keys()) if (!old.startsWith(`${job.id}/`)) fields.delete(old);
  if (!fields.has(key)) fields.set(key, getJobSurface(job.id, index).catch((e) => { fields.delete(key); throw e; }));
  // (the field on show is another case's: it goes, so no case is under another's colours)
  write({ fieldLoading: true, field: null, probe: null });
  fields.get(key).then((surface) => {
    if (wanted === key) write({ field: { key, index, surface }, fieldLoading: false, probe: null });
  }, (e) => { if (wanted === key) write({ fieldLoading: false, error: message(e, 'Result files unavailable.') }); });
}
// A result can be shown only on the part it was solved on, while the server still has its files.
export const canShowResult = ({ job, part }) => job?.status === 'done' && job.surface !== false && !!part && job.setup.part === part.id;
export function setView(view) {
  if (view === 'result' && !canShowResult(read())) return;
  write({ view, hover: null, probe: null, ...(view === 'result' ? { target: null, selection: [], picked: null } : {}) });
  showField();
}
export const setLayers = (patch) => write((s) => ({ layers: { ...s.layers, ...patch } }));
export function pickCase(caseIndex) {
  const { target } = read();
  write({ caseIndex, target: target?.kind === 'load' ? null : target, ...(target?.kind === 'load' ? { selection: [], picked: null } : {}) });
  showField();
}

// ---- the job ----
let timer = null, submitting = false, selection = 0, kept = null;
// A cancelled run gives the page back to the result it had.
function accept(job, { show } = {}) {
  const before = read().job;
  if (job.status === 'cancelled' && kept && before?.id === job.id) { job = kept; kept = null; }
  write({ job });
  clearTimeout(timer);
  if (isActive(job)) { timer = setTimeout(() => poll(job.id), 1000); return; }
  // a run that ends while it is watched shows its result, if the page is still on its part
  if (job.status === 'done' && (show || (before?.id === job.id && isActive(before))) && canShowResult(read())) setView('result');
}
async function poll(id) {
  try {
    const job = await getJob(id);
    if (read().job?.id === id) accept(job);
  } catch (e) {
    if (read().job?.id !== id) return;
    if (e.status === 404) { write({ job: null, error: 'Run no longer stored.' }); setView('setup'); return; }
    timer = setTimeout(() => poll(id), 2000);
  }
}
export async function run() {
  const { setup, part, uploading, job } = read();
  if (uploading || submitting || isActive(job) || missing(setup, part)) return;
  submitting = true;
  const mine = ++selection;
  kept = job?.status === 'done' ? job : null;
  write({ error: null, view: 'setup', target: null, selection: [], picked: null, field: null,
    job: { id: null, setup: toRequest(setup, part), part, status: 'queued', stage: null, position: null, seconds: 0, error: null, result: null } });
  try {
    const started = await startJob(toRequest(setup, part), useProjects.getState().open.fea?.id);
    // (a study opened while it was starting has the page: this run goes on in the queue, and is not shown)
    if (mine === selection) accept(started);
  } catch (e) {
    if (mine === selection) write({ job, error: message(e, 'Run could not start.') });
  } finally { submitting = false; }
}
// The job on the page was run before its set-up was saved: it becomes the new calculation's first run.
export async function attachRun(calculation) {
  const state = read();
  if (!state.job?.id || !resultOf(state).same) return;
  try { await attachJob(state.job.id, calculation); } catch { /* the set-up is saved; the run stays in the job store */ }
}
export async function cancel() {
  const { job } = read();
  if (!job?.id || !isActive(job)) return;
  try {
    const next = await cancelJob(job.id);
    if (read().job?.id === job.id) accept(next);
  } catch (e) { if (read().job?.id === job.id) write({ error: message(e, 'Run could not be cancelled.') }); }
}

// ---- the part ----
let partRequest = 0;
const cleared = { selection: [], picked: null, hover: null, target: null, view: 'setup', field: null, probe: null, caseIndex: 0 };
const keep = (setup) => saveJSON(STORED, setup);
// request: () → a part; setupFor(part): the set-up to edit on it
async function openPart(request, setupFor, fallback) {
  const current = ++partRequest;
  write({ uploading: true, partError: null, error: null });
  try {
    const part = await request();
    if (current !== partRequest) return false;
    const surface = await getPartSurface(part.id);
    if (current !== partRequest) return false;
    const wanted = setupFor(part), setup = { ...wanted, mesh: { ...wanted.mesh, size: wanted.mesh.size ?? part.mesh.suggested } };
    write({ ...cleared, part, surface, setup, uploading: false });
    keep(setup);
    return true;
  } catch (e) {
    if (current === partRequest) write({ uploading: false, partError: e.status === 404 ? 'STEP part no longer stored.' : message(e, fallback) });
    return false;
  }
}
// A new part keeps the material and the loads' sizes; its faces are its own, so nothing is picked on it yet.
const fresh = (part) => { const { setup } = read(); return setup.part === part.id ? setup : onPart(setup, part.id); };
export function openFile(file) {
  if (!/\.(step|stp)$/i.test(file.name)) { write({ partError: 'Not a STEP file.' }); return undefined; }
  selection++;
  return openPart(() => uploadPart(file), fresh, 'STEP upload failed.');
}
export function loadSample() {
  selection++;
  return openPart(samplePart, fresh, 'Sample part unavailable.');
}

// ---- a saved study, an agent's run, a reload ----
// the newest run that has a result, else the newest
const finished = (runs) => (runs?.find((r) => r.status === 'done') ?? runs?.[0])?.id;
let started = false;
export async function loadSetup(inputs, calculation, { previous = null } = {}) {
  started = true;
  clearTimeout(timer);
  const setup = withDefaults(inputs), mine = ++selection;
  partRequest++;
  write({ ...cleared, part: null, surface: null, partError: null, error: null, job: null, uploading: false, setup, previous });
  keep(setup);
  if (!setup.part) return;
  if (!await openPart(() => getPart(setup.part), () => read().setup, 'Part unavailable.')) return;
  const last = finished(calculation?.runs);
  if (last && mine === selection) await openJob(last, mine);
}
export const resetSetup = () => loadSetup(DEFAULT_SETUP);
// The study the link replaced, with its calculation and its run.
export async function restorePrevious() {
  const { previous } = read();
  if (!previous) return;
  if (previous.calculation) adopt('fea', previous.calculation);
  await loadSetup(previous.setup, previous.job && { runs: [previous.job] });
}

async function openJob(id, mine) {
  try {
    const job = await getJob(id);
    if (mine === selection) accept(job, { show: true });
  } catch { /* its files have been cleared: the set-up is here to run again */ }
}

// An agent's link names a run (/fea?job=…): its study takes the page, as a new one of no calculation's. Work no save
// had kept is held for one click to put it back. A run that is gone leaves the page as it was, start-up and all, with
// the reason on it.
async function openLinked(id) {
  replace('/fea');
  const mine = ++selection;
  let job;
  try { job = await getJob(id); } catch (e) {
    // (a study opened while the run was asked for has the page)
    if (mine !== selection) return;
    await resume();
    write({ error: e.status === 404 ? 'Run no longer stored.' : message(e, 'Run status unavailable.') });
    return;
  }
  if (mine !== selection) return;
  const { setup, job: held } = read(), calculation = useProjects.getState().open.fea ?? null;
  const previous = unsaved('fea') ? { setup, job: held?.id ? held : null, calculation } : null;
  detach('fea');
  await loadSetup(job.setup, { runs: [job] }, { previous });
}

// The first time the page opens: the study it last held, with the run that solved it, else the newest run there is.
export async function initFea() {
  const linked = new URLSearchParams(globalThis.location?.search).get('job');
  if (linked) { started = true; await openLinked(linked); return; }
  if (started) return;
  started = true;
  await resume();
}
async function resume() {
  const mine = ++selection, { setup } = read(), calculation = useProjects.getState().open.fea?.id;
  write({ uploading: true });
  const [latest, saved] = await Promise.all([latestJob().catch(() => null),
    calculation ? apiJSON(`/api/calculations/${calculation}`).catch(() => null) : null]);
  if (mine !== selection) return;
  if (!setup.part) {
    if (latest) await openPart(() => getPart(latest.setup.part), () => withDefaults(latest.setup), 'Part unavailable.');
    else write({ uploading: false });
    if (latest && mine === selection) accept(latest, { show: true });
    return;
  }
  if (!await openPart(() => getPart(setup.part), () => read().setup, 'Part unavailable.') || mine !== selection) return;
  // (another study's run may be the newest: only this part's is shown)
  if (latest?.setup.part === setup.part && (isActive(latest) || latest.status === 'done')) { accept(latest, { show: sameStudy(latest.setup, setup, read().part) }); return; }
  const last = finished(saved?.runs);
  if (last) await openJob(last, mine);
}

// ---- edits ----
// An edit goes back to the part being set up: a result on show is no longer this set-up's.
function edit(patch) {
  const setup = { ...read().setup, ...patch };
  write({ setup, ...(read().view === 'result' ? { view: 'setup', field: null, probe: null } : {}) });
  keep(setup);
}
const replaceAt = (list, i, patch) => list.map((x, j) => (j === i ? { ...x, ...patch } : x));
const without = (list, i) => list.filter((_, j) => j !== i);
const currentCase = () => Math.min(read().caseIndex, read().setup.cases.length - 1);
const editLoads = (change) => { const { cases } = read().setup, i = currentCase(); edit({ cases: replaceAt(cases, i, { loads: change(cases[i].loads) }) }); };

export const setMaterial = (material) => edit({ material });
export const setMesh = (patch) => edit({ mesh: { ...read().setup.mesh, ...patch } });
export const setSupport = (i, patch) => edit({ supports: replaceAt(read().setup.supports, i, patch) });
export const setLoad = (i, patch) => editLoads((loads) => replaceAt(loads, i, pointed({ ...loads[i], ...patch }, read().part)));
export const setCase = (patch) => edit({ cases: replaceAt(read().setup.cases, currentCase(), patch) });
const release = () => write({ target: null, selection: [], picked: null });
export function addSupport(faces) { release(); edit({ supports: [...read().setup.supports, newSupport(faces)].slice(0, MAX_ITEMS) }); }
export function removeSupport(i) { release(); edit({ supports: without(read().setup.supports, i) }); }
export function addLoad(faces) { release(); editLoads((loads) => [...loads, newLoad(faces)].slice(0, MAX_ITEMS)); }
export function removeLoad(i) { release(); editLoads((loads) => without(loads, i)); }
export function addCase() {
  release();
  const { cases } = read().setup;
  edit({ cases: [...cases, newCase(cases.length + 1)].slice(0, MAX_CASES) });
  pickCase(read().setup.cases.length - 1);
}
export function removeCase() {
  const i = currentCase();
  release();
  edit({ cases: without(read().setup.cases, i) });
  pickCase(Math.max(0, i - 1));
}

// ---- picking faces ----
const itemOf = ({ kind, index }) => kind === 'support' ? read().setup.supports[index] : read().setup.cases[currentCase()].loads[index];
// A load's first faces suggest how its force is given: into a flat face, by components on anything else.
function facesPatch(item, faces) {
  if (item.type === undefined || item.faces.length || !faces.length || item.size || item.vector.some(Boolean)) return { faces };
  return { faces, by: normalOf(facesOf(read().part, faces)) ? 'normal' : 'xyz' };
}
function putFaces(target, faces) {
  const patch = facesPatch(itemOf(target), faces);
  if (target.kind === 'support') setSupport(target.index, patch); else setLoad(target.index, patch);
}
// The faces picked, and with a card being edited, that card's.
export function select(selection, picked = selection.at(-1) ?? null) {
  const { target } = read();
  write({ selection, picked });
  if (target) putFaces(target, selection);
}
export function pickFace(id) {
  if (read().view !== 'setup') return;
  const { selection } = read();
  if (id == null) { if (!read().target) select([]); return; }
  select(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id], id);
}
export function pickAll(ids) {
  const { selection, picked } = read();
  select([...new Set([...selection, ...ids])], picked);
}
// Clicks go to a card's faces until it is picked again or another is.
export function setTarget(target) {
  if (read().view === 'result') setView('setup');
  write(target ? { target, selection: itemOf(target).faces, picked: null } : { target: null, selection: [], picked: null });
}
// The faces picked first, then what they are: they fill the first card without any, else a new one. → its index
export function use(kind) {
  const { selection, setup } = read(), list = kind === 'support' ? setup.supports : setup.cases[currentCase()].loads;
  const at = list.findIndex((x) => !x.faces.length), index = at < 0 ? list.length : at;
  if (index >= MAX_ITEMS) return null;
  if (at < 0) { if (kind === 'support') addSupport(); else addLoad(); }
  putFaces({ kind, index }, selection);
  release();
  return index;
}
export const matching = ({ part, picked }) => { const face = part?.faces.find((f) => f.id === picked); return face ? inGroup(part.faces, face) : []; };

export const setHover = (hover) => { if (hover !== read().hover) write({ hover }); };
export const setProbe = (probe) => { if (probe !== read().probe) write({ probe }); };
