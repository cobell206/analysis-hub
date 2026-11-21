// The CAD part, editable set-up, mesh estimates, and the CFD job, result selection and retained readout.
import { create } from 'zustand';
import { loadJSON, saveJSON } from '../lib/format.js';
import { validSetup } from '../lib/cfd/placement.js';
import { attachPartJob, cancelPartJob, getPart, getPartJob, getPartView, latestPartJob, planPart, samplePart, startPartJob, uploadPart } from '../lib/cfd/api.js';
import { fieldRanges } from '../lib/view3d/colormap.js';
import { parseVolume } from '../lib/view3d/layers/parse.js';
import { bestView, finishedRuns, resultRun } from '../features/cfd/result/format.js';
import { refreshCfdRuns, useProjects } from './projects.js';

export const DEFAULT_SETUP = { part: 'sample', physics: 'heat', flow: '+x', up: '+z', mount: 'floor', U: 3, W: 10, fidelity: 'draft' };
const STORED = 'analysis-cfd-setup';
const physicsOf = (setup) => setup?.physics ?? DEFAULT_SETUP.physics;
const withDefaults = (setup) => ({ ...DEFAULT_SETUP, ...setup, physics: physicsOf(setup) });
// Before the CFD page has opened in this window, the set-up is the one it last held (Projects compares it with a save).
const lastSetup = () => { const saved = loadJSON(STORED, null); return saved ? withDefaults(saved) : DEFAULT_SETUP; };

function defaultLayers(physics) {
  const drag = physics === 'drag';
  return { surface: true, section: false, streamlines: true, hotspot: !drag, sectionAxis: 'y', sectionAt: 0.5,
    sectionField: 'speed', streamColour: drag ? 'speed' : 'T', cells: false,
    ranges: drag ? { cp: null, speed: null, p: null } : { T: null, air: null, speed: null, p: null } };
}

export const usePart = create(() => ({
  part: null, partError: null, uploading: true, setup: lastSetup(), plan: null, planning: false, job: null, error: null,
  savedRun: false, lastResult: null,
  shown: null, view: null, viewLoading: false,
  layers: defaultLayers(DEFAULT_SETUP.physics),
  probe: null,
}));
const read = usePart.getState, write = usePart.setState;
const active = (job) => job?.status === 'queued' || job?.status === 'running';
const message = (e, fallback) => e instanceof TypeError ? fallback : e.message || fallback;
export const sameSetup = (a, b) => !!a && Object.keys(DEFAULT_SETUP).every((key) => (a[key] ?? DEFAULT_SETUP[key]) === b[key])
  && ['up', 'down', 'side', 'top'].every((key) => a.margins?.[key] === b.margins?.[key]);

let planTimer, planRequest, planError;
function estimate() {
  clearTimeout(planTimer);
  planRequest?.abort();
  const { part, setup, error } = read();
  const planning = Boolean(part && !validSetup(setup));
  write({ plan: null, planning, ...(planError && error === planError ? { error: null } : {}) });
  planError = null;
  if (!planning) return;
  const request = new AbortController();
  planRequest = request;
  planTimer = setTimeout(async () => {
    try {
      const plan = await planPart(setup, request.signal);
      if (!request.signal.aborted) write({ plan, planning: false });
    } catch (e) {
      if (!request.signal.aborted) {
        planError = message(e, 'Mesh estimate unavailable.');
        write({ planning: false, ...(read().error ? {} : { error: planError }) });
      }
    }
  }, 300);
}

const views = new Map();
let following = true, viewRequest;
const matchesPartAndPhysics = (job, setup) => !!job && (job.part?.id ?? job.setup?.part) === setup.part
  && physicsOf(job.setup) === setup.physics;
export const canShowResult = ({ job, setup, savedRun = false }) => !!job && (savedRun || matchesPartAndPhysics(job, setup));

export function resultForTiles(state) {
  const { job, shown, setup, lastResult } = state;
  const currentJob = canShowResult(state);
  const current = currentJob ? finishedRuns(job) : [];
  const previous = !current.length && canShowResult({ job: lastResult?.job, setup }) ? lastResult : null;
  const source = previous?.job ?? job;
  const runs = previous ? finishedRuns(source) : current;
  const run = resultRun(source, previous ? previous.shown : shown, runs);
  const setupChanged = !!run && !sameSetup(source.setup, setup);
  const running = currentJob && active(job);
  const stale = running && !!run && (!!previous || setupChanged);
  return { job: source, run, runs, setupChanged, physics: run ? physicsOf(source.setup) : setup.physics,
    state: stale ? 'stale' : run ? undefined : running ? 'loading' : 'empty',
    busy: stale || (running && !run), showable: !previous && currentJob };
}

