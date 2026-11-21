// The CFD figures, field ranges and checks use the same rules in every panel.
import { tickWidth } from '../../../lib/chartLayout.js';
import { fmt, niceTicks as chartTicks } from '../../../lib/format.js';
import { niceTicks } from '../../../lib/view3d/colormap.js';

export const FIDELITIES = { draft: 'Draft', standard: 'Standard', fine: 'Fine' };
export const FIELD_DECIMALS = { T: 1, air: 1, speed: 2, p: 2, cp: 2 };

export const runOrder = (fidelity) => ({ draft: ['draft'], standard: ['draft', 'standard'], fine: ['standard', 'fine'] })[fidelity] ?? [];
export const finishedRuns = (job) => (job?.runs ?? []).filter((run) => run.status === 'done' && run.numbers);
export const physicsOf = (setup) => setup?.physics ?? 'heat';
export const matchesPartAndPhysics = (job, setup) => !!job && (job.part?.id ?? job.setup?.part) === setup.part
  && physicsOf(job.setup) === setup.physics;
export const canShowResult = ({ job, setup, savedRun = false }) => !!job && (savedRun || matchesPartAndPhysics(job, setup));

// What a run solves, in a line: the part, the physics and the air speed (and a heat run's power).
export const runLine = (part, setup) => [part.name, setup.physics ?? 'heat', `${setup.U} m/s`,
  ...(setup.physics === 'drag' ? [] : [`${setup.W} W`])].join(', ');

// The run a result panel reports: the one in the view, or the finest finished while the set-up is on screen.
export function resultRun(job, shown, runs = finishedRuns(job)) {
  return (shown?.job === job?.id && runs.find((run) => run.fidelity === shown?.fidelity)) || runs.at(-1);
}

export function bestView(job) {
  return Object.keys(FIDELITIES).findLast((fidelity) => job?.runs.some((run) => run.fidelity === fidelity && run.view));
}

export function etaText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return '< 1 min';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `~${minutes} min` : `~${Number((seconds / 3600).toFixed(1))} h`;
}

const STAGES = { queued: 'Queued', meshing: 'Meshing', solving: 'Solving', fields: 'Writing fields' };

// The title keeps the full status readable when the row truncates the visible line.
export function runStatusDetails(job, plan) {
  if (job?.status === 'failed') return { text: job.error || 'Run failed' };
  if (job?.status !== 'queued' && job?.status !== 'running') return null;

  const progress = job.progress, stage = progress?.stage ?? 'queued';
  const order = runOrder(job.setup?.fidelity), fidelity = progress?.fidelity ?? order[0];
  const current = FIDELITIES[fidelity], index = order.indexOf(fidelity);
  const mesh = current && order.length > 1 ? `${current}${index >= 0 ? ` ${index + 1}/${order.length}` : ''}` : null;
  const minutes = (job.plan ?? plan)?.levels?.[fidelity]?.minutes;
  const seconds = stage === 'fields' ? null : progress?.etaSeconds ?? (Number.isFinite(minutes) ? minutes * 60 : null);
  const eta = etaText(seconds);
  const { iteration, of } = progress ?? {};
  const count = stage === 'solving' && Number.isFinite(of) && of > 0 && Number.isFinite(iteration)
    ? `${fmt(iteration, 0)} / ${fmt(of, 0)}` : null;
  const label = STAGES[stage];
  return { text: [label, count, mesh, eta].filter(Boolean).join(' '), label, count, mesh, eta };
}

export function convergenceRuns(job, shown) {
  const runs = finishedRuns(job);
  const live = job?.status === 'running' ? job.progress : null;
  const hasLive = live?.fidelity && live.history?.iteration?.length && !runs.some((run) => run.fidelity === live.fidelity);
  const selected = shown?.job === job?.id ? shown?.fidelity : hasLive ? live.fidelity : runs.at(-1)?.fidelity;
  const traces = runs.map((run) => ({ ...run, dimmed: run.fidelity !== selected }));
  if (hasLive) traces.push({ fidelity: live.fidelity, history: live.history, dimmed: false });
  return traces;
}

