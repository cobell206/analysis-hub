// Heat sink frame markup with worker replies supplied as fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Render the real charts at a measured width without a DOM or the solver worker.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  export async function load(url, context, nextLoad) {
    const source = url.endsWith('/hooks/useTheme.js')
      ? 'export const usePalette = () => ({ fs: { caption: 11 } });'
      : url.endsWith('/hooks/useElementWidth.js')
        ? 'export const useElementSize = () => ({ width: 400, height: 0 }); export const useElementWidth = () => 400;'
        : null;
    if (source) return { format: 'module', source, shortCircuit: true };
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const { ThermalPage } = await import('../src/features/thermal/ThermalPage.jsx');
const { DEFAULT_DESIGN, FIN_DEFAULTS, FIN_TYPES } = await import('../src/lib/thermal/design.js');
const { tweakable } = await import('../src/lib/thermal/sensitivity.js');
const { startSolver } = await import('../src/state/solver.js');
const { useThermal } = await import('../src/state/thermal.js');
const { useCfd } = await import('../src/state/cfd.js');

const step = DEFAULT_DESIGN;
const steady = { ...step, load: { ...step.load, kind: 'steady' } };
const pulse = { ...step, load: { ...step.load, kind: 'pulse' } };
const result = {
  mesh: {
    type: 'plate', L: 100, W: 100, tb: 6, H: 35, xb: [0, 50, 100], yb: [0, 100], zb: [0, 6], zf: [0, 35],
    fins: [{ x0: 0, x1: 100, y0: 49, y1: 51, ix0: 0, ix1: 2, off: 0 }],
    lanes: [{ y0: 0, y1: 100, share: 1, off: 0 }], sources: [{ name: 'Chip', x0: 35, x1: 65, y0: 35, y1: 65 }],
  },
  steady: { base: [40, 42], fin: [36, 37], fluid: [25, 26], peak: [52] },
  frames: [],
  series: { t: [0, 90], peak: [25, 52], finTip: [25, 37], baseMean: [25, 41], fluidOut: [25, 26], power: [60, 0] },
  summary: {
    Tpeak: 52, Rth: 0.45, dp: 8, P: 60, balance: 0, dTfluid: 1, flags: [], expected: { rth: '±10%', dp: '±20%' },
    pumping: 0.2, Qtotal: 0.02, Qfins: 0.02, Uch: 3, bypass: 0, etaFin: 0.9, etaO: 0.8,
  },
  hydraulics: { sink: [[0, 0], [0.02, 8]], op: { Q: 0.02, dp: 8 } },
  stats: { steps: 40, msTransient: 12 },
  mass: 0.3,
};
const steadyResult = { ...result, series: { t: [] }, stats: { steps: 0, msTransient: 0 } };
const fresh = (design, r = result, extra) => ({ status: 'done', steady: true, id: 1, result: r, resultDesign: design, ...extra });

function page(design, solve, sensPick = null) {
  // Zustand's server snapshot reads the initial state. Supply it just for this render.
  const initial = useThermal.getInitialState(), previous = { design: initial.design, solve: initial.solve, sensPick: initial.sensPick };
  Object.assign(initial, { design, solve, sensPick });
  try { return renderToStaticMarkup(createElement(ThermalPage)); }
  finally { Object.assign(initial, previous); }
}

const section = (html, id) => html.match(new RegExp(`<section [^>]*id="${id}"[^>]*>.*?</section>`))?.[0];
const results = (html) => section(html, 'th-field');
const tiles = (html) => [...results(html).matchAll(/<div class="tile ([^"]+)"/g)].map(([, classes]) => classes.replace(/\bis-(loading|empty|stale) /, ''));
const chartHeights = (html) => [...results(html).matchAll(/viewBox="0 0 400 (\d+)"/g)].map(([, height]) => +height);
const chartMarkup = (html) => [...html.matchAll(/<svg role="img"[^>]*>.*?<\/svg>/g)].map(([svg]) => svg).join('');