// Keep edited ranges when another fidelity arrives and follow the new defaults for the other fields.
function dragRanges(layers, previous, next) {
  return { ...layers, ranges: Object.fromEntries(Object.entries(layers.ranges).map(([field, range]) =>
    [field, range == null || range === previous?.[field] ? next?.[field] ?? null : range])) };
}

function closeView() {
  following = false;
  viewRequest = null;
  const { job, layers, setup, view } = read();
  const physics = view ? physicsOf(job?.setup) : setup.physics;
  return { shown: null, view: null, viewLoading: false, probe: null,
    ...(physics !== setup.physics ? { layers: defaultLayers(setup.physics) }
      : view && physics === 'drag' ? { layers: dragRanges(layers, view.ranges, null) } : {}) };
}

function followView(job, failed) {
  // Let the first finished run reach the screen while a finer result becomes available.
  if (!following || viewRequest || !canShowResult(read())) return;
  const fidelity = bestView(job);
  if (fidelity && fidelity !== failed) selectView(job, fidelity);
}

function selectView(job, fidelity) {
  const { shown, view } = read();
  if (shown?.job === job.id && shown.fidelity === fidelity && view) {
    if (viewRequest) {
      viewRequest = null;
      write({ viewLoading: false });
    }
    return;
  }
  if (viewRequest?.job === job.id && viewRequest.fidelity === fidelity) return;
  const target = { job: job.id, fidelity }, key = JSON.stringify([job.id, fidelity]);
  viewRequest = target;
  if (!views.has(key)) {
    views.set(key, getPartView(job.id, fidelity).then((data) => {
      const volume = parseVolume(data.volume);
      return { ...data, volume, ranges: fieldRanges(data.json, volume) };
    }).catch((e) => { views.delete(key); throw e; }));
  }
  write({ viewLoading: true, error: null });
  views.get(key).then((data) => {
    if (viewRequest !== target) return;
    viewRequest = null;
    const { layers, setup, view } = read(), physics = physicsOf(job.setup);
    const current = !view && physics !== setup.physics ? defaultLayers(physics) : layers;
    write({ shown: target, view: data, viewLoading: false, probe: null,
      layers: physics === 'drag' ? dragRanges(current, view?.ranges, data.ranges) : current });
    followView(read().job);
  }).catch((e) => {
    if (viewRequest !== target) return;
    viewRequest = null;
    write({ viewLoading: false, error: message(e, 'Result files unavailable.') });
    followView(read().job, fidelity);
  });
}

export function show(fidelity) {
  if (fidelity == null) {
    write(closeView());
    return;
  }
  const state = read(), { job } = state;
  if (canShowResult(state) && job.runs.some((r) => r.fidelity === fidelity && r.view)) {
    following = fidelity === bestView(job);
    selectView(job, fidelity);
  }
}

const polls = new Map();
// (submitting: the job request in flight, so a save made meanwhile can wait for the job's id)
let selection = 0, cancelling = false, submitting = null;
function acceptJob(job) {
  write({ job, ...(matchesPartAndPhysics(job, read().setup) && finishedRuns(job).length ? { lastResult: null } : {}) });
  followView(job);
}

function stopPolling(id) {
  clearTimeout(polls.get(id)?.timer);
  polls.delete(id);
}

function pollJob(job, calculation) {
  stopPolling(job.id);
  if (!active(job)) return;
  const request = { calculation, timer: null };
  polls.set(job.id, request);
  const current = () => polls.get(job.id) === request;
  const poll = async () => {
    try {
      const next = await getPartJob(job.id);
      if (!current()) return;
      if (read().job?.id === job.id) acceptJob(next);
      if (!active(next)) {
        stopPolling(job.id);
        refreshCfdRuns(calculation);
        return;
      }
      if (next.status === 'running') {
        const { cfdRuns, open } = useProjects.getState();
        if (calculation && open.cfd?.id === calculation && cfdRuns.some((r) => r.id === job.id && r.status === 'queued')) {
          useProjects.setState({ cfdRuns: cfdRuns.map((r) => r.id === job.id ? { ...r, status: next.status } : r) });
        }
      }
    } catch (e) {
      if (!current()) return;
      if (e.status === 404) {
        stopPolling(job.id);
        if (read().job?.id === job.id) write({ job: null, ...closeView(), error: 'Run no longer stored.' });
        return;
      }
    }
    request.timer = setTimeout(poll, 1500);
  };
  request.timer = setTimeout(poll, 1500);
}

