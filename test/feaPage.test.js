// The Stress page without a browser: face names and matches, the set-up and what it still lacks, the store against a
// made-up server, the numbers and their reasons, and the page's markup.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Use Vite's JSX transform so Node can import the same components as the app. The palette needs a document.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  export async function load(url, context, nextLoad) {
    if (url.endsWith('/src/hooks/useTheme.js')) return { format: 'module', shortCircuit: true,
      source: "export const usePalette = () => ({ fs: { caption: 11 }, accent: '#abc', 't-fluid': '#00f', 't-peak': '#f00' }); export const useThemePreference = () => ['dark', () => {}];" };
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const stored = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) } });

const { facesText, faceGroups, faceName, inGroup, loadArrows, sameRadius } = await import('../src/lib/fea/faces.js');
const { DEFAULT_SETUP, forceVector, materialKey, meshEstimate, missing, newLoad, OFFERED, sameStudy, toRequest, withDefaults } = await import('../src/lib/fea/setup.js');
const { MATERIALS } = await import('../src/lib/fea/materials.js');
const { packSurface } = await import('../src/lib/fea/surface.js');
const { splitFaces } = await import('../src/lib/view3d/layers/part.js');
const { checkRows, deflectionFactor, factorNote, factorText, jobText, peakState } = await import('../src/features/fea/format.js');
const { FeaPage, FeaStatus, RestoreStudy } = await import('../src/features/fea/FeaPage.jsx');
const { FeaCases, FeaNumbers } = await import('../src/features/fea/FeaResults.jsx');
const { FacePanel, ResultPanel } = await import('../src/features/fea/FeaPanel.jsx');
const { Navbar } = await import('../src/components/layout/Navbar.jsx');
const { currentPage, pagesFor } = await import('../src/lib/route.js');
const { useAuth } = await import('../src/state/auth.js');
const { KINDS } = await import('../src/state/kinds.js');
const { adopt, useProjects } = await import('../src/state/projects.js');
const fea = await import('../src/state/fea.js');
const { useFea } = fea;

// A plate, 40 × 20 × 5 mm: its top and bottom, a wall, two holes and a fillet.
const cylinder = (id, axis, radius, area, bounds, concave = true) => ({ id, type: 'cylinder', axis, radius, concave, area, bounds,
  centre: bounds[0].map((v, i) => (v + bounds[1][i]) / 2), group: `${radius} ${axis} ${concave}` });
const plane = (id, normal, centre, area) => ({ id, type: 'plane', normal, centre, area, group: `plane ${normal}`, bounds: [[0, 0, 0], [40, 20, 5]] });
const part = { id: 'p1', name: 'plate.step', solids: 1, size: [40, 20, 5], bounds: [[0, 0, 0], [40, 20, 5]], volume: 3900, area: 2200, problems: [],
  mesh: { suggested: 2, min: 0.5, max: 40 }, faces: [
    plane(1, [0, 0, 1], [20, 10, 5], 770), plane(2, [0, 0, -1], [20, 10, 0], 770), plane(3, [1, 0, 0], [40, 10, 2.5], 100),
    cylinder(4, [0, 0, 1], 2, 2 * Math.PI * 2 * 5, [[8, 8, 0], [12, 12, 5]]), cylinder(5, [0, 0, 1], 2, 2 * Math.PI * 2 * 5, [[28, 8, 0], [32, 12, 5]]),
    cylinder(6, [0, 1, 0], 3, Math.PI / 2 * 3 * 20, [[0, 0, 0], [3, 20, 3]])] };
const study = (load = {}, more = {}) => withDefaults({ part: 'p1', mesh: { size: 2, check: true }, supports: [{ faces: [4, 5] }],
  cases: [{ name: 'Pull', loads: [{ ...newLoad([3]), vector: [100, 0, 0], ...load }] }], ...more });
