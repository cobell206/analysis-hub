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
const { DEFAULT_DESIGN } = await import('../src/lib/thermal/design.js');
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
    const ready = page(design, fresh(design, result, { run: { result, design } }));
    assert.deepEqual(tiles(loading), ['span-8 rows-2 field-tile', 'span-4 md-span-6 key-numbers', 'span-8 md-span-6 axial-tile', 'span-4 md-span-6 time-tile', 'span-4 md-span-6 op-tile']);
    for (const html of [pending, ready]) {
      assert.deepEqual(tiles(html), tiles(loading));
      assert.deepEqual(chartHeights(html), chartHeights(loading));
    }
    assert.equal(chartHeights(loading).length, design === pulse ? 4 : 3);
    assert.equal((results(loading).match(/is-loading/g) ?? []).length, 5);
    assert.equal((results(loading).match(/class="ph"/g) ?? []).length, 12);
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

test('steady Results start at full axial span with no time tile or dock', () => {
  const loading = page(steady, { status: 'idle', result: null });
  const ready = page(steady, fresh(steady, steadyResult));
  assert.deepEqual(tiles(loading), tiles(ready));
  for (const html of [loading, ready]) {
    assert.match(results(html), /span-12 md-span-6 [^"]*axial-tile/);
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
  assert.doesNotMatch(results(error), /is-stale|Updating|aria-busy/);
  assert.equal((results(failedFirst).match(/is-empty/g) ?? []).length, 5);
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
  for (const id of ['th-sensitivity', 'th-fin-types']) assert.match(section(page(step, waiting), id), /Updating/);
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
