// Check the figures and threshold boundaries used by the CAD run and result panels.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bestView, cdText, checkFacts, convergenceFrame, convergenceRuns, dragBounds, dragLayout, dragMeanLine, editedRange, etaText,
  frontalArea, legendFields, legendTicks, monitorPoints, numberText, rangeEndText, runLine, runOrder, runStatusDetails,
  settledLabels, settledRefs,
} from '../src/features/cfd/result/format.js';

test('the run status title includes the failure or the full progress summary', () => {
  const setup = { fidelity: 'standard' }, plan = { levels: { draft: { minutes: 4 } } };
  const cases = [
    [{ status: 'failed', error: 'Surface mesh failed' }, 'Surface mesh failed'],
    [{ status: 'failed' }, 'Run failed'],
    [{ status: 'queued', setup }, 'Queued Draft 1/2 ~4 min'],
    [{ status: 'running', setup, progress: { stage: 'solving', fidelity: 'standard', iteration: 440, of: 3000, etaSeconds: 120 } },
      'Solving 440 / 3000 Standard 2/2 ~2 min'],
  ];
  for (const [job, text] of cases) assert.equal(runStatusDetails(job, plan).text, text);
});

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
  assert.deepEqual(legendFields({ section: true, sectionField: 'T', streamlines: true, streamColour: 'T' }), ['T', 'air']);
  assert.deepEqual(legendFields({ streamlines: true, streamColour: 'T' }), ['air']);
  assert.deepEqual(legendFields({ surface: true, section: true, sectionField: 'speed', streamlines: true, streamColour: 'T' }),
    ['T', 'air', 'speed']);
  assert.deepEqual(legendFields({ section: true, sectionField: 'p' }), ['p']);
  assert.deepEqual(legendFields({ streamlines: true, streamColour: 'speed' }), []);
});

test('the legend has three to five interior ticks across the whole scale and preserves close endpoints', () => {
  for (const [lo, hi] of [[67.1, 73.4], [-2.7, 2.7], [0, 10], [0, 1], [67.1, 67.11], [-1, 1], [0, 60], [-35.85, 36.29], [0, 11.85]]) {
    const ticks = legendTicks(lo, hi), at = (tick) => (tick - lo) / (hi - lo);
    assert.ok(ticks.length >= 3 && ticks.length <= 5, `${lo}..${hi}: ${ticks}`);
    assert.ok(ticks.every((tick) => tick > lo && tick < hi));
    assert.ok(ticks.every((tick, i) => !i || tick > ticks[i - 1]));
    assert.ok(at(ticks[0]) <= 0.34 && at(ticks.at(-1)) >= 0.66, `${lo}..${hi}: ${ticks}`);
  }
  assert.deepEqual(legendTicks(-1, 1), [-0.5, 0, 0.5]);
  assert.deepEqual(legendTicks(0, 60), [10, 20, 30, 40, 50]);
  assert.deepEqual(legendTicks(4, 4), []);
  assert.equal(rangeEndText(73.432, 6, 1), '73.4');
  assert.equal(rangeEndText(67.11, 0.01, 1), '67.11');
});

