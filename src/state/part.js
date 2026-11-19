// The CAD part, editable set-up, mesh estimates, and the current CFD job and result selection.
import { create } from 'zustand';
import { loadJSON, saveJSON } from '../lib/format.js';
import { validSetup } from '../lib/cfd/placement.js';
import { cancelPartJob, getPart, getPartJob, getPartView, latestPartJob, planPart, samplePart, startPartJob, uploadPart } from '../lib/cfd/api.js';
import { fieldRanges } from '../lib/view3d/colormap.js';
import { parseVolume } from '../lib/view3d/layers/parse.js';

const DEFAULT = { part: '', flow: '+x', up: '+z', mount: 'floor', U: 3, W: 10, fidelity: 'draft' };
const STORED = 'analysis-cfd-setup';
const FIDELITIES = ['draft', 'standard', 'fine'];

export const usePart = create(() => ({
  part: null, partError: null, uploading: false, setup: DEFAULT, plan: null, planning: false, job: null, error: null,
  shown: null, view: null, viewLoading: false,
  layers: { surface: true, section: false, streamlines: true, hotspot: true, sectionAxis: 'y', sectionAt: 0.5,
    sectionField: 'speed', streamColour: 'T', cells: false, ranges: { T: null, air: null, speed: null, p: null } },
  probe: null,
}));
const read = usePart.getState, write = usePart.setState;
const active = (job) => job?.status === 'queued' || job?.status === 'running';
const message = (e, fallback) => e instanceof TypeError ? fallback : e.message || fallback;
const sameSetup = (a, b) => Object.keys(DEFAULT).every((key) => a[key] === b[key])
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

function followView(job, failed) {
  // Let the first finished run reach the screen while a finer result becomes available.
  if (!following || viewRequest) return;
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
    write({ shown: target, view: data, viewLoading: false, probe: null });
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
    following = false;
    viewRequest = null;
    write({ shown: null, view: null, viewLoading: false, probe: null });
    return;
  }
  const { job } = read();
  if (job?.runs.some((r) => r.fidelity === fidelity && r.view)) {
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
  show(null);
  write({ part, setup, uploading: false, partError: null });
  estimate();
}

function savedSetup(part, saved = loadJSON(STORED, null)) {
  return saved?.part === part.id ? { ...DEFAULT, ...saved } : { ...DEFAULT, part: part.id };
}

async function loadPart(request, fallback) {
  const current = ++partRequest;
  write({ uploading: true, partError: null });
  try {
    const part = await request();
    if (current !== partRequest) return;
    const setup = savedSetup(part);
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
      const restored = saved?.part === job.part.id ? savedSetup(job.part, saved) : job.setup;
      putPart(job.part, restored);
      following = sameSetup(restored, job.setup);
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
  if (patch.margins) next.margins = { ...setup.margins, ...patch.margins };
  if (sameSetup(setup, next)) return;
  show(null);
  write({ setup: next });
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
