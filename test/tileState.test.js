// Tile state and value placeholder markup, rendered without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SETUP, resultForTiles, usePart } from '../src/state/part.js';

// Use Vite's JSX transform so Node can import the same components as the app.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  export async function load(url, context, nextLoad) {
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const { Tile } = await import('../src/components/layout/Bento.jsx');
const { Ph, Stat, KeyValues } = await import('../src/components/ui/display.jsx');
const { CfdStage } = await import('../src/features/cfd/CfdPage.jsx');
const { KeyNumbers } = await import('../src/features/cfd/result/KeyNumbers.jsx');
const { ResultOpen } = await import('../src/features/cfd/result/RunStatus.jsx');

test('tile marks its state and keeps its contents', () => {
  for (const state of [undefined, 'loading', 'empty', 'stale']) {
    const html = renderToStaticMarkup(createElement(Tile, { state, title: 'Results' }, 'Readout'));
    assert.ok(html.startsWith(`<div class="tile span-12${state ? ` is-${state}` : ''}"`));
    assert.equal(html.includes('aria-busy="true"'), state === 'loading' || state === 'stale');
    assert.equal(html.includes('role="status"'), state === 'stale');
    assert.equal(html.includes('Updating'), state === 'stale');
    assert.match(html, /<h3>Results<\/h3>.*Readout/);
  }
});

test('busy aliases stale when tile state is omitted', () => {
  const render = (props) => renderToStaticMarkup(createElement(Tile, props));
  assert.equal(render({ busy: true }), render({ state: 'stale' }));
  assert.equal(render({ busy: true, state: 'empty' }), render({ state: 'empty' }));
  // a state that is not one of the three is ignored, not turned into a class
  assert.equal(render({ state: 'Loading' }), render({}));
  assert.equal(render({ busy: true, state: 'busy' }), render({ state: 'stale' }));
  assert.equal(render({ busy: false }), render({}));
});

test('value placeholder defaults to five characters and accepts a different width', () => {
  assert.equal(renderToStaticMarkup(createElement(Ph)), '<span class="ph" style="--ph:5">–</span>');
  assert.equal(renderToStaticMarkup(createElement(Ph, { n: 8 })), '<span class="ph" style="--ph:8">–</span>');
});

test('stat and key/value list use placeholders for nullish values and keep zero', () => {
  const placeholder = renderToStaticMarkup(createElement(Ph));
  for (const [value, expected] of [[null, placeholder], [undefined, placeholder], [0, '0']]) {
    const stat = renderToStaticMarkup(createElement(Stat, { label: 'Mass', value }));
    const list = renderToStaticMarkup(createElement(KeyValues, { items: [['Mass', value]] }));
    assert.ok(stat.includes(`<span class="stat__label">Mass</span><span class="stat__value">${expected}</span>`));
    assert.ok(list.includes(`<dt>Mass</dt><dd>${expected}</dd>`));
  }
});

test('the CFD stage shows the CAD error as an alert', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  Object.assign(initial, { partError: 'Unsupported CAD file.', uploading: false });

  const html = renderToStaticMarkup(createElement(CfdStage));
  assert.match(html, /class="cfd-message glass glass--strong" role="alert">Unsupported CAD file\.<\/div>/);
});

test('Result is hidden for another part unless its saved run was opened', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  const part = { id: 'old', name: 'old.stl' };
  const job = { part, setup: { ...DEFAULT_SETUP, part: part.id }, status: 'done',
    runs: [{ fidelity: 'draft', status: 'done', numbers: { Tmax: 25 }, view: true }] };
  Object.assign(initial, { job, setup: { ...DEFAULT_SETUP, part: 'new' } });

  const render = () => renderToStaticMarkup(createElement(ResultOpen));
  assert.equal(render(), '');
  initial.savedRun = true;
  assert.match(render(), /cfd-result-open[^>]*>Result<\/button>/);
});

test('a retained CFD readout uses the run heading after a rerun stops', () => {
  const part = { id: 'body', name: 'body.stl' }, original = { ...DEFAULT_SETUP, part: part.id };
  const setup = { ...original, U: 5 };
  const previous = { part, setup: original, runs: [{ fidelity: 'draft', status: 'done', numbers: { Tmax: 25 } }] };
  const result = resultForTiles({ job: { part, setup, status: 'failed', runs: [] }, setup, lastResult: { job: previous } });
  const html = renderToStaticMarkup(createElement(KeyNumbers, { result }));
  assert.match(html, /<h3><span[^>]*>body\.stl, heat, 3 m\/s, 10 W<\/span><\/h3>/);
  assert.match(html, />25\.0 K<\/span>/);
  assert.doesNotMatch(html, /is-stale|Updating|aria-busy/);
});