export function convergenceFrame({ job, shown, setup, savedRun }) {
  if (!canShowResult({ job, setup, savedRun })) return { physics: setup.physics, runs: [], state: 'empty' };

  const runs = convergenceRuns(job, shown);
  const active = job.status === 'queued' || job.status === 'running';
  const state = runs.length ? undefined : active ? 'loading' : 'empty';
  return { physics: physicsOf(job.setup), runs, state };
}

export function legendFields({ surface, section, sectionField, streamlines, streamColour }, drag) {
  if (drag) {
    const fields = [];
    if (surface) fields.push('cp');
    if (streamlines || (section && sectionField !== 'p')) fields.push('speed');
    if (section && sectionField === 'p') fields.push('p');
    return fields;
  }
  // (a temperature section cuts through the part too, on the part's scale)
  const fields = [];
  if (surface || (section && sectionField === 'T')) fields.push('T');
  if ((section && sectionField === 'T') || (streamlines && streamColour === 'T')) fields.push('air');
  if (section && (sectionField === 'speed' || sectionField === 'p')) fields.push(sectionField);
  return fields;
}

// Three to five round values across the whole scale, its ends apart: the first spacing that gives three.
export function legendTicks(lo, hi) {
  if (!(hi > lo)) return [];
  let ticks = [];
  for (let count = 4; count <= 9 && ticks.length < 3; count++) {
    const next = niceTicks(lo, hi, count).filter((value) => value > lo && value < hi);
    if (next.length > 5) break;
    ticks = next;
  }
  return ticks;
}

export function numberText(value, decimals) {
  if (!Number.isFinite(value) || value === 0) return fmt(value, decimals);
  const exponent = Math.floor(Math.log10(Math.abs(value)));
  if (exponent < -5 || exponent > 5) return value.toExponential(2).replaceAll('-', '−');
  return fmt(value, Math.min(6, Math.max(0, 3 - exponent), Math.max(decimals, 1 - exponent)));
}

export function cdText(value) {
  if (!Number.isFinite(value)) return '–';
  const text = value !== 0 && Math.abs(value) < 0.001 ? value.toExponential(2) : value.toPrecision(3);
  return text.replaceAll('-', '−');
}

export function frontalArea(mm2) {
  if (!Number.isFinite(mm2)) return ['–', ''];
  if (mm2 >= 100_000) return [numberText(mm2 / 1e6, 3), 'm²'];
  const cm2 = mm2 / 100;
  return [numberText(cm2, cm2 < 100 ? 1 : 0), 'cm²'];
}

export function rangeEndText(value, span, decimals) {
  const text = numberText(value, decimals);
  if (!(span > 0) || Math.abs(value - Number(text.replaceAll('−', '-'))) <= span / 24) return text;
  const precision = Math.min(15, Math.max(4, Math.ceil(Math.log10(Math.abs(value) / span)) + 2));
  return String(Number(value.toPrecision(precision))).replaceAll('-', '−');
}

export function monitorPoints(history, field) {
  return history?.iteration?.flatMap((iteration, i) => {
    const value = history[field]?.[i];
    return Number.isFinite(iteration) && Number.isFinite(value) ? [[iteration, value]] : [];
  }) ?? [];
}

// Each run contributes its full range over the latter half of its iterations.
export function dragBounds(traces) {
  let lo = Infinity, hi = -Infinity;
  for (const points of traces) {
    if (!points.length) continue;
    const middle = (points[0][0] + points.at(-1)[0]) / 2;
    for (const [iteration, cd] of points) {
      if (iteration < middle) continue;
      lo = Math.min(lo, cd);
      hi = Math.max(hi, cd);
    }
  }
  if (!Number.isFinite(lo)) return [0, 1];
  const span = hi - lo, pad = span ? Math.max(span * 0.08, (1e-6 - span) / 2) : 0.0025;
  return [lo - pad, hi + pad];
}

