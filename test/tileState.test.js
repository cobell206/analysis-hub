// Tile and calculator frame markup, rendered with fixture results and dimensions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const fixtures = {
  '/engine/beam/index.js': `
    import { sectionProps } from './section.js';
    import { isLoaded, materialOf } from '../../lib/beam/design.js';

    export function solveBeam(design) {
      if (design.L <= 0) throw Object.assign(new Error('The beam needs a positive length.'), { expose: true });
      if (!isLoaded(design)) return {};
      const section = sectionProps(design.section), material = materialOf(design);
      return {
        section, material, x: [0, design.L], V: [500, -500], M: [0, 300000], v: [0, 1], sigmaTop: [0, -8], sigmaBot: [0, 8],
        max: { V: { value: 500 }, M: { value: 300000 }, v: { value: 1 }, sigma: { value: 8 }, tau: { value: 1 } },
        summary: { EI: material.E * 1000 * section.I, safety: 25, governs: 'bending', ratio: 2000, load: 1000, mass: 50 },
        reactions: [{ x: 0, F: 500, M: 0, kind: 'pin' }],
      };
    }
  `,
  '/lib/beam/optimize.js': `
    export const SERIES = ['IPE'];
    export const verdict = () => ({ perMetre: 25, safety: 25, ratio: 2000, fails: [] });
    export const rankSections = () => ({
      passing: [{ name: 'IPE 200', ...verdict(), depth: 200, width: 100, size: 20000 }], failing: [],
    });
  `,
  '/engine/joint/index.js': `
    export function solveJoint() {
      throw Object.assign(new Error('The joint needs valid dimensions.'), { expose: true });
    }
  `,
  '/hooks/useElementWidth.js': `
    export const useElementWidth = () => 480;
    export const useElementSize = () => ({ width: 480, height: 240 });
  `,
  '/hooks/useTheme.js': `export const usePalette = () => ({ fs: { caption: 11 } });`,
};

