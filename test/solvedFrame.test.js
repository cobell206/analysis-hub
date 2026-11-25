// Beam and Fasteners frames with no load, with no solved design and during an invalid edit.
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
      const section = sectionProps(design.section), material = materialOf(design);
      // (as the real solver: an unloaded beam still has a result, with no finite factor of safety)
      if (!isLoaded(design)) return { section, material, flags: [], unchecked: [], x: [0, design.L], V: [0, 0], M: [0, 0], v: [0, 0], sigmaTop: [0, 0], sigmaBot: [0, 0],
        max: { V: { value: 0 }, M: { value: 0 }, v: { value: 0 }, sigma: { value: 0 }, tau: { value: 0 } },
        summary: { EI: material.E * 1000 * section.I, safety: Infinity, governs: 'bending', ratio: Infinity, load: 0, mass: 50 }, reactions: [] };
      return {
        section, material, x: [0, design.L], V: [500, -500], M: [0, 300000], v: [0, 1], sigmaTop: [0, -8], sigmaBot: [0, 8],
        max: { V: { value: 500 }, M: { value: 300000 }, v: { value: 1 }, sigma: { value: 8 }, tau: { value: 1 } },
        summary: { EI: material.E * 1000 * section.I, safety: globalThis.fixtureSafety ?? 25, governs: 'bending', ratio: 2000, load: 1000, mass: 50 },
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
  '/hooks/useElementWidth.js': `
    export const useElementWidth = () => 480;
    export const useElementSize = () => ({ width: 480, height: 240 });
  `,
  '/hooks/useTheme.js': `export const usePalette = () => ({ fs: { caption: 11 }, 't-base': '#abc', 't-peak': '#def' });`,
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

const { TitleRow } = await import('../src/components/layout/Bento.jsx');
const { Solved } = await import('../src/components/layout/Solved.jsx');
const { Ranking } = await import('../src/components/calc/Ranking.jsx');
const { BeamContent, BeamPage } = await import('../src/features/beam/BeamPage.jsx');
const { boltModel, patternPlates } = await import('../src/lib/joint3d/model.js');
const { patternFit } = await import('../src/features/joint/PatternDrawing.jsx');
const { JointEquations } = await import('../src/features/joint/JointEquations.jsx');
const { JointPage, pickHandlers, pickOn, pickedCheck } = await import('../src/features/joint/JointPage.jsx');
const { jointLabels, mountJointViewport } = await import('../src/features/joint/JointView.jsx');
const { solveJoint } = await import('../src/engine/joint/index.js');
const { jointUnits } = await import('../src/features/joint/format.js');
const { JointSettings } = await import('../src/features/joint/JointSettings.jsx');
const { solveBolt } = await import('../src/engine/joint/bolt.js');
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

test('an unloaded beam keeps every section, nav link and plot axis with its load actions', () => {
  const design = useBeam.getState().design;
  const loads = [
    { id: 1, kind: 'point', x: 1000, P: 0 },
    { id: 2, kind: 'dist', x0: 0, x1: design.L, w0: 0, w1: 0 },
    { id: 3, kind: 'moment', x: 1000, M: 0 },
  ];
  const unloaded = { ...design, loads, selfWeight: false };
  const html = renderDesign(BeamPage, useBeam, unloaded);
  for (const id of ['beam-results', 'beam-optimization', 'beam-equations']) assert.ok(html.includes(`id="${id}"`));
  // the page is named for screen readers only (the navbar shows it), and its design card is in place of the old title
  // row, without Setup (which is in the bar at the window's top right, Pages)
  assert.match(html, /<h1 class="visually-hidden">Beam<\/h1><section class="title-row title-row--solved" aria-label="Design">/);
  assert.doesNotMatch(html, /aria-controls="settings-drawer"/);
  for (const name of ['beam-along', 'beam-numbers', 'section-stress', 'ranking', 'calc']) {
    assert.match(html, new RegExp(`class="tile [^"]*is-empty ${name}"`));
  }
  for (const label of ['Point load', 'Distributed load', 'Moment', 'Self-weight']) {
    assert.match(html, new RegExp(`<button(?:(?!disabled)[^>])*>(?:(?!</button>).)*${label}</button>`));
  }
  assert.doesNotMatch(html, /No load on the beam|aria-label="Reset to defaults"|>0 kN\/m</);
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
  assert.doesNotMatch(ready, /is-empty|beam-unloaded|aria-label="Reset to defaults"/);
  assert.match(ready, /IPE 200.*<button(?:(?!disabled)[^>])*>Use<\/button>/);
});

test('the load buttons are not offered over the last solved beam kept through an invalid edit', () => {
  const design = useBeam.getState().design, unloaded = { ...design, loads: [], selfWeight: false };
  const content = (state) => renderToStaticMarkup(createElement(BeamContent, { design: unloaded, result: {}, state }));
  assert.match(content(undefined), />Point load<\/button>/);
  assert.match(content('empty'), />Point load<\/button>/);
  assert.doesNotMatch(content('stale'), /Point load|Distributed load|Self-weight/);
});

test('a solved beam with no finite factor of safety shows a dash and its stresses, not the empty frame', (t) => {
  globalThis.fixtureSafety = Infinity;
  t.after(() => { delete globalThis.fixtureSafety; });
  const html = renderDesign(BeamPage, useBeam, useBeam.getState().design);
  assert.match(html, /Factor of safety<\/span><span class="stat__value">–<\/span>/);
  const ends = html.match(/class="safety__ends">.*?<\/div>/)?.[0];
  assert.ok(ends);
  assert.doesNotMatch(ends, /class="ph"/);
  assert.match(ends, /bending stress.*yield strength/);
  assert.doesNotMatch(html, /is-empty beam-numbers/);
});

test('an initially unsolvable Beam renders the empty frame, visible reason and Reset', () => {
  const design = useBeam.getState().design;
  const html = renderDesign(BeamPage, useBeam, { ...design, L: 0 });
  assert.match(html, /title-row__status.*status--crit.*title-row__status-text">The beam needs a positive length\./);
  assert.match(html, /title-row__actions.*aria-label="Reset to defaults".*aria-label="Save to a project"/);
  assert.match(html, /class="solved is-empty"/);
  assert.match(html, /id="beam-equations"/);
  assert.doesNotMatch(html, /solve-error|class="solved is-stale"/);
});

test('a stored design with a required factor that is not a number still renders its empty frame and Reset', () => {
  for (const safety of ['1.5', 'bad', null]) {
    const beam = renderDesign(BeamPage, useBeam, { ...useBeam.getState().design, L: 0, safety });
    assert.match(beam, /class="solved is-empty"/);
    assert.match(beam, /aria-label="Reset to defaults"/);
    if (safety !== null) assert.match(beam, /required ≥ –/);
    const joint = renderDesign(JointPage, useJoint, { ...useJoint.getState().design, safety });
    assert.match(joint, /class="solved is-empty"/);
    assert.match(joint, /aria-label="Reset to defaults"/);
  }
});

test('an initially unsolvable joint keeps the frame for bolted, pattern and pinned designs', () => {
  const design = useJoint.getState().design;
  for (const [kind, pattern, fastening = 'nut'] of [['bolt', false], ['bolt', true], ['bolt', false, 'tapped'], ['pin', false]]) {
    const bolt = { ...design.bolt, fastening, length: fastening === 'tapped' ? 40 : 15, pattern: { ...design.bolt.pattern, on: pattern } };
    const html = renderDesign(JointPage, useJoint, { ...design, kind, bolt, pin: { ...design.pin, d: 0 } });
    const reason = kind === 'pin' ? 'The pin needs a diameter.' : fastening === 'tapped' ? 'The unthreaded shank reaches into the tapped plate. Use a shorter screw or one threaded to its head.' : 'The bolt is too short to reach through the plates.';
    assert.match(html, /title-row__status.*status--crit/);
    assert.ok(html.includes(`class="title-row__status-text">${reason}</`));
    assert.match(html, /title-row__actions.*aria-label="Reset to defaults"/);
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

test('the Fasteners page renders the stock joint with either fastening', () => {
  const design = useJoint.getState().design;
  for (const fastening of ['nut', 'tapped']) {
    const stock = { ...design, bolt: { ...design.bolt, fastening } }, html = renderDesign(JointPage, useJoint, stock);
    // the joint is drawn in the browser: here, its frame and title, and the words its bolt is labelled with
    assert.match(html, /class="tile span-8 md-span-12 tile--flush joint-figure"><div class="joint-view">.*<h3>Bolted joint<\/h3>/);
    const labels = jointLabels(stock, solveBolt(stock), jointUnits('si'), { tones: ['#123', '#456'], tapped: '#abc' });
    assert.equal(labels.head, 'M10 × 35.0 mm, class 8.8');
    // each load has two arrows, one labelled
    assert.ok(labels.axialUp && labels.shearRight && !('axialDown' in labels) && !('shearLeft' in labels));
    assert.doesNotMatch(html, /class="solved is-empty"|aria-label="Reset to defaults"|title-row__status-text/);
    assert.match(html, /yield while tightening governs, needs 1/);
  }
});

test('Settings keeps all plate remove buttons visible and disables them at two plates', () => {
  const design = useJoint.getState().design;
  const removeButtons = (bolt) => renderDesign(JointSettings, useJoint, { ...design, bolt }).match(/<button\b[^>]*aria-label="Remove [^"]+"[^>]*>/g) ?? [];
  for (const fastening of ['nut', 'tapped']) {
    const bolt = { ...design.bolt, fastening };
    const buttons = removeButtons(bolt);
    assert.equal(buttons.length, 2);
    for (const button of buttons) {
      assert.match(button, /\sdisabled=""/);
      assert.doesNotMatch(button, /\shidden\b/);
    }
    assert.match(buttons[0], /aria-label="Remove plate 1"/);
    assert.match(buttons[1], fastening === 'nut' ? /aria-label="Remove plate 2"/ : /aria-label="Remove tapped plate"/);

    const withThree = removeButtons({ ...bolt, members: [...bolt.members, bolt.members[0]] });
    assert.equal(withThree.length, 3);
    for (const button of withThree) assert.doesNotMatch(button, /\sdisabled=""/);
  }
});

test('tapped settings show two plates and the 3D model sizes the last plate and screw independently', () => {
  const design = structuredClone(useJoint.getState().design);
  Object.assign(design.bolt, { fastening: 'tapped', length: 17, members: [{ material: 'a36', t: 10 }, { material: 'al6061', t: 9 }] });
  const settings = renderDesign(JointSettings, useJoint, design);
  assert.match(settings, /aria-label="Fastened by".*Plate 1.*Tapped plate.*Thread engaged.*Add plate/);
  assert.equal((settings.match(/>Material</g) ?? []).length, 2);
  assert.doesNotMatch(settings, /Tapped part|Member 1/);

  for (const length of [17, 25]) {
    design.bolt.length = length;
    const result = solveBolt(design), props = { design, result };
    const model = boltModel(design, result, { tones: ['#123', '#456'], tapped: '#abc', ink: '#fff', steel: '#ccc', body: '#888', edge: '#000', load: '#def', cut: 0 }, { texture: () => null });
    const plate = model.parts.find((p) => p.id === 'plate1'), screw = model.parts.find((p) => p.id === 'bolt');
    assert.deepEqual([plate.top, plate.bottom], [-10, -19]);
    assert.equal(screw.bottom, -length);
    assert.ok(model.anchors.axialDown.point.y < plate.bottom);
    assert.match(renderToStaticMarkup(createElement(JointEquations, props)), /Thread engaged.*Effective grip/);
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
      onReset() {}, onRestore() {},
      title: ({ reset, ...slots }) => createElement(TitleRow, { ...slots, title: 'Calculator', actions: reset }),
      children: (shown) => createElement('output', null, `${shown.design.label} · ${shown.result?.value}`),
    });
    if (stage < stopAt) advance(stage + 1);
    return view;
  }
  const html = renderToStaticMarkup(createElement(Edit, { stopAt: 1 }));
  assert.match(html, /title-row__status-text">Invalid dimensions\./);
  // with a design that solved before, the way out is back to it, not to the defaults
  assert.match(html, /title-row__actions.*aria-label="Back to the last design that solved"/);
  assert.doesNotMatch(html, /Reset to defaults/);
  assert.match(html, /class="solved is-stale" inert=""><output>Valid design · 12\.3<\/output>/);
  assert.doesNotMatch(html, /solve-error|Invalid design/);
  const recovered = renderToStaticMarkup(createElement(Edit, { stopAt: 2 }));
  assert.match(recovered, /class="solved"><output>Repaired design · 45\.6<\/output>/);
  assert.doesNotMatch(recovered, /is-stale| inert=""|Reset to defaults|Back to the last design|Invalid dimensions/);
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

test('the bolt pattern\'s plan fits both plates the view draws inside its box, the load beside the bolts or far off', () => {
  const stock = structuredClone(useJoint.getState().design);
  stock.bolt.pattern.on = true;
  const far = structuredClone(stock);
  Object.assign(far.bolt.pattern, { x: 110, angle: 90 });
  for (const design of [stock, far]) {
    const result = solveBolt(design), plates = patternPlates(design, result);
    for (const [W, H] of [[865, 260], [480, 260], [1300, 360]]) {
      const { cx, cy, scale } = patternFit(design, result, W, H);
      assert.ok(scale > 0);
      for (const box of [plates.upper, plates.lower]) {
        const left = W / 2 + (box.x0 - cx) * scale, right = W / 2 + (box.x1 - cx) * scale;
        const top = H / 2 - (box.y1 - cy) * scale, bottom = H / 2 - (box.y0 - cy) * scale;
        assert.ok(left >= 0 && right <= W && top >= 0 && bottom <= H, `${W}×${H}: a plate runs out of the box (${[left, top, right, bottom].map(Math.round)})`);
      }
    }
  }
});

test('a pinned joint labels one of its two pulls', () => {
  const pin = { ...structuredClone(useJoint.getState().design), kind: 'pin' };
  const labels = jointLabels(pin, solveJoint(pin), jointUnits('si'), { tones: ['#123', '#456'], tapped: '#abc' });
  assert.ok(labels.pullRight && !('pullLeft' in labels));
});

test('a picked check lets go when the joint\'s kind or its checks change, and a finger picks by tapping', () => {
  const bolt = structuredClone(useJoint.getState().design), pin = { ...bolt, kind: 'pin' };
  const tapped = { ...bolt, bolt: { ...bolt.bolt, fastening: 'tapped' } }, rBolt = solveJoint(bolt);
  const pick = pickOn(bolt, rBolt, 'slip');
  assert.equal(pickedCheck(pick, bolt, solveJoint(structuredClone(bolt))), 'slip');
  assert.equal(pickedCheck(pick, pin, solveJoint(pin)), null);
  const ids = (d) => solveJoint(d).checks.map((c) => c.id).join();
  assert.notEqual(ids(tapped), ids(bolt));
  assert.equal(pickedCheck(pick, tapped, solveJoint(tapped)), null);
  assert.equal(pickedCheck(pick, bolt, null), null);

  const calls = [], on = (picked) => pickHandlers('slip', picked, (id) => calls.push(id));
  const row = { closest: () => null }, button = { closest: (s) => (s === 'button' ? {} : null) };
  on(null).onPointerEnter({ pointerType: 'touch', target: row });
  on('slip').onPointerLeave({ pointerType: 'touch', target: row });
  assert.deepEqual(calls, []);
  on(null).onPointerEnter({ pointerType: 'mouse', target: row });
  on('slip').onPointerLeave({ pointerType: 'mouse', target: row });
  on(null).onPointerUp({ pointerType: 'touch', target: row });
  on('slip').onPointerUp({ pointerType: 'touch', target: row });
  on(null).onPointerUp({ pointerType: 'touch', target: button });
  on(null).onPointerUp({ pointerType: 'mouse', target: row });
  assert.deepEqual(calls, ['slip', null, 'slip', null]);
});

test('with no WebGL the fasteners view mounts nothing and says it is unavailable', () => {
  const saved = { document: globalThis.document, error: console.error };
  // a browser that hands out no WebGL context: three's renderer throws as it starts
  globalThis.document = { createElementNS: () => ({ getContext: () => null, addEventListener() {}, removeEventListener() {}, style: {}, setAttribute() {} }) };
  console.error = () => {};
  const appended = [], win = { matchMedia: () => ({ matches: false }), AbortController };
  const element = { ownerDocument: { defaultView: win, createElement: () => ({}) }, append: (...n) => appended.push(...n) };
  let unavailable = 0, view;
  try { view = mountJointViewport(element, true, () => { unavailable++; }); } finally { Object.assign(globalThis, { document: saved.document }); console.error = saved.error; }
  assert.equal(view, null);
  assert.equal(unavailable, 1);
  assert.deepEqual(appended, []);
});