const peak = (stress, more = {}) => ({ stress, at: [1, 1, 1], faceId: 6, settled: true, climbing: false, sharpCorner: false, nearSupport: false, coarseStress: stress / 1.02, ...more });
const solved = (peaks, more = {}) => ({ name: 'Pull', movement: 0.02, peak: peaks[0], peaks, governing: 0, factor: 276 / peaks[0].stress, notes: ['A note.'], ...more });
const done = (cases, more = {}) => ({ id: 'j1', status: 'done', stage: '', position: null, seconds: 9, error: null, surface: true, part: { id: 'p1', name: part.name },
  setup: toRequest(study(), part), result: { mesh: { size: 1.33, elements: 12_000, nodes: 21_000 }, solver: 'direct', seconds: 9, memoryGB: 0.5, checked: true, mass: 10.5, notes: [], cases }, ...more });

test('faces are named by what they are, with a part of a cylinder a fillet and not a hole', () => {
  assert.deepEqual(part.faces.map(faceName), ['Plane, facing Z', 'Plane, facing −Z', 'Plane, facing X', 'Hole Ø4, along Z', 'Hole Ø4, along Z', 'Fillet R3, along Y']);
  assert.equal(faceName({ ...part.faces[3], concave: false }), 'Boss Ø4, along Z');
  assert.equal(faceName({ type: 'other' }), 'Curved face');
  assert.deepEqual(faceGroups(part.faces).find(({ ids }) => ids.length === 2), { name: '2 × Hole Ø4, along Z', ids: [4, 5] });
  assert.equal(facesText(part, [4, 5]), '2 × Hole Ø4, along Z');
  assert.equal(facesText(part, [1, 4]), '2 faces');
  assert.equal(facesText(part, []), null);
});

test('matching takes the face\'s group; same radius takes any direction but no fillet', () => {
  const across = cylinder(7, [0, 1, 0], 2, 2 * Math.PI * 2 * 20, [[0, 0, 0], [4, 20, 4]]), faces = [...part.faces, across];
  assert.deepEqual(inGroup(faces, faces[3]), [4, 5]);
  assert.deepEqual(sameRadius(faces, faces[3]), [4, 5, 7]);
  assert.deepEqual(sameRadius(faces, faces[0]), []);
});

test('a force into a face is against its normal, along an axis follows it, and has no vector where faces disagree', () => {
  const load = { ...newLoad(), by: 'normal', size: 50 };
  assert.deepEqual(forceVector(load, [part.faces[2]]), [-50, 0, 0]);
  assert.equal(forceVector(load, [part.faces[0], part.faces[1]]), null);
  assert.deepEqual(forceVector({ ...load, by: 'axis' }, [part.faces[3], part.faces[4]]), [0, 0, 50]);
  assert.equal(forceVector({ ...load, by: 'axis' }, [part.faces[0]]), null);
  // an arrow meets the face it pushes and leaves the one it pulls
  const arrows = (l) => loadArrows(part, [l], forceVector);
  assert.equal(arrows({ ...load, faces: [3] })[0].pulls, false);
  assert.equal(arrows({ ...newLoad([3]), vector: [9, 0, 0] })[0].pulls, true);
  assert.equal(arrows({ ...newLoad([3]) }).length, 0);
  assert.equal(arrows({ ...newLoad([4]), type: 'pressure', value: 1 }).length, 4);
});