test('transient Results keep every tile and chart frame through first solve and run', () => {
  for (const design of [step, pulse]) {
    const loading = page(design, { status: 'solving', result: null });
    const pending = page(design, fresh(design, { ...steadyResult, pending: true }, { status: 'solving' }));
    const ready = page(design, fresh(design, result, { run: { result, design }, compare, compareId: 1 }));
    assert.deepEqual(tiles(loading), ['span-8 rows-2 field-tile', 'span-4 md-span-6 key-numbers', 'span-4 md-span-6 fin-picker', 'span-4 md-span-6 op-tile', 'span-8 md-span-6 axial-tile', 'span-12 time-tile']);
    for (const html of [pending, ready]) {
      assert.deepEqual(tiles(html), tiles(loading));
      assert.deepEqual(chartHeights(html), chartHeights(loading));
    }
    assert.equal(chartHeights(loading).length, design === pulse ? 4 : 3);
    assert.equal((results(loading).match(/is-loading/g) ?? []).length, 6);
    assert.equal((results(loading).match(/class="ph"/g) ?? []).length, 16);
    assert.match(results(loading), /<h1>Heat sink<\/h1>/);
    assert.match(results(loading), /class="heat-legend" role="img" aria-label="Temperature, °C"/);
    assert.match(results(ready), /class="heat-legend" role="img" aria-label="Temperature, °C: 36.0 to 42.0"/);
    assert.match(results(loading), /<canvas[^>]*aria-label="Heat sink temperature, 3D view"/);
    assert.doesNotMatch(chartMarkup(results(loading)), /<(path|circle)\b/);
    assert.match(chartMarkup(results(ready)), /<path\b/);
    assert.match(results(pending), /is-loading time-tile/);
    assert.match(results(ready), /52\.0 °C/);
    assert.doesNotMatch(results(ready), /is-loading/);
    assert.match(results(loading), /<button type="button" disabled="" aria-pressed="true">Solid<\/button>/);
    for (const html of [loading, pending]) {
      assert.match(html, /class="page thermal-page page--dock"/);
      assert.match(html, /class="dock glass is-loading"[^>]*aria-label="Warm-up playback"/);
      assert.match(html, /aria-label="Play"[^>]*disabled=""/);
      assert.match(html, /disabled=""[^>]*aria-label="Playback position"/);
      assert.match(html, /<button type="button" aria-pressed="true">60×<\/button>/);
      assert.match(html, /<button type="button"[^>]*aria-pressed="false">CFD<\/button>/);
      assert.doesNotMatch(html, /<button [^>]*disabled=""[^>]*>CFD<\/button>/);
    }
    assert.match(ready, /class="page thermal-page page--dock".*aria-label="Warm-up playback"/);
    assert.doesNotMatch(ready, /aria-label="Play"[^>]*disabled=""/);
  }
});

test('steady Results pair pressure and axial charts with no time tile or dock', () => {
  const loading = page(steady, { status: 'idle', result: null });
  const ready = page(steady, fresh(steady, steadyResult));
  assert.deepEqual(tiles(loading), tiles(ready));
  for (const html of [loading, ready]) {
    assert.match(results(html), /span-4 md-span-6 [^"]*op-tile.*span-8 md-span-6 [^"]*axial-tile/);
    assert.doesNotMatch(html, /time-tile|page--dock|Warm-up playback/);
  }
});

test('Results keep the old values through an edit, pending run and error', () => {
  const run = { result, design: step };
  const old = fresh(step, result, { run });
  const edited = page(pulse, old);
  const pending = page(pulse, fresh(pulse, { ...steadyResult, pending: true }, { status: 'solving', run }));
  const error = page(pulse, { ...old, status: 'error', errorDesign: pulse, error: 'The fins touch: fewer fins or thinner ones.' });
  const failedFirst = page(pulse, { status: 'error', result: null, errorDesign: pulse, error: 'No heat: give a source some power.' });
  assert.equal((results(edited).match(/is-stale/g) ?? []).length, 5);
  // a design that cannot be solved holds the last values: dimmed, with nothing announced as updating
  assert.equal((results(error).match(/is-held/g) ?? []).length, 5);
  assert.match(results(error), /is-empty fin-picker/);
  assert.doesNotMatch(results(error), /is-stale|Updating|aria-busy/);
  assert.equal((results(failedFirst).match(/is-empty/g) ?? []).length, 6);
  assert.match(failedFirst, /class="dock glass is-empty"[^>]*aria-label="Warm-up playback"/);
  assert.match(failedFirst, /class="title-row__status-text">No heat: give a source some power\.<\/span>/);
  assert.match(error, /class="title-row__status-text">The fins touch: fewer fins or thinner ones\.<\/span>/);
  assert.match(results(pending), /is-stale field-tile/);
  assert.match(results(pending), /is-stale axial-tile/);
  for (const [html, kept] of [[edited, 'stale'], [pending, 'stale'], [error, 'held']]) {
    assert.match(results(html), /52\.0 °C/);
    assert.match(results(html), new RegExp(`is-${kept} time-tile`));
    assert.match(html, new RegExp(`class="dock glass is-${kept}"[^>]*aria-label="Previous warm-up playback"`));
  }
});