// Use Vite's JSX transform so Node can import the same components as the app.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  const fixtures = ${JSON.stringify(fixtures)};
  export async function load(url, context, nextLoad) {
    const fixture = Object.keys(fixtures).find((suffix) => url.endsWith('/src' + suffix));
    if (fixture) return { format: 'module', source: fixtures[fixture], shortCircuit: true };
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const { Tile, TitleRow } = await import('../src/components/layout/Bento.jsx');
const { Solved } = await import('../src/components/layout/Solved.jsx');
const { Ranking } = await import('../src/components/calc/Ranking.jsx');
const { Ph, Stat, KeyValues } = await import('../src/components/ui/display.jsx');
const { BeamNav, BeamPage } = await import('../src/features/beam/BeamPage.jsx');
const { JointPage } = await import('../src/features/joint/JointPage.jsx');
const { useBeam } = await import('../src/state/beam.js');
const { useJoint } = await import('../src/state/joint.js');

function renderDesign(Page, store, design) {
  // Zustand uses the initial snapshot when rendering on the server.
  const initial = store.getInitialState(), previous = initial.design;
  initial.design = design;
  try {
    return renderToStaticMarkup(createElement(Page));
  } finally {
    initial.design = previous;
  }
}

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

test('an unloaded beam keeps every section, nav link and plot axis with its load actions', () => {
  const design = useBeam.getState().design;
  const loads = [
    { id: 1, kind: 'point', x: 1000, P: 0 },
    { id: 2, kind: 'dist', x0: 0, x1: design.L, w0: 0, w1: 0 },
    { id: 3, kind: 'moment', x: 1000, M: 0 },
  ];
  const unloaded = { ...design, loads, selfWeight: false };
  const nav = renderDesign(BeamNav, useBeam, unloaded), html = renderDesign(BeamPage, useBeam, unloaded);
  for (const id of ['beam-results', 'beam-optimization', 'beam-equations']) {
    assert.ok(nav.includes(`href="#${id}"`));
    assert.ok(html.includes(`id="${id}"`));
  }
  for (const name of ['beam-along', 'beam-numbers', 'section-stress', 'ranking', 'calc']) {
    assert.match(html, new RegExp(`class="tile [^"]*is-empty ${name}"`));
  }
  for (const label of ['Point load', 'Distributed load', 'Moment', 'Self-weight']) {
    assert.match(html, new RegExp(`<button(?:(?!disabled)[^>])*>(?:(?!</button>).)*${label}</button>`));
  }
  assert.doesNotMatch(html, /No load on the beam|aria-label="Reset"|>0 kN\/m</);
  assert.match(html, /aria-label="Cross-section"/);
  assert.match(html, /<dt>E<\/dt><dd><span class="ph"/);
  assert.match(html, /Factor of safety<\/span><span class="stat__value"><span class="ph"/);
  const charts = html.match(/<svg[^>]*class="chart__svg"[^>]*>.*?<\/svg>/g);
  assert.equal(charts.length, 4);
  for (const svg of charts) {
    assert.equal(svg.match(/<line /g).length, 2);
    assert.doesNotMatch(svg, /<path|<circle|tabindex=/);
  }
  const ready = renderDesign(BeamPage, useBeam, { ...unloaded, loads: [{ ...loads[0], P: 1000 }] });
  const frames = (markup) => [...markup.matchAll(/<svg[^>]*style="height:([^"]+)" class="chart__svg"/g)].map((match) => match[1]);
  assert.equal(frames(ready).length, 4);
  assert.deepEqual(frames(ready), frames(html));
  assert.doesNotMatch(ready, /is-empty|beam-unloaded|aria-label="Reset"/);
  assert.match(ready, /IPE 200.*<button(?:(?!disabled)[^>])*>Use<\/button>/);
});

test('an initially unsolvable Beam renders the empty frame, visible reason and Reset', () => {
  const design = useBeam.getState().design;
  const html = renderDesign(BeamPage, useBeam, { ...design, L: 0 });
  assert.match(html, /title-row__status.*status--crit.*title-row__status-text">The beam needs a positive length\./);
  assert.match(html, /title-row__actions.*aria-label="Reset".*aria-label="Save to a project"/);
  assert.match(html, /class="solved is-empty"/);
  assert.match(html, /id="beam-equations"/);
  assert.doesNotMatch(html, /solve-error|class="solved is-stale"/);
});

test('an initially unsolvable joint keeps the frame for bolted, pattern and pinned designs', () => {
  const design = useJoint.getState().design;
  for (const [kind, pattern] of [['bolt', false], ['bolt', true], ['pin', false]]) {
    const html = renderDesign(JointPage, useJoint, { ...design, kind, bolt: { ...design.bolt, pattern: { ...design.bolt.pattern, on: pattern } } });
    assert.match(html, /title-row__status.*status--crit.*title-row__status-text">The joint needs valid dimensions\./);
    assert.match(html, /title-row__actions.*aria-label="Reset"/);
    assert.match(html, /class="solved is-empty"/);
    for (const id of ['joint-results', 'joint-checks', 'joint-optimization', 'joint-equations']) assert.ok(html.includes(`id="${id}"`));
    assert.match(html, /class="tile [^"]*is-empty beam-numbers joint-numbers"/);
    assert.match(html, /class="tile [^"]*is-empty ranking"/);
    assert.match(html, /class="tile [^"]*is-empty calc"/);
    assert.equal(html.includes('<h3>Bolt pattern</h3>'), pattern);
    assert.equal(html.includes('Where the torque goes'), kind === 'bolt');
    assert.equal(html.includes('Pin moment'), kind === 'pin');
  }
});

test('Solved keeps the last readout during an invalid edit and clears the error on recovery', () => {
  const designs = [{ label: 'Valid design' }, { label: 'Invalid design' }, { label: 'Repaired design' }];
  const results = [{ value: '12.3' }, undefined, { value: '45.6' }];
  function Edit({ stopAt }) {
    const [stage, advance] = useState(0);
    // A render-phase update preserves the calculator's hook state for the invalid edit.
    const view = Solved({
      design: designs[stage],
      result: results[stage],
      error: stage === 1 ? 'Invalid dimensions.' : undefined,
      onReset() {},
      title: ({ reset, ...slots }) => createElement(TitleRow, { ...slots, title: 'Calculator', actions: reset }),
      children: (shown) => createElement('output', null, `${shown.design.label} · ${shown.result?.value}`),
    });
    if (stage < stopAt) advance(stage + 1);
    return view;
  }
  const html = renderToStaticMarkup(createElement(Edit, { stopAt: 1 }));
  assert.match(html, /title-row__status-text">Invalid dimensions\./);
  assert.match(html, /title-row__actions.*aria-label="Reset"/);
  assert.match(html, /class="solved is-stale"><output>Valid design · 12\.3<\/output>/);
  assert.doesNotMatch(html, /solve-error| inert=""|Invalid design/);
  const recovered = renderToStaticMarkup(createElement(Edit, { stopAt: 2 }));
  assert.match(recovered, /class="solved"><output>Repaired design · 45\.6<\/output>/);
  assert.doesNotMatch(recovered, /is-stale|aria-label="Reset"|Invalid dimensions/);
});

test('a held ranking only disables applying a recommendation', () => {
  const html = renderToStaticMarkup(createElement(Ranking, {
    nameLabel: 'Section',
    columns: [{ key: 'mass', label: 'Mass', text: (row) => row.mass }],
    passing: [{ name: 'IPE 200', mass: '22.4 kg/m' }],
    pickers: [{ label: 'Objective', value: 'mass', onChange() {}, options: [{ value: 'mass', label: 'Mass' }] }],
  }));
  assert.match(html, /IPE 200.*22\.4 kg\/m/);
  assert.match(html, /<button[^>]* disabled="">Use<\/button>/);
  assert.match(html, /<button(?:(?!disabled)[^>])*>Mass<\/button>/);
});