test('the first thing missing is named in a few words, and nothing once it can run', () => {
  const cases = [
    [DEFAULT_SETUP, null, 'No STEP part'], [study(), { ...part, solids: 2 }, '2 solids in the part, needs one'],
    [study({}, { supports: [{ faces: [] }] }), part, 'Nothing held yet'],
    [study({}, { supports: [{ faces: [4] }, { name: 'Pin', faces: [] }] }), part, 'Pin has no faces'],
    [study({ faces: [] }), part, 'Nothing loaded yet'], [study({ vector: [0, 0, 0] }), part, 'Load 1 is zero'],
    [study({ faces: [4] }), part, 'Load 1 is on a held face'], [study({ faces: [1, 2], by: 'normal', size: 5 }), part, 'Load 1 has no one direction'],
    [study({ type: 'pressure' }), part, 'Load 1 is zero'], [study({}, { mesh: { size: 0.1 } }), part, 'Mesh finer than 0.5 mm'],
    [study({}, { cases: [{ name: 'A', loads: [{ faces: [3], vector: [1, 0, 0] }] }, { name: 'B', loads: [{}] }] }), part, 'B: nothing loaded yet'],
    [study(), part, null],
  ];
  for (const [setup, on, text] of cases) assert.equal(missing(setup, on), text);
});

test('the request holds the server\'s fields alone, and a job is the page\'s study whatever its names', () => {
  const setup = study({ by: 'normal', size: 80 }), request = toRequest(setup, part);
  assert.deepEqual(request, { part: 'p1', material: MATERIALS.al6061, mesh: { size: 2, check: true }, supports: [{ name: 'Support 1', faces: [4, 5] }],
    cases: [{ name: 'Pull', loads: [{ name: 'Load 1', faces: [3], type: 'force', vector: [-80, 0, 0] }] }] });
  const renamed = structuredClone(request);
  renamed.supports[0].name = 'Bolts (2)';
  assert.equal(sameStudy(renamed, setup, part), true);
  renamed.cases[0].loads[0].vector[0] = -81;
  assert.equal(sameStudy(renamed, setup, part), false);
  assert.equal(sameStudy(request, setup, { ...part, id: 'p1' }), true);
  assert.equal(sameStudy({ ...request, part: 'other' }, setup, part), false);
});

test('materials: every one offered exists, and values off the list are custom', () => {
  for (const key of OFFERED) assert.equal(materialKey(MATERIALS[key]), key);
  assert.equal(materialKey({ ...MATERIALS.a36, yield: 251 }), 'custom');
});

test('a finer mesh is more elements across the wall, more of them and longer', () => {
  const coarse = meshEstimate(part, 2, true), fine = meshEstimate(part, 1, true);
  assert.ok(fine.elements > coarse.elements && fine.across > coarse.across && fine.seconds > coarse.seconds);
  assert.ok(meshEstimate(part, 2, false).elements < coarse.elements);
  assert.equal(meshEstimate(null, 2, true), null);
});

test('corners split between faces, not inside one, and edges lie where two faces meet', () => {
  // two triangles of face 1 and one of face 2 folded off the side 1–2
  const { source, index, faces, edges } = splitFaces({ positions: new Float32Array(15), triangles: [0, 1, 2, 0, 2, 3, 2, 1, 4], faceIds: [1, 1, 2] });
  assert.deepEqual([...source], [0, 1, 2, 3, 2, 1, 4]);
  assert.deepEqual([...index], [0, 1, 2, 0, 2, 3, 4, 5, 6]);
  assert.deepEqual([...faces], [1, 1, 1, 1, 2, 2, 2]);
  assert.deepEqual([...edges], [2, 1]);
});

test('a peak says why it is not to be believed, and the factor what it is on or why there is none', () => {
  assert.deepEqual(peakState(peak(5), true), { state: 'good', label: 'Settled' });
  assert.equal(peakState(peak(5, { nearSupport: true }), true).label, 'At a support');
  assert.equal(peakState(peak(5, { sharpCorner: true }), true).label, 'Sharp inside corner');
  assert.equal(peakState(peak(5, { settled: false, climbing: true }), true).label, 'Still climbing');
  assert.equal(peakState(peak(5), false).label, 'Not checked');
  assert.equal(factorNote(solved([peak(90)]), true, 276), 'On the peak');
  assert.equal(factorNote(solved([peak(200, { nearSupport: true }), peak(90)], { governing: 1, factor: 3.07 }), true, 276), 'On 90.0 MPa, not the peak');
  const none = (peaks, checked = true, limit = 276) => factorNote(solved(peaks, { governing: null, factor: null }), checked, limit);
  assert.equal(none([peak(90, { settled: false })]), 'Peak not settled');
  assert.equal(none([peak(90, { sharpCorner: true })]), 'Only corner or support peaks');
  assert.equal(none([peak(90)], false), 'Finer mesh not run');
  assert.equal(none([peak(90)], true, null), 'No yield strength');
  assert.deepEqual(checkRows(done([]).result, solved([peak(102, { coarseStress: 100 })]), part).slice(0, 2),
    [{ label: 'Peak face', value: 'Face 6 · Fillet R3, along Y' }, { label: 'Finer mesh', value: '+2.0%', state: 'good' }]);
});