// The page with other store fields set for one render (zustand's server snapshot reads the initial state).
function withState(store, fields, render) {
  const initial = store.getInitialState(), previous = Object.fromEntries(Object.keys(fields).map((key) => [key, initial[key]]));
  Object.assign(initial, fields);
  try { return render(); } finally { Object.assign(initial, previous); }
}

test('a design that cannot be solved leaves no spinner on Sensitivity and Fin types', () => {
  // the solve answered (id 2) and the design became invalid before the comparison and the sensitivity for it arrived
  const waiting = { ...fresh(step, result, { run: { result, design: step }, id: 2 }), compareId: 1, sensitivityId: 1 };
  const failed = page(pulse, { ...waiting, status: 'error', errorDesign: pulse, error: 'The fins touch: fewer fins or thinner ones.' });
  for (const id of ['th-sensitivity', 'th-fin-types']) assert.doesNotMatch(section(failed, id), /Updating|aria-busy/);
  // (while the design can be solved, the same replies are still awaited)
  for (const id of ['th-sensitivity', 'th-fin-types']) assert.match(section(page(step, waiting), id), /aria-busy="true"/);
});

test('with a steady load, a run kept from before shows where it settled, not the moment last played', () => {
  const cold = { base: [25, 25], fin: [25, 25], fluid: [25, 25], peak: [25] };
  const played = { ...result, frames: [{ t: 0, field: cold }, { t: 90, field: result.steady }] };
  const kept = { ...fresh(step, played, { run: { result: played, design: step } }), status: 'error', errorDesign: steady, error: 'The fins touch: fewer fins or thinner ones.' };
  const axial = (design, time) => withState(useThermal, { pb: { t: time, playing: false, speed: 60 } }, () => chartMarkup(results(page(design, { ...kept, errorDesign: design }))));
  assert.equal(axial(steady, 0), axial(steady, null));
  assert.notEqual(axial(step, 0), axial(step, null));
});

test('the CFD streamlines are drawn only over the mesh of the design they were solved for', () => {
  const wide = { ...step, base: { ...step.base, W: step.base.W + 20 } };
  const cfd = { job: { status: 'done', result: { kind: 'duct', visual: { lines3d: [[[0, 0, 0], [1, 0, 0]]] } } }, error: null,
    // (the check ran on this flow with another temperature limit, so the panel offers a new check and stays simple)
    forDesign: JSON.stringify({ ...wide, limit: wide.limit + 1 }) };
  const label = (solve) => withState(useCfd, cfd, () => withState(useThermal, { show: 'cfd' }, () => page(wide, solve)))
    .match(/<canvas[^>]*aria-label="([^"]*)"/)[1];
  // the new design's steady field has arrived and its run has not: the view still shows the previous design's run
  const pending = fresh(wide, { ...steadyResult, pending: true }, { status: 'solving', run: { result, design: step } });
  assert.doesNotMatch(label(pending), /streamlines/);
  assert.match(label(fresh(wide, result, { run: { result, design: wide } })), /streamlines/);
});

test('Flow lines is a toggle among the view buttons, in place before a result, and not offered over the CFD\'s own lines', () => {
  const toggle = /<button [^>]*aria-label="Flow lines"[^>]*>/, solve = { status: 'solving', result: null };
  assert.match(page(step, solve).match(toggle)[0], /aria-pressed="true"/);
  const field = useThermal.getInitialState().field;
  assert.match(withState(useThermal, { field: { ...field, flowLines: false } }, () => page(step, solve)).match(toggle)[0], /aria-pressed="false"/);
  const cfd = { job: { status: 'done', result: { kind: 'duct', visual: { lines3d: [[[0, 0, 0], [1, 0, 0]]] } } }, error: null, forDesign: JSON.stringify(step) };
  assert.doesNotMatch(withState(useCfd, cfd, () => withState(useThermal, { show: 'cfd' }, () => page(step, fresh(step)))), toggle);
});