let partRequest = 0;
function putPart(part, setup, patch) {
  const previous = read();
  const changed = setup.physics !== previous.setup.physics;
  write({ ...closeView(), part, setup, savedRun: false, plan: null, uploading: false, partError: null,
    ...(changed ? { layers: defaultLayers(setup.physics) } : {}),
    ...(changed || part?.id !== previous.part?.id ? { lastResult: null } : {}), ...patch });
  estimate();
}

const savedSetup = (part, saved) => saved?.part === part.id ? withDefaults(saved)
  : { ...DEFAULT_SETUP, part: part.id, physics: read().setup.physics };

async function loadPart(request, fallback) {
  const current = ++partRequest;
  write({ uploading: true, partError: null });
  try {
    const part = await request();
    if (current !== partRequest) return;
    const setup = savedSetup(part, loadJSON(STORED, null));
    putPart(part, setup);
    saveJSON(STORED, setup);
  } catch (e) {
    if (current === partRequest) write({ uploading: false, partError: message(e, fallback) });
  }
}

export function openFile(file) {
  if (!/\.(step|stp|stl)$/i.test(file.name)) {
    write({ partError: 'Unsupported CAD file.' });
    return;
  }
  return loadPart(() => uploadPart(file), 'CAD upload failed.');
}

export function loadSample() {
  return loadPart(samplePart, 'Sample part unavailable.');
}

let started = false;
async function replaceSetup(inputs, request, fallback) {
  started = true;
  const current = ++partRequest, picked = ++selection, setup = withDefaults(inputs);
  putPart(null, setup, { uploading: true, job: null, lastResult: null, error: null });
  saveJSON(STORED, setup);
  try {
    const part = await request();
    if (current !== partRequest) return false;
    putPart(part, read().setup);
  } catch (e) {
    if (current !== partRequest) return false;
    write({ uploading: false, partError: e.status === 404 ? 'CAD part no longer stored.' : message(e, fallback) });
  }
  return picked === selection;
}

export function loadSetup(inputs) {
  return replaceSetup(inputs, () => inputs.part === 'sample' ? samplePart() : getPart(inputs.part), 'Part unavailable.');
}

export function resetSetup() {
  return replaceSetup(DEFAULT_SETUP, samplePart, 'Sample part unavailable.');
}

// Show a run again. The set-up being edited stays as it is: the result is drawn on the run's own part, and the
// numbers tile says what was run.
export async function openRun(id, calculation = useProjects.getState().open.cfd?.id) {
  started = true;
  const current = partRequest, picked = ++selection;
  const selected = () => current === partRequest && picked === selection;
  try {
    const job = await getPartJob(id);
    if (!selected()) return;
    partRequest++;
    write({ ...closeView(), uploading: false, savedRun: true, error: null, ...(read().job?.id !== id ? { lastResult: null } : {}) });
    following = true;
    acceptJob(job);
    if (active(job)) pollJob(job, calculation);
    else if (polls.has(id)) {
      stopPolling(id);
      refreshCfdRuns(calculation);
    }
  } catch (e) {
    if (selected()) write({ error: e.status === 404 ? 'Run no longer stored.' : message(e, 'Run status unavailable.') });
  }
}

// The job on the page was run before its set-up was saved: it becomes the new calculation's first run.
export async function attachRun(calculation) {
  await submitting?.catch(() => {});
  const { job, setup } = read();
  if (!job?.id || !sameSetup(job.setup, setup)) return;
  try {
    await attachPartJob(job.id, calculation);
    if (polls.has(job.id)) pollJob(job, calculation);
  } catch { /* the set-up is saved; the run stays in the job store */ }
}