test('the deflection is exaggerated by a round number, and never shrunk', () => {
  assert.equal(deflectionFactor(0.02, 45), 100);
  assert.equal(deflectionFactor(0.33, 108), 10);
  assert.equal(deflectionFactor(10, 45), 1);
  assert.equal(deflectionFactor(0, 45), 1);
});

test('a factor of safety is shown to two figures from 10 up and to a tenth below, and never rounds up to 1', () => {
  assert.deepEqual([35.68, 276, 12.4, 9.96, 9.94, 3.07, 1.04, 1, 0.96, 0.5, 0].map(factorText), ['36', '280', '12', '10', '9.9', '3.1', '1.0', '1.0', '0.9', '0.5', '0.0']);
  // from 10 up it is the factor that is rounded, not its tenths: never more than the server's number to the figure
  assert.deepEqual([12.46, 104.96, 10.04, 99.5].map(factorText), ['12', '100', '10', '100']);
  assert.deepEqual([null, NaN, Infinity].map(factorText), [null, null, null]);
  const setup = study(), step = solved([peak(100)], { factor: 35.68 }), job = done([step, { ...step, name: 'Push' }]);
  assert.match(text(render(FeaNumbers, { part, setup, job })), /Factor of safety A note\. 36 /);
  assert.match(text(render(FeaCases, { part, setup, job })), / 36 .* 36 /);
});

test('a job\'s line: the server\'s words while it waits, its stage and time while it runs, its reason if it failed', () => {
  assert.equal(jobText({ status: 'queued', stage: 'Waiting for the job ahead' }).text, 'Waiting for the job ahead');
  const running = jobText({ status: 'running', stage: 'Solving load case 1 of 2, mesh 2 of 2', seconds: 75.4 });
  assert.deepEqual([running.stage, running.time, running.text], ['Case 1/2, mesh 2/2', '1:15', 'Solving load case 1 of 2, mesh 2 of 2, 1:15']);
  assert.deepEqual(jobText({ status: 'failed', error: 'No room.' }), { text: 'No room.', failed: true });
  assert.equal(jobText({ status: 'cancelled' }), null);
});

// Zustand's static render uses the initial snapshot.
function render(Component, patch) {
  const initial = useFea.getInitialState(), before = { ...initial };
  Object.assign(initial, patch);
  try { return renderToStaticMarkup(createElement(Component)); } finally { Object.assign(initial, before); }
}
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('before a part the page has its whole frame, says what is missing and offers a file or the sample', () => {
  const html = render(FeaPage, {});
  for (const id of ['fea-results', 'fea-cases']) assert.ok(html.includes(`id="${id}"`));
  assert.match(html, />No STEP part</);
  assert.match(html, /Open STEP<\/button><button[^>]*>Sample part</);
  assert.match(html, /<button[^>]*disabled=""[^>]*title="No STEP part"[^>]*>.*?Run<\/button>/);
  assert.match(html, /class="tile span-12 tile--flush is-empty"/);
});