const choices = (html) => results(html).match(/<div class="seg fin-picker__choices".*?<\/div>/)[0];

test('fin pictures use the solved peak for the selected shape and fresh estimates for the others', () => {
  const design = { ...step, fin: { ...step.fin, N: 18 } };
  const solved = fresh(design, { ...result, summary: { ...result.summary, Tpeak: 63.45 } }, { id: 2 });
  const render = (solve) => choices(page(design, solve));
  const loading = render({ status: 'solving', result: null });
  assert.equal(phCount(loading), 4);
  const pending = render({ ...solved, compare, compareId: 1 });
  assert.equal(phCount(pending), 3);
  assert.match(pending, /aria-pressed="true".*?<b>Plate<\/b>.*?63\.5 °C/);
  const ready = render({ ...solved, compare, compareId: 2 });
  assert.equal(phCount(ready), 0);
  assert.deepEqual([...ready.matchAll(/aria-pressed="(true|false)"><img src="[^"]*m-fin(\d)-420\.webp" alt=""\/><b>(.*?)<\/b>.*?([\d.]+) °C/g)].map((m) => m.slice(1)), [
    ['true', '0', 'Plate', '63.5'], ['false', '1', 'Offset strip', '51.0'],
    ['false', '2', 'Pins, in line', '50.0'], ['false', '3', 'Pins, staggered', '49.0'],
  ]);
  const failed = render({ ...solved, compareId: 2, compare: compare.map((r) => r.type === 'strip' ? { ...r, ok: false, error: 'No fit' } : r) });
  assert.equal(phCount(failed), 1);
  assert.match(failed, /title="No fit"/);
  assert.doesNotMatch(failed, /51\.0 °C/);
});

test('an edit keeps the fin pictures\' last numbers dimmed; only a change of type blanks them', () => {
  const design = { ...step, fin: { ...step.fin, N: 18 } }, edited = { ...design, power: 1 };
  const old = fresh(design, { ...result, summary: { ...result.summary, Tpeak: 63.45 } }, { id: 2, compare, compareId: 2 });
  const same = choices(page(edited, old));
  assert.equal(phCount(same), 0);
  assert.match(same, /63\.5 °C/);
  assert.match(results(page(edited, old)), /is-stale fin-picker/);
  const switched = { ...edited, fin: { type: 'strip', ...FIN_DEFAULTS.strip } };
  assert.equal(phCount(choices(page(switched, old))), 4);
  assert.match(results(page(switched, old)), /is-loading fin-picker/);
});

test('opening or resetting a design drops the undo of a fin switch', (t) => {
  const before = useThermal.getState();
  t.after(() => useThermal.setState(before));
  for (const leave of ['reset', 'load']) {
    useThermal.setState({ design: step });
    before.setFinType('strip', true);
    assert.ok(useThermal.getState().finBefore);
    useThermal.getState()[leave](step);
    assert.equal(useThermal.getState().finBefore, null);
  }
});

