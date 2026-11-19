// Check the figures and threshold boundaries used by the CAD run and result panels.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bestView, checkFacts, checkSummary, convergenceRuns, editedRange, etaText, legendFields, legendTicks,
  monitorPoints, numberText, rangeEndText, runOrder,
} from '../src/features/cfd/result/format.js';

function facts({ heat = -2, R = 2.8, dp = 4.1, coverage = 90, volume = -1, area = 0.7,
  settled = 920, quality = { fluid: 'ok', solid: 'ok' }, compare = true, mesh = {} } = {}) {
  const draft = { fidelity: 'draft', status: 'done', mesh: { fluidCells: 400_000, solidCells: 20_000 }, numbers: {} };
  const standard = { fidelity: 'standard', status: 'done', numbers: { settled, heatBalancePct: heat },
    mesh: { fluidCells: 1_240_000, solidCells: 70_000, layers: { coveragePct: coverage },
      volumeErrorPct: volume, areaErrorPct: area, quality, ...mesh } };
  const job = { runs: compare ? [draft, standard] : [standard], sensitivity: compare ? { RPct: R, dpPct: dp } : null };
  return Object.fromEntries(checkFacts(job, standard).map((fact) => [fact.label, fact]));
}

test('the mesh check shows both total cell counts and signed changes', () => {
  assert.equal(facts().Mesh.value, '0.42 M → 1.31 M · R +2.8% · Δp +4.1%');
  assert.equal(facts().Geometry.value, 'V −1.0% · A +0.7%');
  assert.equal(facts({ compare: false }).Mesh.value, '1.31 M');
  assert.equal(facts({ compare: false }).Mesh.state, undefined);
});

test('the mesh fact includes reported cell size and retries, and unfit geometry fails', () => {
  const result = facts({ compare: false, mesh: { surfaceCell: 0.5, attempts: 2, unfit: true } });
  assert.equal(result.Mesh.value, '1.31 M · 0.5 mm · 2 tries');
  assert.equal(result.Geometry.state, 'crit');
  assert.equal(facts({ mesh: { surfaceCell: 0.25, attempts: 1 } }).Mesh.value,
    '0.42 M → 1.31 M · 0.25 mm · R +2.8% · Δp +4.1%');
});

test('heat, refinement and geometry use the worst absolute error and inclusive limits', () => {
  const rows = [
    [{ heat: -2, R: -5, area: 1 }, 'good'],
    [{ heat: -2.01, R: -5.01, area: -1.01 }, 'warn'],
    [{ heat: 5, dp: -10, volume: -3 }, 'warn'],
    [{ heat: -5.01, dp: -10.01, volume: 3.01 }, 'crit'],
  ];
  for (const [input, state] of rows) {
    const result = facts(input);
    for (const name of ['Heat balance', 'Mesh', 'Geometry']) assert.equal(result[name].state, state, name);
  }
});

test('coverage limits, absent results and failed regional mesh checks read distinctly', () => {
  for (const [coverage, state] of [[90, 'good'], [89.9, 'warn'], [60, 'warn'], [59.9, 'crit'], [null, undefined]]) {
    assert.equal(facts({ coverage })['Wall layers'].state, state);
  }
  const unsettled = facts({ settled: null, heat: null, area: null, quality: { fluid: 'Failed 2 mesh checks', solid: 'ok' } });
  assert.equal(unsettled.Settled.value, '–');
  assert.equal(unsettled.Settled.state, 'warn');
  assert.equal(unsettled['Heat balance'].state, undefined);
  assert.equal(unsettled.Geometry.state, undefined);
  assert.equal(unsettled['Mesh quality'].value, '2 failed');
  assert.equal(unsettled['Mesh quality'].state, 'crit');
  assert.equal(facts()['Mesh quality'].state, 'good');
});

test('the readout summary uses the same facts and shows the most severe status', () => {
  const summary = (input) => checkSummary(Object.values(facts(input)));
  assert.equal(summary(), null);
  assert.deepEqual(summary({ heat: 3 }), { state: 'warn', label: '1 warning' });
  assert.deepEqual(summary({ heat: 6, settled: null, mesh: { unfit: true } }), { state: 'crit', label: '2 checks failed' });
  assert.deepEqual(summary({ mesh: { unfit: true } }), { state: 'crit', label: '1 check failed' });
});

test('readout figures keep small values and show missing numbers distinctly', () => {
  assert.equal(numberText(61.432, 1), '61.4');
  assert.equal(numberText(2.314, 2), '2.31');
  assert.equal(numberText(0.00123, 2), '0.0012');
  assert.equal(numberText(-0.00000123, 2), '−1.23e−6');
  assert.equal(numberText(null, 1), '–');
  assert.equal(numberText(0, 1), '0.0');
});