test('the status is the job\'s while it runs, then the missing thing, then a failure', () => {
  const setup = study(), at = (job, more) => text(render(FeaStatus, { part, setup, job, ...more }));
  assert.match(at({ id: 'j', status: 'running', stage: 'Meshing, mesh 1 of 2', seconds: 3, setup: toRequest(setup, part) }), /Meshing, mesh 1\/2 0:03/);
  assert.match(at({ status: 'failed', error: 'The solve ran out of memory.' }), /ran out of memory/);
  assert.match(at({ status: 'failed', error: 'x' }, { setup: study({ faces: [] }) }), /Nothing loaded yet/);
  assert.equal(at(null), '');
});

test('the numbers show a factor only when the server gave one, and why there is none', () => {
  const setup = study(), numbers = (step) => text(render(FeaNumbers, { part, setup, job: done([step]) }));
  assert.match(numbers(solved([peak(100)])), /Factor of safety A note\. 2\.8 On the peak/);
  const without = numbers(solved([peak(100, { settled: false })], { governing: null, factor: null }));
  assert.match(without, /Factor of safety A note\. – Peak not settled/);
  assert.match(without, /Settled stress –/);
  // the cross marks a factor under 1, not a missing one
  const cross = (factor) => render(FeaNumbers, { part, setup, job: done([solved([peak(100)], { factor })]) }).includes('status--crit');
  assert.deepEqual([0.9, 1.2, null].map(cross), [true, false, false]);
  // an edited set-up holds the old numbers, dimmed
  assert.match(render(FeaNumbers, { part, setup: study({ vector: [5, 0, 0] }), job: done([solved([peak(100)])]) }), /class="tile span-12 is-held key-numbers cfd-numbers"/);
  assert.equal(fea.resultOf({ job: done([solved([peak(100)])]), setup: study({ vector: [5, 0, 0] }), part, caseIndex: 0 }).state, 'held');
  const table = render(FeaCases, { part, setup, job: done([solved([peak(100, { settled: false, climbing: true })], { governing: null, factor: null })]) });
  assert.match(text(table), /100 MPa Still climbing –/);
});

