// Each page's Setup drawer tabs against the drawer's standard, rendered without a browser: picker rows in place of
// native selects, a card's readouts last and present before any result, no card of a single control (but the ones
// kept on purpose), the repeated groups' header actions and Add button, and the Fasteners plate cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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

const thermal = await import('../src/features/thermal/ThermalSettings.jsx');
const beam = await import('../src/features/beam/BeamSettings.jsx');
const joint = await import('../src/features/joint/JointSettings.jsx');
const { CfdSettings } = await import('../src/features/cfd/CfdSettings.jsx');
const { FeaLoads, FeaPart, FeaSupports } = await import('../src/features/fea/FeaSettings.jsx');
const { useThermal } = await import('../src/state/thermal.js');
const { useBeam } = await import('../src/state/beam.js');
const { useJoint } = await import('../src/state/joint.js');
const { DEFAULT_SETUP, usePart } = await import('../src/state/part.js');
const { useFea } = await import('../src/state/fea.js');
const { withDefaults } = await import('../src/lib/fea/setup.js');
const { MAX_PLATES } = await import('../src/lib/joint/design.js');

// Cards whose one control is deliberate: the page-wide unit system (Beam, Fasteners), the CAD file's Open button
// (the card is the file and its readouts), and the mesh fidelity (each level's estimate compared side by side).
const KEPT = ['Units', 'Geometry', 'Mesh'];

// A tab rendered over a store whose initial state (what a server render reads) is patched for the render.
function render(Component, store, patch) {
  const initial = store.getInitialState(), before = { ...initial };
  Object.assign(initial, patch);
  try {
    return renderToStaticMarkup(createElement(Component));
  } finally {
    Object.assign(initial, before);
  }
}
const withDesign = (store, edit) => { const design = structuredClone(store.getInitialState().design); edit(design); return { design }; };