export function dragLayout(series, refs, width, fontPx) {
  const x1 = Math.max(1, ...series.map(({ pts }) => pts.at(-1)[0]), ...refs.map(({ x }) => x));
  const [lo, hi] = dragBounds(series.flatMap(({ pts, mean }) => mean ? [pts, [[mean.end, mean.cd]]] : [pts]));
  let yTicks = [];
  if (series.length) {
    const { ticks, step } = chartTicks(lo, hi, 3);
    const digits = Math.max(0, -Math.floor(Math.log10(step)));
    yTicks = ticks.map((y) => ({ y, text: fmt(y, digits) }));
  }
  const L = Math.ceil(26 + Math.max(0, ...yTicks.map(({ text }) => tickWidth(text, fontPx)))), R = width - 12;
  const span = Math.max(1, R - L);
  const xt = series.length ? chartTicks(0, x1, span > 420 ? 6 : span > 200 ? 4 : 3) : { ticks: [], step: 1 };
  const X = (x) => L + span * x / x1;
  const labels = settledLabels(refs, { L, X }, fontPx);
  // Keep space for both settled markers when a job compares two meshes.
  const rowHeight = fontPx + 3, top = 26 + 2 * rowHeight;
  const bottom = top + 120, Y = (y) => bottom - 120 * (y - lo) / (hi - lo);
  return { L, R, X, Y, x0: 0, x1, xt, yTicks, labels, rowHeight, top, bottom, height: bottom + 40 };
}

// The stored history is sampled, but the reported mean uses the run's last solver iterations: 200 unless it says fewer.
export function dragMeanLine(numbers, points) {
  const end = points.at(-1)?.[0] ?? numbers?.iterations;
  if (!Number.isFinite(numbers?.cd) || !Number.isFinite(end)) return null;
  const start = Math.max(points[0]?.[0] ?? 1, end - (numbers.averaged ?? 200) + 1);
  return { start, end, cd: numbers.cd };
}

export function settledRefs(runs) {
  const settled = runs.filter(({ numbers }) => Number.isFinite(numbers?.settled));
  return [...new Set(settled.map(({ numbers }) => numbers.settled))].map((x) => {
    const entries = settled.filter(({ numbers }) => numbers.settled === x);
    const label = runs.length === 1 || entries.length > 1 ? 'Settled' : `${FIDELITIES[entries[0].fidelity]} settled`;
    return { x, label: `${label} ${fmt(x, 0)}` };
  });
}

// Keep the chart's usual label anchors and place intersecting labels on separate rows.
export function settledLabels(refs, { L, X }, fontPx) {
  const rows = [];
  return refs.map(({ x, label }) => {
    const at = X(x), anchor = at - L < 90 ? 'start' : 'end';
    const labelX = at + (anchor === 'start' ? 6 : -6), width = label.length * fontPx * 0.6;
    const left = anchor === 'start' ? labelX : labelX - width, right = left + width;
    const free = rows.findIndex((row) => row.every(([lo, hi]) => right + 4 <= lo || left >= hi + 4));
    const row = free === -1 ? rows.length : free;
    (rows[row] ??= []).push([left, right]);
    return { row, labelX, anchor };
  });
}

export function editedRange(range, index, input) {
  const text = input.trim().replaceAll('−', '-');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const next = range.map((value, i) => i === index ? Number(text) : value);
  // The renderer sends the bounds and subtracts them in single precision.
  const [lo, hi] = next.map(Math.fround), span = Math.fround(hi - lo);
  return Number.isFinite(span) && span > 0 ? next : null;
}

const percent = (value, sign) => Number.isFinite(value) ? `${fmt(value, 1, sign)}%` : '–';
const magnitude = (value) => Number.isFinite(value) ? Math.abs(value) : NaN;
const within = (value, good, warn) => !Number.isFinite(value) ? undefined : value <= good ? 'good' : value <= warn ? 'warn' : 'crit';
const atLeast = (value, good, warn) => !Number.isFinite(value) ? undefined : value >= good ? 'good' : value >= warn ? 'warn' : 'crit';

function meshSize(mesh) {
  const { fluidCells, solidCells, surfaceCell, attempts } = mesh ?? {};
  const cells = Number.isFinite(fluidCells) && Number.isFinite(solidCells)
    ? `${fmt((fluidCells + solidCells) / 1e6, 2)} M` : '–';
  return [cells, Number.isFinite(surfaceCell) && `${Number(surfaceCell.toPrecision(3))} mm`,
    attempts > 1 && `${attempts} tries`].filter(Boolean).join(' · ');
}