test('the panels: a face picked can be matched, held or loaded; a result has its scale, its factor and its layers', () => {
  const picked = render(FacePanel, { part, setup: study(), selection: [4], picked: 4 });
  assert.match(picked, /Face 4 · Hole Ø4, along Z/);
  assert.match(picked, /<button[^>]*class="btn btn--sm cfd-layers__toggle"(?! disabled)[^>]*>Matching 2</);
  assert.match(render(FacePanel, { part, setup: study(), selection: [4], picked: 4, target: { kind: 'support', index: 0 } }), />Support 1<\/button>/);
  const surface = { positions: [0, 0, 0], triangles: [], faceIds: [], stress: new Float32Array([1, 300]), displacement: [] };
  const result = render(ResultPanel, { part, setup: study(), view: 'result', job: done([solved([peak(300)])]), field: { key: 'j1/0', index: 0, surface } });
  assert.match(result, /aria-label="von Mises stress, MPa: 1\.0 to 300\.0"/);
  assert.match(result, /Deflection ×100/);
  assert.match(result, /linear-gradient\(90deg, transparent 9\d\.\d+%/);
  assert.match(result, /Over yield, 276 MPa/);
});

test('only the server on this machine has the page', (t) => {
  const before = useAuth.getState().mode;
  t.after(() => { useAuth.setState({ mode: before }); delete globalThis.window; });
  globalThis.window = { location: { pathname: '/fea' } };
  assert.equal(currentPage(), 'fea');
  assert.ok(renderToStaticMarkup(createElement(Navbar, { page: 'fea' })).includes('href="/fea"'));
  useAuth.setState({ mode: 'hosted' });
  assert.equal(currentPage(), 'thermal');
  assert.ok(!pagesFor('hosted').some((p) => p.value === 'fea'));
});

test('the store: a part, faces picked and used, a run watched to its result, an edit, a cancel and a save', async (t) => {
  const surface = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2], faceIds: [1], stress: [1, 2, 3], displacement: new Float32Array(9) };
  const jobs = {}, posted = [], calls = [];
  let status = 'done';
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const path = String(url).replace('/api/fea', ''), method = options.method ?? 'GET';
    calls.push(`${method} ${path}`);
    if (path.startsWith('file:')) return new Response('ISO-10303-21;');
    if (path.startsWith('/parts') && path.endsWith('/surface')) return new Response(packSurface(surface));
    if (path.startsWith('/parts')) return Response.json(part);
    if (path === '/jobs') {
      const { setup } = JSON.parse(options.body), id = `j${posted.push(setup)}`;
      return Response.json(jobs[id] = { ...done([solved([peak(100)])]), id, setup, status: 'queued', stage: 'Starting', result: null, surface: false });
    }
    if (/\/surface\?case=0$/.test(path)) return new Response(packSurface(surface, true));
    const [, id, action] = path.match(/^\/jobs\/(j\d)\/?(\w*)$/) ?? [];
    if (action === 'cancel') return Response.json({ ...jobs[id], status: 'cancelled' });
    if (id) return Response.json(status === 'done' ? { ...done([solved([peak(100)])]), id, setup: jobs[id].setup } : { ...jobs[id], status });
    return Response.json({ error: 'No such thing.' }, { status: 404 });
  });
  const state = useFea.getState, until = async (ready) => { for (let i = 0; i < 300 && !ready(state()); i++) await sleep(10); assert.ok(ready(state())); };

  fea.openFile({ name: 'part.stl' });
  assert.equal(state().partError, 'Not a STEP file.');
  await fea.loadSample();
  assert.equal(state().part.id, 'p1');
  assert.equal(state().setup.mesh.size, 2);
  assert.equal(JSON.parse(stored.get('analysis-fea-setup')).part, 'p1');

  fea.pickFace(4);
  fea.pickAll(fea.matching(state()));
  assert.deepEqual(state().selection, [4, 5]);
  assert.equal(fea.use('support'), 0);
  assert.deepEqual([state().setup.supports[0].faces, state().selection], [[4, 5], []]);
  fea.pickFace(3);
  assert.equal(fea.use('load'), 0);
  assert.equal(state().setup.cases[0].loads[0].by, 'normal');
  fea.setLoad(0, { size: 100 });
  // the vector is kept with the set-up, for whoever reads the saved study
  assert.deepEqual(state().setup.cases[0].loads[0].vector, [-100, 0, 0]);
  // a card's own picking writes through, and a second click takes a face off
  fea.setTarget({ kind: 'support', index: 0 });
  fea.pickFace(5);
  assert.deepEqual(state().setup.supports[0].faces, [4]);
  fea.pickFace(5);
  fea.setTarget(null);

  await fea.run();
  assert.deepEqual(posted[0].cases[0].loads[0].vector, [-100, 0, 0]);
  await until((s) => s.view === 'result' && s.field);
  assert.equal(fea.resultOf(state()).state, undefined);
  assert.deepEqual(KINDS.fea.results(), { stress: 100, factor: 2.76, movement: 0.02 });
  assert.equal(KINDS.fea.headline(KINDS.fea.results()), 'Peak 100.0 MPa · Factor of safety 2.8');
  // a case with no factor leaves the headline without one
  const whole = state().job, lacking = solved([peak(100, { settled: false })], { governing: null, factor: null });
  useFea.setState({ job: { ...whole, result: { ...whole.result, cases: [...whole.result.cases, lacking] } } });
  assert.equal(KINDS.fea.results().factor, null);
  assert.equal(KINDS.fea.headline(KINDS.fea.results()), 'Peak 100.0 MPa');
  useFea.setState({ job: whole });

  fea.setLoad(0, { size: 120 });
  assert.deepEqual([state().view, fea.resultOf(state()).state, KINDS.fea.results()], ['setup', 'held', null]);
  // a cancelled run gives back the result before it
  status = 'running';
  await fea.run();
  assert.equal(state().job.id, 'j2');
  await fea.cancel();
  assert.equal(state().job.id, 'j1');

  // a saved study opens with the newest run that finished
  status = 'done';
  await KINDS.fea.load(structuredClone(toRequest(study(), part)), { id: 'c1', runs: [{ id: 'j2', status: 'cancelled' }, { id: 'j1', status: 'done' }] });
  assert.ok(calls.includes('GET /jobs/j1'));
  await until((s) => s.job?.id === 'j1' && s.view === 'setup' || s.view === 'result');
  await fea.resetSetup();
  assert.equal(JSON.stringify(state().setup), KINDS.fea.blank);
  assert.equal(useProjects.getState().open.fea, undefined);
});