test('a run is named by its part, physics, air speed and, for heat, its power', () => {
  assert.equal(runLine({ name: 'ahmed25.stl' }, { physics: 'drag', U: 40, W: 10 }), 'ahmed25.stl, drag, 40 m/s');
  assert.equal(runLine({ name: 'sink.step' }, { physics: 'heat', U: 3, W: 10 }), 'sink.step, heat, 3 m/s, 10 W');
  assert.equal(runLine({ name: 'sink.step' }, { U: 3, W: 10 }), 'sink.step, heat, 3 m/s, 10 W');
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

function dragJob() {
  const numbers = { cd: 0.37, cdSD: 0.0037, drag: 80, pressureDrag: 68, viscousDrag: 12,
    area: 112_345, dp: 6.2, massFlow: 12, iterations: 440, settled: 438, minutes: 7 };
  const mesh = { fluidCells: 715_000, solidCells: null, seconds: 45, layers: { requested: 6, achieved: 6, coveragePct: 92 },
    volumeErrorPct: 5.2, areaErrorPct: -1, quality: { fluid: 'ok', solid: null }, snapTolerance: 2 };
  const iteration = [1, 5, 10, 30, 200, 300, 400, 440];
  const dp = [null, null, 9.4, 6.4, 6.2, 6.2, 6.1, 6.2];
  const draft = { fidelity: 'draft', status: 'done', mesh: { ...mesh, fluidCells: 400_000 },
    numbers: { ...numbers, cd: 0.36 }, history: { iteration, cd: [500, -8, 2, 0.42, 0.360, 0.362, 0.361, 0.360], dp }, view: true };
  const standard = { fidelity: 'standard', status: 'done', mesh, numbers,
    history: { iteration, cd: [900, -4, 3, 0.45, 0.370, 0.373, 0.371, 0.372], dp }, view: true };
  return { id: 'drag', status: 'done', setup: { physics: 'drag', fidelity: 'standard' },
    plan: { physics: 'drag', reference: { area: numbers.area, length: 1090, Re: 3e6, blockagePct: 2 } },
    progress: null, runs: [draft, standard], sensitivity: { from: 'draft', to: 'standard', cdPct: -3, dpPct: 12, RPct: null } };
}

test('convergence follows a reopened run of either physics and the selected mesh', () => {
  const heat = { id: 'heat', status: 'done', setup: { part: 'body' }, runs: [
    { fidelity: 'draft', status: 'done', numbers: { Tmax: 5 }, history: { iteration: [10, 20], Tmax: [3, 5] } },
  ] };
  const drag = { ...dragJob(), part: { id: 'body' } };
  for (const [job, physics, setupPhysics] of [[heat, 'heat', 'drag'], [drag, 'drag', 'heat']]) {
    const setup = { part: 'body', physics: setupPhysics };
    const shown = { job: job.id, fidelity: 'draft' };
    assert.deepEqual(convergenceFrame({ job, shown, setup, savedRun: true }), {
      physics, runs: job.runs.map((run) => ({ ...run, dimmed: run.fidelity !== 'draft' })), state: undefined,
    });
    assert.deepEqual(convergenceFrame({ job, shown, setup }), { physics: setupPhysics, runs: [], state: 'empty' });
  }
});

test('convergence distinguishes empty, loading and live frames', () => {
  const setup = { part: 'body', physics: 'drag' };
  const job = { id: 'drag', status: 'queued', setup, runs: [] };
  const empty = { physics: 'drag', runs: [], state: 'empty' };
  assert.deepEqual(convergenceFrame({ setup }), empty);
  assert.deepEqual(convergenceFrame({ setup, job: { ...job, part: { id: 'other' } } }), empty);
  assert.deepEqual(convergenceFrame({ setup, job: { ...job, status: 'failed' } }), empty);
  for (const status of ['queued', 'running']) {
    assert.deepEqual(convergenceFrame({ setup, job: { ...job, status } }), { ...empty, state: 'loading' });
  }
  const progress = { fidelity: 'draft', history: { iteration: [10, 20], cd: [0.4, 0.37] } };
  assert.deepEqual(convergenceFrame({ setup, job: { ...job, status: 'running', progress } }), {
    physics: 'drag', runs: [{ ...progress, dimmed: false }], state: undefined,
  });
});

test('drag figures use three significant digits and switch frontal area units at 0.1 m²', () => {
  const { numbers } = dragJob().runs[1];
  assert.equal(cdText(numbers.cd), '0.370');
  assert.equal(cdText(1.2345), '1.23');
  assert.equal(cdText(0.000012345), '1.23e−5');
  assert.equal(cdText(null), '–');
  assert.deepEqual(frontalArea(numbers.area), ['0.112', 'm²']);
  assert.deepEqual(frontalArea(100_000), ['0.100', 'm²']);
  assert.deepEqual(frontalArea(99_990), ['1000', 'cm²']);
  assert.deepEqual(frontalArea(1134), ['11.3', 'cm²']);
  assert.deepEqual(frontalArea(null), ['–', '']);
});

test('drag checks use fluid mesh quality, the area error and Cd change, with unmarked force shares', () => {
  const job = dragJob();
  const rows = checkFacts(job, job.runs[1]);
  assert.deepEqual(rows.map(({ label, value, state }) => [label, value, state]), [
    ['Wall layers', '92.0%', 'good'], ['Surface area error', '−1.0%', 'good'], ['Mesh quality', '0 failed', 'good'],
    ['Blockage', '2.0%', 'good'], ['Drag steadiness', '1.0%', 'good'], ['Mesh sensitivity', '−3.0%', 'good'],
    ['Separation', undefined, undefined], ['Pressure / friction', '85.0% / 15.0%', undefined],
  ]);
  for (const [state, coverage, area, blockage, cdSD, change] of [
    ['warn', 60, 3, 5, 0.0111, 10], ['crit', 59.9, -3.01, 5.01, 0.0112, -10.01],
  ]) {
    const run = job.runs[1];
    Object.assign(run.mesh, { areaErrorPct: area, layers: { coveragePct: coverage }, quality: { fluid: 'Failed 2 mesh checks', solid: null } });
    run.numbers.cdSD = cdSD;
    job.plan.reference.blockagePct = blockage;
    job.sensitivity.cdPct = change;
    const selected = checkFacts(job, run);
    assert.equal(selected.find(({ label }) => label === 'Mesh quality').value, '2 failed');
    assert.equal(selected.find(({ label }) => label === 'Mesh quality').state, 'crit');
    for (const name of ['Wall layers', 'Surface area error', 'Blockage', 'Drag steadiness', 'Mesh sensitivity']) {
      assert.equal(selected.find(({ label }) => label === name).state, state, name);
    }
  }
});

test('drag checks warn about smooth separation after mesh sensitivity within the Reynolds range', () => {
  const cases = [
    [{ smoothAftPct: 100, Re: 1e5 }, true],
    [{ smoothAftPct: 50, Re: 2000 }, true],
    [{ smoothAftPct: 100, Re: 1500 }, false],
    [{ smoothAftPct: 100, Re: 1e6 }, false],
    [{ smoothAftPct: 100, Re: 2e6 }, false],
    [{ smoothAftPct: 10, Re: 1e5 }, false],
    [{ Re: 1e5 }, false],
  ];
  for (const [reference, warns] of cases) {
    const job = dragJob();
    Object.assign(job.plan.reference, reference);
    const rows = checkFacts(job, job.runs[1]), index = rows.findIndex(({ label }) => label === 'Separation');
    const description = JSON.stringify(reference);
    assert.equal(rows[index - 1]?.label, 'Mesh sensitivity', description);
    assert.deepEqual(rows[index], { label: 'Separation', value: warns ? 'Smooth surface' : undefined,
      state: warns ? 'warn' : undefined }, description);
  }
});

test('before a result, each physics keeps its check labels and leaves all values unmarked', () => {
  const drag = dragJob();
  for (const [physics, ready] of [['heat', Object.keys(facts())], ['drag', checkFacts(drag, drag.runs[1]).map(({ label }) => label)]]) {
    assert.deepEqual(checkFacts(null, null, [], physics), ready.map((label) => ({ label })));
  }
});

test('drag checks leave unavailable ratios and mesh sensitivity unmarked', () => {
  const job = dragJob(), run = job.runs[0];
  job.runs = [run];
  job.sensitivity = null;
  Object.assign(run.numbers, { drag: 0, cd: 0 });
  const selected = checkFacts(job, run);
  assert.deepEqual(selected.slice(-4).map(({ value, state }) => [value, state]), [
    ['–', undefined], ['–', undefined], [undefined, undefined], ['– / –', undefined],
  ]);
});

test('drag legends show Cp, pressure and a shared speed scale for both section and streamlines', () => {
  assert.deepEqual(legendFields({ surface: true }, true), ['cp']);
  assert.deepEqual(legendFields({ streamlines: true }, true), ['speed']);
  assert.deepEqual(legendFields({ section: true, sectionField: 'speed', streamlines: true }, true), ['speed']);
  assert.deepEqual(legendFields({ surface: true, section: true, sectionField: 'p', streamlines: true }, true), ['cp', 'speed', 'p']);
  assert.deepEqual(editedRange([-1, 1], 0, '−1.2'), [-1.2, 1]);
});

test('drag convergence pads the full latter-half range of each shown run', () => {
  const job = dragJob(), [draft, standard] = job.runs;
  job.status = 'running';
  job.runs = [draft];
  job.progress = { fidelity: 'standard', stage: 'solving', iteration: 440, of: 3000, etaSeconds: 120, history: standard.history };
  const traces = convergenceRuns(job, null).map(({ history }) => monitorPoints(history, 'cd'));
  assert.equal(traces.length, 2);
  assert.deepEqual(traces[1][0], [1, 900]);
  assert.deepEqual(monitorPoints(job.progress.history, 'Tmax'), []);
  const [lo, hi] = dragBounds(traces);
  const pad = 0.08 * (0.373 - 0.360);
  assert.ok(Math.abs(lo - (0.360 - pad)) < 1e-12);
  assert.ok(Math.abs(hi - (0.373 + pad)) < 1e-12);

  const flat = Array.from({ length: 100 }, (_, i) => [i + 1, 0.351]);
  const oscillating = flat.map(([i]) => [i, i === 1 ? 900 : i === 70 ? 0.350 : i === 73 ? 0.372 : 0.360]);
  assert.deepEqual(dragBounds([flat, oscillating]), [0.350 - 0.08 * 0.022, 0.372 + 0.08 * 0.022]);
  assert.ok(dragBounds([flat]).every((value) => Math.abs(value - 0.351) < 0.003));
});

test('drag convergence keeps the same plot height before samples and through two settled markers', () => {
  const width = 400, font = 11;
  const first = { pts: [[1, 0.4], [440, 0.37]] };
  const second = { pts: [[1, 0.42], [450, 0.38]] };
  const empty = dragLayout([], [], width, font);
  const live = dragLayout([first], [], width, font);
  const done = dragLayout([first, second], [
    { x: 440, label: 'Draft settled 440' }, { x: 450, label: 'Standard settled 450' },
  ], width, font);
  assert.deepEqual(empty.xt.ticks, []);
  assert.deepEqual(empty.yTicks, []);
  assert.ok(live.xt.ticks.length && live.yTicks.length);
  assert.deepEqual(done.labels.map(({ row }) => row), [0, 1]);
  for (const layout of [live, done]) {
    assert.deepEqual([layout.top, layout.bottom, layout.height], [empty.top, empty.bottom, empty.height]);
  }
});

test('the reported drag mean uses iteration numbers rather than the count of displayed samples', () => {
  const { history, numbers } = dragJob().runs[1];
  assert.deepEqual(dragMeanLine(numbers, monitorPoints(history, 'cd')), { start: 241, end: 440, cd: 0.37 });
  assert.deepEqual(dragMeanLine({ cd: 0.36, iterations: 70 }, [[2, 0.4], [70, 0.35]]), { start: 2, end: 70, cd: 0.36 });
  assert.deepEqual(dragMeanLine({ cd: 0.37, iterations: 410 }, []), { start: 211, end: 410, cd: 0.37 });
  assert.deepEqual(dragMeanLine({ cd: 0.37, iterations: 150, averaged: 75 }, [[1, 0.5], [150, 0.37]]), { start: 76, end: 150, cd: 0.37 });
  assert.equal(dragMeanLine(undefined, [[1, 0.36]]), null);
});

test('settled markers share coincident labels and stack overlapping labels at each plot width', () => {
  const { runs } = dragJob();
  assert.deepEqual(settledRefs(runs), [{ x: 438, label: 'Settled 438' }]);
  runs[0].numbers.settled = 409;
  runs[1].numbers.settled = 408;
  const refs = settledRefs(runs);
  assert.deepEqual(refs, [{ x: 409, label: 'Draft settled 409' }, { x: 408, label: 'Standard settled 408' }]);
  const rows = (refs, scale) => settledLabels(refs, { L: 40, X: (x) => 40 + x * scale }, 11).map(({ row }) => row);
  assert.deepEqual(rows(refs, 0.5), [0, 1]);
  assert.deepEqual(rows(refs, 3), [0, 1]);
  const separated = [refs[0], { ...refs[1], x: 320 }];
  assert.deepEqual(rows(separated, 0.5), [0, 1]);
  assert.deepEqual(rows(separated, 3), [0, 0]);
});
