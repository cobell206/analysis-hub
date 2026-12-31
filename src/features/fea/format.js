// The Stress page's figures and short labels: a run's progress, a load case's numbers and why one of them is missing.
import { fmt } from '../../lib/format.js';
import { faceLabel } from '../../lib/fea/faces.js';
import { numberText } from '../cfd/result/format.js';

export { numberText };
const integer = new Intl.NumberFormat();
export const countText = (n) => !Number.isFinite(n) ? null : n < 1e3 ? integer.format(Math.round(n / 10) * 10)
  : n < 1e6 ? `${integer.format(Number((n / 1e3).toPrecision(2)))}k` : `${Number((n / 1e6).toPrecision(2))}M`;
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const durationText = (s) => !Number.isFinite(s) ? null : s < 60 ? '< 1 min' : s < 3600 ? `~${Math.round(s / 60)} min` : `~${Number((s / 3600).toPrecision(2))} h`;
export const plainText = (v) => String(Number(v.toPrecision(4))).replaceAll('-', '−');
export const stressText = (v) => Number.isFinite(v) ? `${numberText(v, Math.abs(v) >= 100 ? 0 : 1)} MPa` : null;
// A factor of safety to what it can be known to: two figures from 10 up, one decimal below. Under 1 it rounds down,
// so a part past yield is never shown as 1.0.
export const factorText = (v) => {
  if (!Number.isFinite(v)) return null;
  const tenths = v < 1 ? Math.floor(v * 10) / 10 : Number(v.toFixed(1));
  // (from 10 up it rounds the factor itself, not its tenths: 12.46 is 12, never 13)
  return tenths >= 10 ? String(Number(Math.max(v, 10).toPrecision(2))) : tenths.toFixed(1);
};
export const lengthText = (v) => !Number.isFinite(v) ? null : v !== 0 && Math.abs(v) < 0.01 ? `${numberText(v * 1000, 2)} µm` : `${numberText(v, 2)} mm`;
export const areaText = (v) => `${numberText(v, 0)} mm²`;
export const vectorText = (v) => v ? `${v.map((x) => numberText(x, 0)).join(', ')} N` : null;

// The design card's line while a job waits or runs, and what stopped one.
export function jobText(job) {
  if (job?.status === 'queued') return { text: job.stage || 'Queued' };
  if (job?.status === 'running') {
    // (one line in the card: "Solving load case 1 of 2, mesh 2 of 2" is "Case 1/2, mesh 2/2")
    const full = job.stage || 'Starting', time = clock(job.seconds ?? 0);
    return { text: `${full}, ${time}`, time, stage: full.replace(/^Solving load case/, 'Case').replace(/(\d+) of (\d+)/g, '$1/$2') };
  }
  return job?.status === 'failed' ? { text: job.error || 'Run failed', failed: true } : null;
}

// Whether a peak can be believed: the same on a finer mesh and not at an edge where stress has no limit.
export function peakState(peak, checked) {
  if (!peak) return null;
  if (peak.sharpCorner) return { state: 'warn', label: 'Sharp inside corner' };
  if (peak.nearSupport) return { state: 'warn', label: 'At a support' };
  if (!checked) return { state: 'warn', label: 'Not checked' };
  if (peak.settled) return { state: 'good', label: 'Settled' };
  return { state: 'warn', label: peak.climbing ? 'Still climbing' : 'Not settled' };
}
// The stress the factor is on: the highest settled one away from corners and supports (the server picks it).
export const governing = (step) => step?.peaks[step.governing] ?? null;

// Under the factor: the stress it is on when that is not the peak itself, or that there is none and, in a word, why.
export function factorNote(step, checked, limit) {
  if (!step) return null;
  if (step.factor != null) return governing(step) && step.governing > 0 ? `On ${stressText(governing(step).stress)}, not the peak` : 'On the peak';
  if (limit == null) return 'No yield strength';
  if (!checked) return 'Finer mesh not run';
  return step.peaks.some((p) => !p.sharpCorner && !p.nearSupport) ? 'Peak not settled' : 'Only corner or support peaks';
}

// The exaggeration that moves the part by about a twentieth of its size, as a round number; 1 when it already does.
export function deflectionFactor(movement, span) {
  const wanted = 0.05 * span / movement;
  if (!Number.isFinite(wanted) || wanted <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(wanted));
  return [5, 2, 1].find((k) => k * power <= wanted) * power;
}

// How far to trust the peak: where it is, how much it moved on the finer mesh, and what was solved.
export function checkRows(result, step, part) {
  const peak = step?.peak, face = part?.faces.find((f) => f.id === peak?.faceId);
  const change = peak?.coarseStress > 0 ? 100 * (peak.stress / peak.coarseStress - 1) : null;
  const mesh = result?.mesh;
  return [
    { label: 'Peak face', value: peak && (face ? faceLabel(face) : '–') },
    { label: 'Finer mesh', value: step && (change === null ? '–' : `${fmt(change, 1, true)}%`), state: change === null ? undefined : peak.settled ? 'good' : 'warn' },
    { label: 'Mesh', value: mesh && [countText(mesh.elements), `${numberText(mesh.size, 1)} mm`].join(' · ') },
    { label: 'Mass', value: Number.isFinite(result?.mass) ? `${numberText(result.mass, 0)} g` : result && '–' },
    { label: 'Solve', value: result && [`${numberText(result.seconds, 0)} s`, Number.isFinite(result.memoryGB) && `${numberText(result.memoryGB, 1)} GB`].filter(Boolean).join(' · ') },
  ];
}