test('a link to a run puts the page\'s unsaved study aside, one click from back, and asks nothing when there is none', async (t) => {
  const linked = toRequest(study({ vector: [7, 0, 0] }), part), calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const path = String(url).replace('/api/fea', '');
    calls.push(path);
    if (path.startsWith('/parts') && path.endsWith('/surface')) return new Response(packSurface({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2], faceIds: [1], stress: [1, 2, 3], displacement: new Float32Array(9) }));
    if (path.startsWith('/parts')) return Response.json(part);
    if (/\/surface\?case=0$/.test(path)) return new Response(packSurface({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2], faceIds: [1], stress: [1, 2, 3], displacement: new Float32Array(9) }, true));
    if (path === '/jobs/jL') return Response.json({ ...done([solved([peak(100)])]), id: 'jL', setup: linked });
    return Response.json({ error: 'No such thing.' }, { status: 404 });
  });
  globalThis.window = { location: { pathname: '/fea', search: '?job=jL' }, history: { replaceState() {} } };
  globalThis.location = globalThis.window.location;
  t.after(() => { delete globalThis.window; delete globalThis.location; });
  const state = useFea.getState, until = async (ready) => { for (let i = 0; i < 300 && !ready(state()); i++) await sleep(10); assert.ok(ready(state())); };

  // a saved calculation, edited since: the link takes the page, the calculation and the edits wait
  await fea.resetSetup();
  await fea.loadSample();
  fea.pickFace(4);
  fea.use('support');
  const mine = structuredClone(state().setup);
  adopt('fea', { id: 'c1', name: 'Mine', version: 2, project: { id: 'pr', name: 'Brackets' }, saved: JSON.stringify(DEFAULT_SETUP) });
  assert.equal(render(RestoreStudy, {}).includes('Back to'), false);
  await fea.initFea();
  assert.deepEqual([state().setup.cases[0].loads[0].vector, useProjects.getState().open.fea], [[7, 0, 0], undefined]);
  assert.deepEqual([state().previous.setup, state().previous.calculation.id], [mine, 'c1']);
  assert.match(render(RestoreStudy, { previous: state().previous }), /<button[^>]*aria-label="Back to your unsaved study"/);
  await until((s) => s.view === 'result');

  await fea.restorePrevious();
  assert.deepEqual([state().setup, state().previous, state().job], [mine, null, null]);
  assert.equal(useProjects.getState().open.fea.id, 'c1');
  assert.equal(render(RestoreStudy, {}).includes('Back to'), false);

  // nothing to lose, nothing kept
  await fea.resetSetup();
  await fea.initFea();
  assert.equal(state().previous, null);
  assert.equal(state().setup.cases[0].loads[0].vector[0], 7);
  // and a study opened from Projects or started anew clears what was kept
  fea.setSupport(0, { faces: [4] });
  await fea.initFea();
  assert.equal(state().previous.setup.supports[0].faces[0], 4);
  await KINDS.fea.load(linked);
  assert.equal(state().previous, null);
});

