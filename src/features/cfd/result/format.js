// The CFD figures, field ranges and checks use the same rules in every panel.
import { fmt, plural } from '../../../lib/format.js';
import { niceTicks } from '../../../lib/view3d/colormap.js';

export const FIDELITIES = { draft: 'Draft', standard: 'Standard', fine: 'Fine' };
export const FIELD_DECIMALS = { T: 1, air: 1, speed: 2, p: 2 };

export const runOrder = (fidelity) => ({ draft: ['draft'], standard: ['draft', 'standard'], fine: ['standard', 'fine'] })[fidelity] ?? [];
export const finishedRuns = (job) => (job?.runs ?? []).filter((run) => run.status === 'done' && run.numbers);

export function bestView(job) {
  return Object.keys(FIDELITIES).findLast((fidelity) => job?.runs.some((run) => run.fidelity === fidelity && run.view));
}

export function etaText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return '< 1 min';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `~${minutes} min` : `~${Number((seconds / 3600).toFixed(1))} h`;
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

export function legendFields({ surface, section, sectionField, streamlines, streamColour }) {
  const fields = [];
  if (surface) fields.push('T');
  if ((section && sectionField === 'T') || (streamlines && streamColour === 'T')) fields.push('air');
  if (section && (sectionField === 'speed' || sectionField === 'p')) fields.push(sectionField);
  return fields;
}

export function legendTicks(lo, hi) {
  if (!(hi > lo)) return [];
  let ticks = [];
  for (let count = 5; count <= 9 && ticks.length < 4; count++) {
    ticks = niceTicks(lo, hi, count).filter((value) => value > lo && value < hi);
  }
  const start = Math.max(0, Math.floor((ticks.length - 5) / 2));
  return ticks.slice(start, start + 5);
}

export function numberText(value, decimals) {
  if (!Number.isFinite(value) || value === 0) return fmt(value, decimals);
  const exponent = Math.floor(Math.log10(Math.abs(value)));
  if (exponent < -5 || exponent > 5) return value.toExponential(2).replaceAll('-', '−');
  return fmt(value, Math.min(6, Math.max(0, 3 - exponent), Math.max(decimals, 1 - exponent)));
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

export function checkFacts(job, run, runs = finishedRuns(job)) {
  const { mesh, numbers } = run;
  const meshRuns = runs.map((entry) => meshSize(entry.mesh));
  const sensitivity = runs.length === 2 ? job.sensitivity : null;
  const { RPct, dpPct } = sensitivity ?? {};
  const change = Math.max(magnitude(RPct), magnitude(dpPct));
  const { volumeErrorPct, areaErrorPct } = mesh ?? {};
  const geometry = Math.max(magnitude(volumeErrorPct), magnitude(areaErrorPct));
  const coverage = mesh?.layers?.coveragePct;
  const failed = failedChecks(mesh?.quality?.fluid) + failedChecks(mesh?.quality?.solid);
  const settled = Number.isFinite(numbers.settled);
  return [
    { label: 'Settled', value: fmt(numbers.settled, 0), state: settled ? 'good' : 'warn', statusLabel: settled ? 'Settled' : 'Unsettled' },
    { label: 'Heat balance', value: percent(numbers.heatBalancePct, true), state: within(magnitude(numbers.heatBalancePct), 2, 5) },
    { label: 'Mesh', value: meshRuns.join(' → ') + (sensitivity ? ` · R ${percent(RPct, true)} · Δp ${percent(dpPct, true)}` : ''), state: within(change, 5, 10) },
    { label: 'Wall layers', value: percent(coverage, false), state: atLeast(coverage, 90, 60) },
    { label: 'Geometry', value: `V ${percent(volumeErrorPct, true)} · A ${percent(areaErrorPct, true)}`,
      state: mesh?.unfit === true ? 'crit' : within(geometry, 1, 3) },
    { label: 'Mesh quality', value: Number.isFinite(failed) ? `${fmt(failed, 0)} failed` : '–', state: within(failed, 0, 0) },
  ];
}

export function checkSummary(facts) {
  const failed = facts.filter(({ state }) => state === 'crit').length;
  const warnings = facts.filter(({ state }) => state === 'warn').length;
  if (failed) return { state: 'crit', label: `${plural(failed, 'check')} failed` };
  if (warnings) return { state: 'warn', label: plural(warnings, 'warning') };
  return null;
}