test('a typed scale endpoint preserves its opposite and rejects invalid ranges', () => {
  assert.deepEqual(editedRange([0, 10], 0, ' −1.5 '), [-1.5, 10]);
  assert.deepEqual(editedRange([-5, 5], 1, '1.2e1'), [-5, 12]);
  for (const invalid of ['', '5 Pa', '0x10', 'Infinity', '1e999', '-1e120', '9.99999999', '10', '12']) {
    assert.equal(editedRange([0, 10], 0, invalid), null, invalid);
  }
  assert.deepEqual(editedRange([4, 4], 1, '5'), [4, 5]);
});

test('the legend follows the visible layers and gives air temperature its own scale', () => {
  assert.deepEqual(legendFields({ surface: true }), ['T']);
  assert.deepEqual(legendFields({ section: true, sectionField: 'T', streamlines: true, streamColour: 'T' }), ['air']);
  assert.deepEqual(legendFields({ surface: true, section: true, sectionField: 'speed', streamlines: true, streamColour: 'T' }),
    ['T', 'air', 'speed']);
  assert.deepEqual(legendFields({ section: true, sectionField: 'p' }), ['p']);
  assert.deepEqual(legendFields({ streamlines: true, streamColour: 'speed' }), []);
});

test('the legend has four or five interior ticks and preserves close endpoints', () => {
  for (const [lo, hi] of [[67.1, 73.4], [-2.7, 2.7], [0, 10], [0, 1], [67.1, 67.11]]) {
    const ticks = legendTicks(lo, hi);
    assert.ok(ticks.length === 4 || ticks.length === 5);
    assert.ok(ticks.every((tick) => tick > lo && tick < hi));
    assert.ok(ticks.every((tick, i) => !i || tick > ticks[i - 1]));
  }
  assert.deepEqual(legendTicks(4, 4), []);
  assert.equal(rangeEndText(73.432, 6, 1), '73.4');
  assert.equal(rangeEndText(67.11, 0.01, 1), '67.11');
});

test('the progress order and sample coordinates follow the job contract', () => {
  assert.deepEqual(runOrder('draft'), ['draft']);
  assert.deepEqual(runOrder('standard'), ['draft', 'standard']);
  assert.deepEqual(runOrder('fine'), ['standard', 'fine']);
  assert.deepEqual(monitorPoints({ iteration: [10, 20, 45, null], Tmax: [4, null, 6.1, 7] }, 'Tmax'), [[10, 4], [45, 6.1]]);
  assert.deepEqual(monitorPoints(null, 'Tmax'), []);
});

test('the run card reopens the best available view and formats minutes or hours', () => {
  const draft = { fidelity: 'draft', view: true }, standard = { fidelity: 'standard', view: true }, fine = { fidelity: 'fine', view: false };
  assert.equal(bestView({ runs: [fine, standard, draft] }), 'standard');
  assert.equal(bestView({ runs: [fine] }), undefined);
  assert.equal(bestView(null), undefined);
  for (const [seconds, text] of [[null, null], [0, '< 1 min'], [59, '< 1 min'], [720, '~12 min'], [5400, '~1.5 h']]) {
    assert.equal(etaText(seconds), text);
  }
});

test('convergence uses persisted and live samples and dims the unselected finished trace', () => {
  const draft = { fidelity: 'draft', status: 'done', numbers: {}, history: { iteration: [10, 20], Tmax: [3, 5] } };
  const standard = { fidelity: 'standard', status: 'done', numbers: {}, history: { iteration: [10, 20], Tmax: [4, 6] } };
  const live = { fidelity: 'standard', history: { iteration: [10, 20], Tmax: [6, 8] } };
  const shown = { job: 'job', fidelity: 'draft' };
  assert.deepEqual(convergenceRuns({ id: 'job', status: 'done', runs: [draft, standard] }, shown),
    [{ ...draft, dimmed: false }, { ...standard, dimmed: true }]);
  assert.deepEqual(convergenceRuns({ id: 'job', status: 'running', runs: [draft], progress: live }, shown),
    [{ ...draft, dimmed: false }, { ...live, dimmed: false }]);
  assert.deepEqual(convergenceRuns({ id: 'job', status: 'running', runs: [draft], progress: live }, null),
    [{ ...draft, dimmed: true }, { ...live, dimmed: false }]);
  assert.deepEqual(convergenceRuns({ id: 'job', status: 'done', runs: [draft, standard], progress: live }, null),
    [{ ...draft, dimmed: true }, { ...standard, dimmed: false }]);
});
