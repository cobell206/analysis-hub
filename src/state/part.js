// The CAD part, editable set-up, mesh estimates, and the current CFD job and result selection.
import { create } from 'zustand';
import { loadJSON, saveJSON } from '../lib/format.js';
import { validSetup } from '../lib/cfd/placement.js';
import { cancelPartJob, getPart, getPartJob, getPartView, latestPartJob, planPart, samplePart, startPartJob, uploadPart } from '../lib/cfd/api.js';
import { fieldRanges } from '../lib/view3d/colormap.js';
import { parseVolume } from '../lib/view3d/layers/parse.js';

const DEFAULT = { part: '', physics: 'heat', flow: '+x', up: '+z', mount: 'floor', U: 3, W: 10, fidelity: 'draft' };
const STORED = 'analysis-cfd-setup';
const FIDELITIES = ['draft', 'standard', 'fine'];
const physicsOf = (setup) => setup?.physics ?? DEFAULT.physics;

function defaultLayers(physics) {
  const drag = physics === 'drag';
  return { surface: true, section: false, streamlines: true, hotspot: !drag, sectionAxis: 'y', sectionAt: 0.5,
    sectionField: 'speed', streamColour: drag ? 'speed' : 'T', cells: false,
    ranges: drag ? { cp: null, speed: null, p: null } : { T: null, air: null, speed: null, p: null } };
}

export const usePart = create(() => ({
  part: null, partError: null, uploading: false, setup: DEFAULT, plan: null, planning: false, job: null, error: null,
  shown: null, view: null, viewLoading: false,
  layers: defaultLayers(DEFAULT.physics),
  probe: null,
}));
const read = usePart.getState, write = usePart.setState;
const active = (job) => job?.status === 'queued' || job?.status === 'running';
const message = (e, fallback) => e instanceof TypeError ? fallback : e.message || fallback;
export const sameSetup = (a, b) => Object.keys(DEFAULT).every((key) => a[key] === b[key])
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
const bestView = (job) => FIDELITIES.findLast((fidelity) => job?.runs.some((r) => r.fidelity === fidelity && r.view));
export const canShowResult = ({ job, setup }) => job && physicsOf(job.setup) === setup.physics;

// Keep edited ranges when another fidelity arrives and follow the new defaults for the other fields.
function dragRanges(layers, previous, next) {
  return { ...layers, ranges: Object.fromEntries(Object.entries(layers.ranges).map(([field, range]) =>
    [field, range == null || range === previous?.[field] ? next?.[field] ?? null : range])) };
}

function closeView() {
  following = false;
  viewRequest = null;
  const { layers, setup, view } = read();
  return { shown: null, view: null, viewLoading: false, probe: null,
    ...(view && setup.physics === 'drag' ? { layers: dragRanges(layers, view.ranges, null) } : {}) };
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
    const { layers, setup, view } = read();
    write({ shown: target, view: data, viewLoading: false, probe: null,
      ...(setup.physics === 'drag' ? { layers: dragRanges(layers, view?.ranges, data.ranges) } : {}) });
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

let pollTimer, pollGeneration = 0, cancelling = false;
function acceptJob(job) {
  write({ job });
  followView(job);
}

function pollJob(job, generation) {
  clearTimeout(pollTimer);
  if (!active(job)) return;
  const poll = async () => {
    if (generation !== pollGeneration) return;
    try {
      const next = await getPartJob(job.id);
      if (generation !== pollGeneration) return;
      acceptJob(next);
      pollJob(next, generation);
    } catch {
      if (generation === pollGeneration) pollTimer = setTimeout(poll, 1500);
    }
  };
  pollTimer = setTimeout(poll, 1500);
}

let partRequest = 0;
function putPart(part, setup) {
  const changed = setup.physics !== read().setup.physics;
  write({ ...closeView(), part, setup, plan: null, uploading: false, partError: null,
    ...(changed ? { layers: defaultLayers(setup.physics) } : {}) });
  estimate();
}

function savedSetup(part, saved) {
  return saved?.part === part.id ? { ...DEFAULT, ...saved, physics: physicsOf(saved) }
    : { ...DEFAULT, part: part.id, physics: read().setup.physics };
}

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

// Ask for the sample and latest job together. An explicit CAD upload takes precedence over initialization.
let started = false;
export async function initPart() {
  if (started) return;
  started = true;
  const current = ++partRequest, saved = loadJSON(STORED, null);
  write({ uploading: true });
  const sample = samplePart().then((part) => ({ part }), (e) => ({ error: message(e, 'Sample part unavailable.') }));
  const latest = await latestPartJob().then((job) => ({ job }), (e) => ({ error: message(e, 'Latest run unavailable.') }));
  if (latest.job) {
    const { job } = latest;
    if (current === partRequest) {
      const fromJob = { ...DEFAULT, ...job.setup, physics: physicsOf(job.setup) };
      const restored = saved?.part === job.part.id && physicsOf(saved) === fromJob.physics
        ? savedSetup(job.part, saved) : fromJob;
      putPart(job.part, restored);
      following = sameSetup(restored, fromJob);
    }
    if (!read().job) {
      acceptJob(job);
      pollJob(job, ++pollGeneration);
    }
    return;
  }
  if (current !== partRequest) return;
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
  write({ ...closeView(), setup: next, plan: null, ...(changed ? { layers: defaultLayers(next.physics) } : {}) });
  if (part) saveJSON(STORED, next);
  estimate();
}

export async function run() {
  const { part, setup, uploading, job, plan } = read();
  if (!part?.closed || uploading || validSetup(setup) || active(job)) return;
  const current = ++pollGeneration;
  clearTimeout(pollTimer);
  show(null);
  write({ job: { id: null, status: 'queued', submitted: null, finished: null, error: null,
    setup, part, plan, progress: null, runs: [], sensitivity: null }, error: null });
  following = true;
  try {
    const next = await startPartJob(setup);
    acceptJob(next);
    pollJob(next, current);
  } catch (e) {
    following = false;
    write({ job, error: message(e, 'Run could not start.') });
  }
}

export async function cancel() {
  const { job } = read();
  if (!job?.id || !active(job) || cancelling) return;
  cancelling = true;
  const generation = ++pollGeneration;
  clearTimeout(pollTimer);
  write({ error: null });
  try {
    const next = await cancelPartJob(job.id);
    acceptJob(next);
    pollJob(next, generation);
  } catch (e) {
    write({ error: message(e, 'Run could not be cancelled.') });
    pollJob(job, generation);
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