test('a fin switch marks the new shape before its solve and both views offer the previous sizes', (t) => {
  const before = useThermal.getState(), design = { ...step, fin: { ...step.fin, N: 18 } };
  t.after(() => useThermal.setState(before));
  useThermal.setState({ design });
  before.setFinType('strip', true);
  const switched = useThermal.getState();
  assert.deepEqual(switched.design.fin, { type: 'strip', ...FIN_DEFAULTS.strip });
  const html = withState(useThermal, { finBefore: switched.finBefore }, () => page(switched.design, fresh(design, result, { compare, compareId: 1 })));
  assert.equal(phCount(choices(html)), 4);
  assert.match(choices(html), /aria-pressed="true"><img [^>]*><b>Offset strip<\/b>/);
  for (const id of ['th-field', 'th-fin-types']) assert.match(section(html, id), /title="Back to plate fins, 18 fins/);
  switched.restoreFin();
  assert.deepEqual(useThermal.getState().design, design);
  assert.equal(useThermal.getState().finBefore, null);
});

test('worker replies preserve the previous run and ignore replies for a replaced design', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const sent = [];
  let transport;
  globalThis.Worker = class {
    constructor() { transport = this; }
    postMessage(message) { sent.push(message); }
  };
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else delete globalThis.Worker;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const store = useThermal, reply = (data) => transport.onmessage({ data });
  store.setState({ design: step });
  startSolver();
  const [first] = sent;
  reply({ id: first.id, result, free: true });
  const run = store.getState().solve.run;
  assert.deepEqual(run, { design: step, result });
  store.getState().setPb({ t: 37, playing: true });

  store.setState({ design: pulse });
  t.mock.timers.tick(40);
  const second = sent.at(-1);
  assert.equal(second.design, pulse);
  reply({ id: second.id, result: { ...steadyResult, pending: true } });
  assert.equal(store.getState().solve.resultDesign, pulse);
  assert.equal(store.getState().solve.run, run);
  assert.deepEqual(store.getState().pb, { t: 37, playing: true, speed: 60 });

  store.setState({ design: steady });
  t.mock.timers.tick(40);
  assert.equal(sent.at(-1), second);
  reply({ id: second.id, result, free: true });
  assert.equal(store.getState().solve.run, run);
  const third = sent.at(-1);
  assert.equal(third.design, steady);
  reply({ id: third.id, result: steadyResult, free: true });
  assert.equal(store.getState().solve.resultDesign, steady);
  assert.equal(store.getState().solve.run, null);
  assert.deepEqual(store.getState().pb, { t: null, playing: false, speed: 60 });

  // The playback clock: a first run opens at its hottest moment; a run of the same length keeps the time on screen
  // and keeps playing; a run of another length opens at its own hottest moment, paused.
  const solveFor = (design, reply_) => {
    store.setState({ design });
    t.mock.timers.tick(40);
    assert.equal(sent.at(-1).design, design);
    reply({ id: sent.at(-1).id, result: reply_, free: true });
    assert.deepEqual(store.getState().solve.run, { design, result: reply_ });
  };
  solveFor({ ...step }, result);
  assert.deepEqual(store.getState().pb, { t: 90, playing: false, speed: 60 });
  store.getState().setPb({ t: 37, playing: true });
  solveFor({ ...pulse }, { ...result, summary: { ...result.summary, Tpeak: 55 } });
  assert.deepEqual(store.getState().pb, { t: 37, playing: true, speed: 60 });
  const longer = { ...result, series: { ...result.series, t: [0, 60, 120], peak: [25, 60, 50] } };
  solveFor({ ...step }, longer);
  assert.deepEqual(store.getState().pb, { t: 60, playing: false, speed: 60 });
});

const compare = [{ current: true, type: 'plate', ok: true, Tpeak: 52, Rth: 0.45, dp: 8, mass: 0.3 }, ...FIN_TYPES.map(({ value: type }, i) => ({
  type, ok: true, Tpeak: 52 - i, Rth: 0.45 - 0.02 * i, dp: 8 + i, mass: 0.3 - 0.02 * i,
}))];

const rowsFor = (design) => tweakable(design).map(([path, label, unit]) => ({
  path, label, unit, value: 10, better: 1, verdict: 'better', gain: 2,
  sides: [{ dir: 1, value: 11, delta: { Tpeak: -2, dp: 1, mass: 0.01, perMass: 1 } }],
})).reverse();

const curveFor = ({ path, label, unit }) => ({
  path, label, unit, value: 10,
  points: [{ value: 10, Tpeak: 52, dp: 8, mass: 0.3, perMass: 7.4 }, { value: 11, Tpeak: 50, dp: 9, mass: 0.31, perMass: 8.4 }],
});

const rowButtons = (html) => [...html.matchAll(/<button [^>]*class="sensitivity__pick"[^>]*>(.*?)<\/button>/g)].map(([, name]) => name);
const rowCount = (html) => (html.match(/<th scope="row">/g) ?? []).length;
const plotHeights = (html) => [...html.matchAll(/viewBox="0 0 400 (\d+)"/g)].map(([, height]) => +height);
const phCount = (html) => (html.match(/class="ph"/g) ?? []).length;