// An explicit load takes precedence over the latest standalone job.
export async function initPart() {
  if (started) return;
  started = true;
  const calculation = useProjects.getState().open.cfd?.id;
  if (calculation) {
    // The page's own draft of the calculation survives a reload, edits included; the saved copy is loaded only by
    // opening the calculation from Projects.
    if (!await loadSetup(read().setup)) return;
    const picked = selection;
    await refreshCfdRuns(calculation);
    const newest = useProjects.getState().cfdRuns[0];
    if (newest && picked === selection) await openRun(newest.id, calculation);
    return;
  }
  const current = ++partRequest, saved = loadJSON(STORED, null);
  write({ uploading: true });
  const sample = samplePart().then((part) => ({ part }), (e) => ({ error: message(e, 'Sample part unavailable.') }));
  const latest = await latestPartJob().then((job) => ({ job }), (e) => ({ error: message(e, 'Latest run unavailable.') }));
  if (current !== partRequest) return;
  if (latest.job) {
    const { job } = latest;
    const fromJob = withDefaults(job.setup);
    const restored = saved?.part === job.part.id && physicsOf(saved) === fromJob.physics
      ? savedSetup(job.part, saved) : fromJob;
    putPart(job.part, restored);
    following = sameSetup(restored, fromJob);
    if (!read().job) {
      acceptJob(job);
      pollJob(job);
    }
    return;
  }
  const initial = saved?.part && saved.part !== 'sample'
    ? await getPart(saved.part).then((part) => ({ part }), () => sample)
    : await sample;
  if (current !== partRequest) return;
  if (initial.part) putPart(initial.part, savedSetup(initial.part, saved));
  else write({ uploading: false, partError: initial.error });
  if (latest.error && initial.part) write({ error: latest.error });
}

export function setSetup(patch) {
  const { part, setup } = read();
  const next = { ...setup, ...patch, part: setup.part };
  const changed = setup.physics !== next.physics;
  if (changed) delete next.margins;
  else if (patch.margins) next.margins = { ...setup.margins, ...patch.margins };
  if (sameSetup(setup, next)) return;
  write({ ...closeView(), setup: next, savedRun: false, plan: null,
    ...(changed ? { layers: defaultLayers(next.physics), lastResult: null } : {}) });
  if (part) saveJSON(STORED, next);
  estimate();
}

export async function run() {
  const { part, setup, uploading, job, plan, savedRun, shown, view, layers, lastResult } = read();
  if (!part?.closed || uploading || validSetup(setup) || active(job)) return;
  selection++;
  const calculation = useProjects.getState().open.cfd?.id;
  const pending = { id: null, status: 'queued', submitted: null, finished: null, error: null,
    setup, part, plan, progress: null, runs: [], sensitivity: null };
  const previous = matchesPartAndPhysics(job, setup) && finishedRuns(job).length ? { job, shown } : lastResult;
  write({ ...closeView(), savedRun: false, job: pending, lastResult: previous, error: null });
  following = true;
  const request = startPartJob(setup, calculation);
  submitting = request;
  try {
    const next = await request;
    if (read().job === pending) acceptJob(next);
    pollJob(next, calculation);
    await refreshCfdRuns(calculation);
  } catch (e) {
    const current = read();
    if (current.job !== pending) return;
    following = false;
    write({ job, ...(current.setup === setup ? { savedRun, shown, view, layers, lastResult } : {}),
      error: message(e, 'Run could not start.') });
  } finally {
    if (submitting === request) submitting = null;
  }
}

export async function cancel() {
  const { job } = read();
  if (!job?.id || !active(job) || cancelling) return;
  cancelling = true;
  const { calculation } = polls.get(job.id) ?? {};
  stopPolling(job.id);
  write({ error: null });
  try {
    const next = await cancelPartJob(job.id);
    if (read().job?.id === job.id) acceptJob(next);
    pollJob(next, calculation);
    await refreshCfdRuns(calculation);
  } catch (e) {
    if (read().job?.id === job.id) write({ error: message(e, 'Run could not be cancelled.') });
    pollJob(job, calculation);
  } finally {
    cancelling = false;
  }
}

export function setLayers(patch) {
  const { layers } = read();
  write({ layers: { ...layers, ...patch, ranges: patch.ranges ? { ...layers.ranges, ...patch.ranges } : layers.ranges }, probe: null });
}

export function setProbe(probe) {
  if (probe !== read().probe) write({ probe });
}