// A server stood in with answers held back until a test lets them go.
function slowServer(t, { jobsById }) {
  const held = new Map(), surface = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2], faceIds: [1], stress: [1, 2, 3], displacement: new Float32Array(9) };
  const hold = (key) => { let release; held.set(key, new Promise((resolve) => { release = resolve; })); return release; };
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const path = String(url).replace('/api/fea', '');
    for (const [key, gate] of held) if (path.includes(key)) await gate;
    if (path.startsWith('file:')) return new Response('ISO-10303-21;');
    if (path.startsWith('/parts') && path.endsWith('/surface')) return new Response(packSurface(surface));
    if (path.startsWith('/parts')) return Response.json(part);
    if (path === '/jobs' && options.method === 'POST') return Response.json({ ...done([solved([peak(100)])]), id: 'jN', status: 'queued', result: null });
    const [, id, action] = path.match(/^\/jobs\/(\w+)\/?(\w*)/) ?? [];
    if (action === 'surface') return new Response(packSurface(surface, true));
    if (jobsById[id]) return Response.json(jobsById[id]);
    return Response.json({ error: 'No such thing.' }, { status: 404 });
  });
  return hold;
}
const settle = () => sleep(30);

test('the field on show is always the load case on show, whatever order the answers come in', async (t) => {
  const two = { ...done([solved([peak(100)]), { ...solved([peak(80)]), name: 'Push' }]), id: 'jT' };
  const hold = slowServer(t, { jobsById: { jT: two } });
  const state = useFea.getState;
  await fea.loadSetup(two.setup, { runs: [two] });
  await settle();
  assert.deepEqual([state().view, state().field?.key], ['result', 'jT/0']);
  const release = hold('jT/surface?case=1');
  fea.pickCase(1);
  fea.pickCase(0);
  await settle();
  assert.deepEqual([state().caseIndex, state().field?.key], [0, 'jT/0']);
  release();
  await settle();
  assert.deepEqual([state().caseIndex, state().field?.key, state().fieldLoading], [0, 'jT/0', false]);
  // and no case is under another's colours while its own is on the way
  const second = hold('jT/surface?case=1');
  fea.pickCase(1);
  assert.equal(state().field, null);
  second();
  await settle();
  assert.equal(state().field.key, 'jT/1');
});

test('a link whose run is gone leaves the page as it was, with the reason; one that answers late does not take a study opened since', async (t) => {
  const linked = { ...done([solved([peak(100)])]), id: 'jL', setup: toRequest(study({ vector: [7, 0, 0] }), part) };
  const hold = slowServer(t, { jobsById: { jL: linked } });
  globalThis.window = { location: { pathname: '/fea', search: '?job=jGone' }, history: { replaceState() {} } };
  globalThis.location = globalThis.window.location;
  t.after(() => { delete globalThis.window; delete globalThis.location; });
  const state = useFea.getState;
  await fea.resetSetup();
  await fea.loadSample();
  fea.pickFace(4);
  fea.use('support');
  const mine = structuredClone(state().setup);
  await fea.initFea();
  assert.deepEqual([state().error, state().part?.id, state().setup, state().uploading, state().previous], ['Run no longer stored.', 'p1', mine, false, null]);

  globalThis.window.location.search = '?job=jL';
  const release = hold('/jobs/jL');
  const pending = fea.initFea();
  await fea.loadSetup(mine);
  assert.equal(state().part.id, 'p1');
  release();
  await pending;
  await settle();
  assert.deepEqual([state().setup, state().previous, state().job], [mine, null, null]);
});

test('a run that was starting when another study took the page is not shown on it', async (t) => {
  const hold = slowServer(t, { jobsById: {} });
  const state = useFea.getState;
  await fea.loadSetup(study(), undefined);
  await settle();
  const release = hold('/jobs');
  const starting = fea.run();
  await fea.loadSetup(study({ vector: [9, 0, 0] }));
  await settle();
  release();
  await starting;
  await settle();
  assert.equal(state().job, null);
  assert.equal(state().error, null);
});