test('Sensitivity mounts design rows and fixed-height axes before its two replies', () => {
  const fan = { ...step, coolant: { ...step.coolant, spec: 'fan', duct: 'open' } };
  for (const design of [step, fan]) {
    const sensitivity = rowsFor(design), curve = curveFor(sensitivity[0]), dp = design === step;
    const pending = fresh(design, result, { sensitivity, sensitivityId: 1, sensitivityDp: 8 });
    const renders = [page(design, { status: 'solving', result: null }), page(design, pending), page(design, { ...pending, curve, curveId: 1 })];
    const [loading, tableReady, ready] = renders.map((html) => section(html, 'th-sensitivity'));
    const names = tweakable(design).map(([, label]) => label).sort();
    for (const html of [loading, tableReady, ready]) {
      assert.deepEqual(rowButtons(html).sort(), names);
      assert.match(html, /span-8 tile--flush [^"]*sensitivity"/);
      assert.match(html, /span-4 [^"]*sensitivity__curve"/);
      assert.equal(html.includes('>Δp</th>'), dp);
      assert.deepEqual(plotHeights(html), dp ? [142, 112, 112, 146] : [142, 112, 146]);
    }
    assert.equal(phCount(loading), names.length * (dp ? 5 : 4));
    assert.match(loading, /is-loading sensitivity".*is-loading sensitivity__curve"/);
    assert.doesNotMatch(chartMarkup(loading), /<path /);
    assert.match(tableReady, /is-loading sensitivity__curve"/);
    assert.match(chartMarkup(ready), /<path /);
    assert.doesNotMatch(ready, /is-loading|is-stale/);
  }
});

test('Fin types keep their rows and Optimization mounts the same controls from first paint', () => {
  for (const design of [step, { ...step, fin: { ...step.fin, N: 18 } }]) {
    const renders = [page(design, { status: 'idle', result: null }), page(design, fresh(design)), page(design, fresh(design, result, { compare, compareId: 1 }))];
    const expected = FIN_TYPES.filter(({ value }) => value !== 'plate' || design !== step).map(({ label }) => label).sort();
    for (const html of renders) {
      const fins = section(html, 'th-fin-types'), opt = section(html, 'th-optimization');
      assert.deepEqual(rowButtons(fins).sort(), expected);
      assert.equal(rowCount(fins), expected.length + 1);
      assert.match(opt, /class="opt-setup"/);
      assert.deepEqual([...opt.matchAll(/<input [^>]*aria-label="([^"]+ at most)"/g)].map(([, label]) => label), ['Pressure drop at most', 'Mass at most']);
    }
    const [loading, pending, ready] = renders.map((html) => section(html, 'th-fin-types'));
    assert.equal(phCount(loading), 4 * (expected.length + 1));
    assert.equal(phCount(pending), 4 * expected.length);
    assert.equal(phCount(ready), 0);
    const [optLoading, optReady] = renders.slice(0, 2).map((html) => section(html, 'th-optimization'));
    assert.match(optLoading, /<input [^>]*placeholder="–"[^>]*aria-label="Pressure drop at most" value=""/);
    assert.match(optLoading, /<button [^>]*disabled=""[^>]*>[^<]*<svg.*?<\/svg>Find the coolest design<\/button>/);
    assert.doesNotMatch(optReady, /<button [^>]*disabled=""[^>]*>[^<]*<svg.*?<\/svg>Find the coolest design<\/button>/);
  }
});

test('Sensitivity and Fin types retain previous values while their replacements are pending', () => {
  const sensitivity = rowsFor(step), curve = curveFor(sensitivity[0]);
  const data = { ...fresh(step), sensitivity, sensitivityId: 1, sensitivityDp: 8, curve, curveId: 1, compare, compareId: 1,
    compareBase: { ...result.summary, mass: result.mass, limit: step.limit } };
  const edit = { ...step, base: { ...step.base, L: 105 } };
  const newer = { ...result, summary: { ...result.summary, Rth: 0.2 } };
  for (const solve of [data, { ...data, ...fresh(edit, newer, { id: 2 }) }]) {
    const html = page(edit, solve), sens = section(html, 'th-sensitivity'), fins = section(html, 'th-fin-types');
    assert.match(sens, /is-stale sensitivity".*is-stale sensitivity__curve"/);
    assert.equal(phCount(sens), 0);
    assert.match(fins, /is-stale alt-fins"/);
    assert.match(fins, /8\.3<\/span>/);
    // the reference row is the design the alternatives were compared against (0.45 K/W: 7.4), not the newer result (16.7)
    const reference = fins.match(/<tr class="is-current">.*?<\/tr>/)[0];
    assert.match(reference, /<td>7\.4<\/td>/);
    assert.doesNotMatch(reference, /16\.7/);
  }
  // a design that cannot be solved holds both, dimmed, with nothing announced as updating
  const unsolvable = page(edit, { ...data, status: 'error', errorDesign: edit, error: 'The fins touch: fewer fins or thinner ones.' });
  for (const id of ['th-sensitivity', 'th-fin-types']) assert.doesNotMatch(section(unsolvable, id), /is-stale|Updating|aria-busy/);
  assert.match(section(unsolvable, 'th-sensitivity'), /is-held sensitivity".*is-held sensitivity__curve"/);
  assert.match(section(unsolvable, 'th-fin-types'), /is-held alt-fins"/);
  const refocus = section(page(step, data, sensitivity[1].path), 'th-sensitivity');
  assert.doesNotMatch(refocus, /is-stale sensitivity"/);
  assert.match(refocus, /is-stale sensitivity__curve"/);
  const curveError = { id: 1, path: sensitivity[1].path, text: 'The range has no valid values.' };
  assert.match(section(page(step, { ...data, curveError }, curveError.path), 'th-sensitivity'), /class="note sensitivity__notice">The range has no valid values\./);
});

test('a failed table reply leaves the planned rows and axes in place with its error text', () => {
  const failed = fresh(step, result, { sensitivityError: { id: 1, text: 'The coarse solve failed.' } });
  const html = section(page(step, failed), 'th-sensitivity');
  assert.match(html, /is-empty sensitivity".*is-empty sensitivity__curve"/);
  assert.match(html, /class="note sensitivity__notice">The coarse solve failed\.<\/p>/);
  assert.equal(rowCount(html), tweakable(step).length);
  assert.deepEqual(plotHeights(html), [142, 112, 112, 146]);
});

test('a failed reply after an earlier design\'s reply ends in the empty frame with its error, not under a spinner', () => {
  const sensitivity = rowsFor(step), curve = curveFor(sensitivity[0]);
  // rows and a curve from design 1 are on screen; design 2's solve has answered
  const earlier = { ...fresh(step, result, { id: 2 }), sensitivity, sensitivityId: 1, sensitivityDp: 8, curve, curveId: 1 };
  const tableFailed = section(page(step, { ...earlier, sensitivityError: { id: 2, text: 'The coarse solve failed.' } }), 'th-sensitivity');
  assert.match(tableFailed, /is-empty sensitivity".*is-empty sensitivity__curve"/);
  assert.match(tableFailed, /class="note sensitivity__notice">The coarse solve failed\.<\/p>/);
  assert.doesNotMatch(tableFailed, /Updating|aria-busy|is-stale/);
  assert.equal(rowCount(tableFailed), tweakable(step).length);
  // the table for design 2 arrived and its curve failed: the table is current, the curve empty
  const curveFailed = section(page(step, { ...earlier, sensitivityId: 2, curveError: { id: 2, path: sensitivity[0].path, text: 'The range has no valid values.' } }), 'th-sensitivity');
  assert.match(curveFailed, /class="tile span-8 tile--flush sensitivity".*is-empty sensitivity__curve"/);
  assert.match(curveFailed, /class="note sensitivity__notice">The range has no valid values\.<\/p>/);
  assert.doesNotMatch(curveFailed, /Updating|aria-busy|is-stale/);
});

test('the pressure limit is entered in Pa whatever unit the result is shown in', () => {
  const high = { ...result, summary: { ...result.summary, dp: 3000 }, hydraulics: { sink: [[0, 0], [0.02, 3000]], op: { Q: 0.02, dp: 3000 } } };
  const limit = (solve) => section(page(step, solve), 'th-optimization').match(/<input [^>]*aria-label="Pressure drop at most" value="([^"]*)"[^>]*>(?:<\/input>)?<span class="ctl-wrap__unit">([^<]+)</)?.slice(1);
  assert.deepEqual(limit({ status: 'solving', result: null }), ['', 'Pa']);
  const [value, unit] = limit(fresh(step, high));
  assert.equal(unit, 'Pa');
  assert.ok(+value >= 3000, value);
});

test('failed first solves keep both sections with empty values and axes', () => {
  const html = page(step, { status: 'error', errorDesign: step, result: null, error: 'No heat' });
  const sens = section(html, 'th-sensitivity'), fins = section(html, 'th-fin-types');
  assert.match(sens, /is-empty sensitivity".*is-empty sensitivity__curve"/);
  assert.match(fins, /is-empty alt-fins"/);
  assert.ok(phCount(sens) > 0 && phCount(fins) > 0);
  assert.deepEqual(plotHeights(sens), [142, 112, 112, 146]);
});