// each card: its title, header and body (what follows the header)
function cards(html) {
  return [...html.matchAll(/<section class="[^"]*\bsetting-group\b[^"]*"[^>]*>(.*?)<\/section>/g)].map(([, inner]) => {
    const end = inner.indexOf('</header>') + '</header>'.length;
    return { title: inner.match(/<h3>(.*?)<\/h3>/)[1], head: inner.slice(0, end), body: inner.slice(end) };
  });
}
// the controls in a card's body: a segmented control counts once, a stepper belongs to its input, the hidden file
// input to its button
function controls(body) {
  const b = body.replace(/<div class="seg[^"]*" role="group".*?<\/div>/g, '<seg/>').replace(/<span class="stepper">.*?<\/span>/g, '');
  return (b.match(/<seg\/>|<input(?![^>]*type="file")|<button/g) ?? []).length;
}
const button = (html, label) => html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0];
const readouts = (body) => [...(body.match(/<dl class="kv[^"]*">.*<\/dl>/)?.[0] ?? '').matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, k, v]) => [k, v]);
const Ph = /^<span class="ph"/;

// The standard's checks on one rendered tab.
function standard(html, what) {
  assert.doesNotMatch(html, /<select/, `${what}: a native select`);
  for (const { title, body } of cards(html)) {
    const n = controls(body);
    if (!KEPT.includes(title)) assert.notEqual(n, 1, `${what}: ${title} holds a single control`);
    const lists = body.match(/<dl class="kv/g) ?? [];
    assert.ok(lists.length <= 1, `${what}: ${title} has more than one readout list`);
    if (lists.length) assert.ok(body.endsWith('</dl>'), `${what}: ${title}'s readouts are not last`);
    // a segmented control only as a card's first row
    const seg = body.indexOf('<div class="seg');
    if (seg >= 0) assert.ok(body.slice(0, seg).replace(/<div[^>]*class="cfd-mesh[^"]*"[^>]*>/, '') === '', `${what}: ${title} has a segmented control below its first row`);
  }
  return cards(html);
}

// ---- every page and tab, in the states that change its rows ----

const thermalCases = () => {
  const cases = [];
  for (const type of ['plate', 'strip', 'pin-inline', 'pin-staggered']) {
    cases.push([`Heat sink, ${type}`, thermal.SinkSettings, withDesign(useThermal, (d) => { d.fin.type = type; d.fin.D = 3; d.fin.nx = 6; d.fin.ny = 6; d.fin.Ls = 5; })]);
  }
  cases.push(['Heat load, one source', thermal.LoadSettings, withDesign(useThermal, () => {})]);
  cases.push(['Heat load, two sources', thermal.LoadSettings, withDesign(useThermal, (d) => { d.sources.push({ ...d.sources[0], id: 2, name: 'Regulator', x: 20 }); })]);
  for (const [fluid, duct, spec, type] of [['air', 'ducted', 'velocity', 'plate'], ['air', 'open', 'flow', 'pin-inline'], ['air', 'ducted', 'fan', 'plate'], ['water', 'ducted', 'pump', 'plate']]) {
    cases.push([`Coolant, ${fluid} ${duct} ${spec} ${type}`, thermal.CoolantSettings, withDesign(useThermal, (d) => { Object.assign(d.coolant, { fluid, duct, spec }); d.fin.type = type; })]);
  }
  for (const [kind, auto] of [['steady', true], ['step', true], ['step', false], ['pulse', true], ['cycle', false]]) {
    cases.push([`Solver, ${kind}${auto ? ' auto' : ''}`, thermal.SolverSettings, withDesign(useThermal, (d) => { Object.assign(d.load, { kind, auto }); })]);
  }
  return cases;
};

const beamCases = () => [
  ['Beam', beam.BeamSettings, withDesign(useBeam, () => {})],
  ['Beam, overhang, I-beam, custom material', beam.BeamSettings, withDesign(useBeam, (d) => { d.support = 'overhang'; d.section.shape = 'ibeam'; d.material = 'custom'; })],
  ['Beam, no section', beam.BeamSettings, withDesign(useBeam, (d) => { d.section.shape = 'rect'; d.section.h = 0; })],
  ['Loads, none', beam.LoadSettings, withDesign(useBeam, (d) => { d.loads = []; })],
  ['Loads, one of each', beam.LoadSettings, withDesign(useBeam, (d) => {
    d.loads = [{ id: 1, kind: 'point', x: 1000, P: 1000 }, { id: 2, kind: 'dist', x0: 0, x1: 2000, w0: 1, w1: 2 }, { id: 3, kind: 'moment', x: 500, M: 10 }];
  })],
];

const bolt = (edit) => withDesign(useJoint, (d) => { d.kind = 'bolt'; edit(d.bolt, d); });
const pin = (edit) => withDesign(useJoint, (d) => { d.kind = 'pin'; edit(d.pin, d); });
const jointCases = () => [
  ['Joint, nut', joint.JointSettings, bolt(() => {})],
  ['Joint, tapped', joint.JointSettings, bolt((b) => { b.fastening = 'tapped'; })],
  ['Joint, custom thread, grade, seat and plate', joint.JointSettings, bolt((b) => {
    Object.assign(b, { thread: 'custom', grade: 'custom', head: 16, hole: 11 }); b.members[1].material = 'custom';
  })],
  ['Joint, pattern', joint.JointSettings, bolt((b) => { b.pattern.on = true; })],
  ['Joint, solid pin in double shear', joint.JointSettings, pin(() => {})],
  ['Joint, spring pin in single shear', joint.JointSettings, pin((p) => { p.kind = 'spring'; p.shear = 'single'; p.d = 10; })],
  ['Tightening, proof and nut factor', joint.TightenSettings, bolt(() => {})],
  ['Tightening, torque and coefficients', joint.TightenSettings, bolt((b) => { b.tighten.by = 'torque'; b.tighten.friction = 'coefficients'; })],
  ['Tightening, preload and a custom K', joint.TightenSettings, bolt((b) => { b.tighten.by = 'preload'; b.tighten.K = 0.21; b.tighten.scatter = 12; })],
  ['Loads, no pattern', joint.JointLoads, bolt(() => {})],
  ...['grid', 'circle', 'custom'].map((layout) => [`Loads, ${layout} pattern`, joint.JointLoads, bolt((b) => { b.pattern.on = true; b.pattern.layout = layout; })]),
  ['Loads, pin', joint.JointLoads, pin(() => {})],
];

const cfdCases = () => [
  ...['heat', 'drag'].map((physics) => [`CFD, ${physics}, no CAD`, CfdSettings, { part: null, plan: null, uploading: false, setup: { ...DEFAULT_SETUP, physics } }]),
  ['CFD, a part', CfdSettings, {
    part: { id: 'body', name: 'body.stl', triangles: 12, closed: true, bounds: { lo: [0, 0, 0], hi: [40, 20, 10] }, problems: [] },
    plan: null, uploading: false, planning: false, setup: { ...DEFAULT_SETUP, part: 'body' },
  }],
];

const feaCases = () => {
  const plate = { id: 'p', name: 'plate.step', solids: 1, size: [40, 20, 5], bounds: [[0, 0, 0], [40, 20, 5]], volume: 4000, area: 2200, problems: ['Two faces nearly touch'],
    mesh: { suggested: 2, min: 0.5, max: 40 }, faces: [{ id: 1, type: 'plane', normal: [0, 0, 1], area: 800, centre: [20, 10, 5], group: 'a' }] };
  const load = { faces: [1], vector: [0, 0, -5] }, setup = (...loads) => withDefaults({ part: 'p', supports: [{ faces: [1] }, {}], cases: [{ loads }, { name: 'Side' }] });
  return [
    ['Stress part, none', FeaPart, { part: null }], ['Stress part', FeaPart, { part: plate, setup: setup(load) }],
    ['Stress part, custom material', FeaPart, { part: plate, setup: withDefaults({ material: { name: 'Custom', E: 1000, yield: null } }) }],
    ['Supports, none', FeaSupports, {}], ['Supports, two', FeaSupports, { part: plate, setup: setup(load) }],
    ['Stress loads, none', FeaLoads, {}],
    ['Stress loads, each kind', FeaLoads, { part: plate, setup: setup(load, { ...load, by: 'normal', size: 5 }, { ...load, type: 'pressure', value: 1 }) }],
  ];
};

// every case rendered: [what, markup]
const renderAll = () => [[useThermal, thermalCases()], [useBeam, beamCases()], [useJoint, jointCases()], [usePart, cfdCases()], [useFea, feaCases()]]
  .flatMap(([store, list]) => list.map(([what, Component, patch]) => [what, render(Component, store, patch)]));

test('every Setup tab meets the standard in each state that changes its rows', () => {
  for (const [what, html] of renderAll()) {
    // (an unloaded beam's Loads tab is its Add button alone)
    assert.ok(standard(html, what).length > 0 || what === 'Loads, none', `${what}: no cards found`);
  }
});

test('the counter-checks catch what the standard forbids', () => {
  assert.equal(controls('<div class="field field--row"><label>Units</label><div class="seg" role="group"><button>A</button><button>B</button></div></div>'), 1);
  assert.equal(controls('<span class="ctl-wrap"><input type="number"/><span class="stepper"><button></button><button></button></span></span>'), 1);
  assert.throws(() => standard('<section class="card setting-group"><header><h3>Flow</h3></header><input type="number"/></section>', 'x'), /single control/);
  assert.throws(() => standard('<section class="card setting-group"><header><h3>X</h3></header><dl class="kv"></dl><input/><input/></section>', 'x'), /not last/);
  assert.throws(() => standard('<select></select>', 'x'), /native select/);
});

// ---- readouts reserved before a result ----

test('the heat sink Solver card has its readout rows before a result and keeps them when one arrives', () => {
  const design = withDesign(useThermal, (d) => { d.load.kind = 'step'; d.load.auto = true; }).design;
  const solve = (result) => ({ design, solve: { status: result ? 'done' : 'idle', result, error: null } });
  const result = { summary: { tauE: 120 }, stats: { unknowns: 12345, msSteady: 40, msTransient: 300, steps: 200 } };
  const [before] = cards(render(thermal.SolverSettings, useThermal, solve(null)));
  const [after] = cards(render(thermal.SolverSettings, useThermal, solve(result)));
  const labels = (card) => readouts(card.body).map(([k]) => k);
  assert.deepEqual(labels(before), ['Run length', 'Time constant τ = E / P', 'Unknowns', 'Steady solve', 'Transient']);
  assert.deepEqual(labels(after), labels(before));
  for (const [, v] of readouts(before.body)) assert.match(v, Ph);
  for (const [, v] of readouts(after.body)) assert.doesNotMatch(v, Ph);
});

test('readouts that cannot be worked out yet keep their rows as placeholders', () => {
  const section = cards(render(beam.BeamSettings, useBeam, beamCases()[2][2])).find((c) => c.title === 'Cross-section');
  assert.deepEqual(readouts(section.body).map(([k]) => k), ['Area, A', 'Second moment of area, I', 'Elastic section modulus, S']);
  for (const [, v] of readouts(section.body)) assert.match(v, Ph);

  // a bolt too short to reach through the plates does not solve: its grip is unknown, the rest is not
  const short = cards(render(joint.JointSettings, useJoint, bolt((b) => { b.length = 5; }))).find((c) => c.title === 'Bolt');
  const solved = cards(render(joint.JointSettings, useJoint, bolt(() => {}))).find((c) => c.title === 'Bolt');
  assert.deepEqual(readouts(short.body).map(([k]) => k), readouts(solved.body).map(([k]) => k));
  assert.deepEqual(readouts(solved.body).map(([k]) => k), ['Stress area', 'Proof load', 'Thread length', 'Head bearing diameter', 'Hole', 'Grip length']);
  assert.match(Object.fromEntries(readouts(short.body))['Grip length'], Ph);
  assert.equal(Object.fromEntries(readouts(solved.body))['Grip length'], '20.0 mm');
});

// ---- labels ----

test('labels are short, do not repeat their card, and the required factor has one name', () => {
  const rendered = renderAll(), all = rendered.map(([, html]) => html).join('');
  for (const long of ['Required factor of safety', 'Required safety factor', 'Plate friction coefficient', 'Highest source temperature', "Transverse load's direction", 'and its height above the joint']) {
    assert.ok(!all.includes(long.replace("'", '&#x27;')) && !all.includes(long), long);
  }
  for (const html of [render(beam.BeamSettings, useBeam, beamCases()[0][2]), render(joint.JointLoads, useJoint, bolt(() => {})), render(joint.JointLoads, useJoint, pin(() => {}))]) {
    assert.match(html, />Min\. factor of safety<\/label>/);
  }
  for (const [what, html] of rendered) {
    for (const { title, body } of cards(html)) {
      for (const [, label] of body.matchAll(/class="field__label"[^>]*>([^<]*)</g)) assert.notEqual(label, title, `${what}: ${title} has a row of its own name`);
    }
  }
  assert.match(render(beam.BeamSettings, useBeam, beamCases()[0][2]), /<h3>Material<\/h3>.*?>Grade<\/label>/);
});

// ---- the repeated groups ----

test('Beam loads: Remove in each header, never disabled (an unloaded beam is a design), no tag, Add after the last', () => {
  const html = render(beam.LoadSettings, useBeam, beamCases()[4][2]), list = cards(html).filter((c) => /^Load \d$/.test(c.title));
  assert.deepEqual(list.map((c) => c.title), ['Load 1', 'Load 2', 'Load 3']);
  for (const [i, { head, body }] of list.entries()) {
    assert.doesNotMatch(head, /setting-group__tag/);
    assert.match(head, new RegExp(`class="setting-group__actions"><button[^>]*class="btn btn--icon btn--ghost"[^>]*aria-label="Remove load ${i + 1}"[^>]*>.*</button></div></header>$`));
    assert.doesNotMatch(button(head, `Remove load ${i + 1}`), /disabled/);
    assert.ok(body.startsWith('<div class="seg"'), 'the kind first');
  }
  assert.doesNotMatch(button(render(beam.LoadSettings, useBeam, withDesign(useBeam, () => {})), 'Remove load 1'), /disabled/);
  assert.match(html, /<h3>Load 3<\/h3>.*?<\/section><button type="button" class="btn setting-add"><svg[^>]*>.*?<\/svg>Add load<\/button>/);
  assert.match(render(beam.LoadSettings, useBeam, beamCases()[3][2]), /^<button type="button" class="btn setting-add">.*Add load<\/button>/);
  assert.doesNotMatch(html, /load-kind|settings-drawer__foot|Add a load/);
});

test('heat sources: Remove disabled at one source, a Name row first, Add after the last', () => {
  const one = render(thermal.LoadSettings, useThermal, thermalCases()[4][2]), two = render(thermal.LoadSettings, useThermal, thermalCases()[5][2]);
  assert.match(button(one, 'Remove source 1'), /class="btn btn--icon btn--ghost".*disabled=""/);
  for (const n of [1, 2]) assert.doesNotMatch(button(two, `Remove source ${n}`), /disabled/);
  for (const { title, head, body } of cards(two).filter((c) => c.title.startsWith('Source'))) {
    assert.match(head, /class="setting-group__tag">[\d.]+ W\/cm²<\/span><div class="setting-group__actions">/, title);
    assert.match(body, /^<div class="field field--row"><label class="field__label"[^>]*>Name<\/label>/, title);
  }
  assert.match(two, /<h3>Source 2<\/h3>.*?<\/section><button type="button" class="btn setting-add">.*?Add source<\/button><section/);
  assert.doesNotMatch(two.match(/<button[^>]*setting-add[^>]*>/)[0], /disabled/);
  assert.doesNotMatch(two, /source-name|settings-drawer__foot/);
});

test('Fasteners plates: tags, move and remove buttons, readouts with Young’s modulus, Add plate', () => {
  const plates = (html) => cards(html).filter((c) => /plate/i.test(c.title) && c.title !== 'Bolt');
  const nut = bolt((b) => { b.members = [b.members[0], { ...b.members[0], t: 6 }, { ...b.members[0], material: 'al6061', t: 8 }]; });
  const html = render(joint.JointSettings, useJoint, nut), list = plates(html);
  assert.deepEqual(list.map((c) => c.title), ['Plate 1', 'Plate 2', 'Plate 3']);
  assert.deepEqual(list.map((c) => c.head.match(/setting-group__tag">([^<]*)</)?.[1]), ['Head', undefined, 'Nut']);
  for (const [i, { head, body }] of list.entries()) {
    const n = i + 1;
    // up, down, then Remove last on the right
    assert.match(head, new RegExp(`setting-group__actions"><button[^>]*aria-label="Move plate ${n} up"[^>]*>.*?<button[^>]*aria-label="Move plate ${n} down"[^>]*>.*?<button[^>]*aria-label="Remove plate ${n}"[^>]*>.*</button></div></header>$`));
    for (const label of [`Move plate ${n} up`, `Move plate ${n} down`, `Remove plate ${n}`]) assert.match(button(head, label), /btn--ghost/);
    assert.equal(/disabled/.test(button(head, `Move plate ${n} up`)), i === 0);
    assert.equal(/disabled/.test(button(head, `Move plate ${n} down`)), i === 2);
    assert.doesNotMatch(button(head, `Remove plate ${n}`), /disabled/);
    assert.match(body, /^<div class="field field--row"><label[^>]*>Thickness<\/label>.*?>Material<\/label>/);
    assert.deepEqual(readouts(body).map(([k]) => k), ["Young&#x27;s modulus", 'Yield strength', 'Tensile strength']);
  }
  assert.deepEqual(readouts(list[0].body).map(([, v]) => v), ['200 GPa', '250 MPa', '400 MPa']);
  assert.equal(readouts(list[2].body)[0][1], '68.9 GPa');
  assert.match(html, /<h3>Plate 3<\/h3>.*?<\/section><button type="button" class="btn setting-add">.*?Add plate<\/button>/);
  assert.doesNotMatch(html.match(/<button[^>]*setting-add[^>]*>/)[0], /disabled/);
  assert.ok(!/load-kind|settings-drawer__foot|>under the head<|Add a plate/.test(html), 'the old plate row, tag or button');

  // tapped: the last card is the tapped plate, with no tag and no move buttons, and the thread engaged; nothing
  // moves past it
  const tapped = render(joint.JointSettings, useJoint, bolt((b) => { b.fastening = 'tapped'; b.members = [b.members[0], { ...b.members[0], t: 6 }, { ...b.members[0], t: 20 }]; }));
  const [p1, p2, last] = plates(tapped);
  assert.deepEqual([p1.title, p2.title, last.title], ['Plate 1', 'Plate 2', 'Tapped plate']);
  assert.deepEqual([p1, p2, last].map((c) => c.head.match(/setting-group__tag">([^<]*)</)?.[1]), ['Head', undefined, undefined]);
  assert.match(button(p2.head, 'Move plate 2 down'), /disabled=""/);
  assert.doesNotMatch(button(p2.head, 'Move plate 2 up'), /disabled/);
  assert.doesNotMatch(last.head, /Move/);
  assert.match(last.head, /aria-label="Remove tapped plate"/);
  assert.deepEqual(readouts(last.body), [["Young&#x27;s modulus", '200 GPa'], ['Yield strength', '250 MPa'], ['Tensile strength', '400 MPa'], ['Thread engaged', '19.0 mm']]);
  for (const c of [p1, p2]) assert.doesNotMatch(c.body, /Thread engaged/);
  // the fastening is the Bolt card's first row, and no card of its own
  assert.match(tapped, /<h3>Bolt<\/h3><\/header><div class="seg" role="group" aria-label="Fastened by">/);
  assert.doesNotMatch(tapped, /<h3>Fastened by<\/h3>/);

  // two plates on a nut: they swap but neither goes; a custom material's rows replace its readouts
  const two = render(joint.JointSettings, useJoint, bolt((b) => { b.members[1].material = 'custom'; }));
  const [a, b] = plates(two);
  for (const [head, label, off] of [[a.head, 'Move plate 1 up', true], [a.head, 'Move plate 1 down', false], [b.head, 'Move plate 2 up', false],
    [b.head, 'Move plate 2 down', true], [a.head, 'Remove plate 1', true], [b.head, 'Remove plate 2', true]]) {
    assert.equal(/disabled=""/.test(button(head, label)), off, label);
  }
  assert.equal(readouts(b.body).length, 0);
  assert.doesNotMatch(b.body, /<dl/);
  assert.match(b.body, />Young&#x27;s modulus<\/label>.*>Yield strength<\/label>.*>Tensile strength<\/label>/);

  // at the most plates, Add is disabled, not hidden
  const full = render(joint.JointSettings, useJoint, bolt((b) => { b.members = Array.from({ length: MAX_PLATES }, () => ({ ...b.members[0], t: 2 })); }));
  assert.match(full.match(/<button[^>]*setting-add[^>]*>/)[0], /disabled=""/);
});

test('the Fasteners store moves a clamped plate one place and never past the tapped plate', (t) => {
  const { load, movePlate } = useJoint.getState(), design = () => useJoint.getState().design;
  t.after(() => useJoint.getState().reset());
  const members = [{ material: 'a36', t: 1 }, { material: 'a36', t: 2 }, { material: 'al6061', t: 3 }];
  const ts = () => design().bolt.members.map((m) => m.t);
  load(withDesign(useJoint, (d) => { d.bolt.members = members; }).design);
  movePlate(0, 1);
  assert.deepEqual(ts(), [2, 1, 3]);
  movePlate(2, -1);
  assert.deepEqual(ts(), [2, 3, 1]);
  for (const [i, dir] of [[0, -1], [2, 1], [1, 2], [5, -1]]) movePlate(i, dir);
  assert.deepEqual(ts(), [2, 3, 1]);

  load(withDesign(useJoint, (d) => { d.bolt.fastening = 'tapped'; d.bolt.members = members; }).design);
  movePlate(1, 1); movePlate(2, -1);
  assert.deepEqual(ts(), [1, 2, 3]);
  movePlate(1, -1);
  assert.deepEqual(ts(), [2, 1, 3]);
});

// ---- the folds ----

test('lone controls joined the cards they belong with', () => {
  const titles = (html) => cards(html).map((c) => c.title);
  assert.deepEqual(titles(render(thermal.SinkSettings, useThermal, thermalCases()[0][2])), ['Base', 'Fins']);
  assert.deepEqual(titles(render(thermal.SinkSettings, useThermal, thermalCases()[2][2])), ['Base', 'Pins']);
  assert.deepEqual(titles(render(thermal.LoadSettings, useThermal, thermalCases()[5][2])), ['Source 1', 'Source 2', 'All sources']);
  assert.deepEqual(titles(render(thermal.CoolantSettings, useThermal, thermalCases()[6][2])), ['Fluid', 'Flow', 'Duct']);
  assert.deepEqual(titles(render(thermal.SolverSettings, useThermal, thermalCases()[10][2])), ['Solver']);
  assert.deepEqual(titles(render(beam.BeamSettings, useBeam, beamCases()[0][2])), ['Units', 'Support conditions', 'Cross-section', 'Material', 'Design criteria']);
  assert.deepEqual(titles(render(joint.JointSettings, useJoint, bolt(() => {}))), ['Units', 'Bolt', 'Plate 1', 'Plate 2']);
  assert.deepEqual(titles(render(joint.JointSettings, useJoint, pin(() => {}))), ['Units', 'Pin', 'Tongue', 'Each ear']);
  assert.deepEqual(titles(render(joint.JointLoads, useJoint, bolt(() => {}))), ['Loads']);
  assert.deepEqual(titles(render(joint.JointLoads, useJoint, bolt((b) => { b.pattern.on = true; }))), ['Loads', 'Bolt pattern']);
  assert.deepEqual(titles(render(joint.JointLoads, useJoint, pin(() => {}))), ['Load']);
  assert.deepEqual(titles(render(CfdSettings, usePart, cfdCases()[0][2])), ['Physics', 'Geometry', 'Orientation', 'Duct', 'Mesh']);

  // the former choices further down a card are picker rows now
  assert.match(render(thermal.SinkSettings, useThermal, thermalCases()[0][2]), />Type<\/label><span class="ctl-wrap ctl-wrap--select picker">.*>Layout<\/label><span class="ctl-wrap ctl-wrap--select picker">/);
  assert.match(render(thermal.CoolantSettings, useThermal, thermalCases()[6][2]), />Inlet regime<\/label>.*<h3>Duct<\/h3>.*>Outlet<\/label><span class="ctl-wrap ctl-wrap--select picker">/);
  assert.match(render(joint.JointSettings, useJoint, pin(() => {})), />Shear<\/label><span class="ctl-wrap ctl-wrap--select picker">/);
  assert.match(render(CfdSettings, usePart, cfdCases()[0][2]), />Flow axis<\/label><span class="ctl-wrap ctl-wrap--select picker">.*role="option" aria-selected="false" aria-disabled="true"/);
});