function failedChecks(quality) {
  if (quality === 'ok') return 0;
  return Number(/^Failed (\d+) mesh checks?$/i.exec(quality)?.[1]);
}

function meshQuality(failed) {
  return { label: 'Mesh quality', value: Number.isFinite(failed) ? `${fmt(failed, 0)} failed` : '–', state: within(failed, 0, 0) };
}

// Keep division noise from moving an exact threshold into the next band.
const share = (value, total) => Number.isFinite(value) && Number.isFinite(total) && total !== 0
  ? Number((100 * (value / total)).toPrecision(15)) : null;

function dragFacts(job, { mesh, numbers }, wallLayers) {
  const area = mesh?.areaErrorPct, { blockagePct: blockage, smoothAftPct, Re } = job?.plan?.reference ?? {};
  const steadiness = share(numbers.cdSD, Math.abs(numbers.cd ?? NaN)), sensitivity = job?.sensitivity?.cdPct;
  const separation = smoothAftPct >= 50 && Re >= 2000 && Re < 1_000_000;
  return [
    wallLayers,
    { label: 'Surface area error', value: percent(area, true), state: within(magnitude(area), 1, 3) },
    meshQuality(failedChecks(mesh?.quality?.fluid)),
    { label: 'Blockage', value: percent(blockage), state: within(blockage, 2, 5) },
    { label: 'Drag steadiness', value: percent(steadiness), state: within(steadiness, 1, 3) },
    { label: 'Mesh sensitivity', value: percent(sensitivity, true), state: within(magnitude(sensitivity), 3, 10) },
    { label: 'Separation', value: separation ? 'Smooth surface' : undefined, state: separation ? 'warn' : undefined },
    { label: 'Pressure / friction', value: `${percent(share(numbers.pressureDrag, numbers.drag))} / ${percent(share(numbers.viscousDrag, numbers.drag))}` },
  ];
}

function heatFacts(job, { mesh, numbers }, wallLayers, runs) {
  const meshRuns = runs.map((entry) => meshSize(entry.mesh));
  const sensitivity = runs.length === 2 ? job?.sensitivity : null;
  const { RPct, dpPct } = sensitivity ?? {};
  const change = Math.max(magnitude(RPct), magnitude(dpPct));
  const { volumeErrorPct, areaErrorPct } = mesh ?? {};
  const geometry = Math.max(magnitude(volumeErrorPct), magnitude(areaErrorPct));
  const failed = failedChecks(mesh?.quality?.fluid) + failedChecks(mesh?.quality?.solid);
  const settled = Number.isFinite(numbers.settled);
  return [
    { label: 'Settled', value: fmt(numbers.settled, 0), state: settled ? 'good' : 'warn', statusLabel: settled ? 'Settled' : 'Unsettled' },
    { label: 'Heat balance', value: percent(numbers.heatBalancePct, true), state: within(magnitude(numbers.heatBalancePct), 2, 5) },
    { label: 'Mesh', value: meshRuns.join(' → ') + (sensitivity ? ` · R ${percent(RPct, true)} · Δp ${percent(dpPct, true)}` : ''), state: within(change, 5, 10) },
    wallLayers,
    { label: 'Geometry', value: `V ${percent(volumeErrorPct, true)} · A ${percent(areaErrorPct, true)}`,
      state: mesh?.unfit === true ? 'crit' : within(geometry, 1, 3) },
    meshQuality(failed),
  ];
}

export function checkFacts(job, run, runs = finishedRuns(job), physics = job?.setup?.physics) {
  const coverage = run?.mesh?.layers?.coveragePct;
  const wallLayers = { label: 'Wall layers', value: percent(coverage, false), state: atLeast(coverage, 90, 60) };
  const result = run ?? { numbers: {} };
  const facts = physics === 'drag' ? dragFacts(job, result, wallLayers) : heatFacts(job, result, wallLayers, runs);
  return run ? facts : facts.map(({ label }) => ({ label }));
}
