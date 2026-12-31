// Tile, value placeholder, Projects frame and CFD page states, rendered without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { setImmediate } from 'node:timers/promises';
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
const { ProjectsFrame, ProjectsPage } = await import('../src/features/projects/ProjectsPage.jsx');
const { selectProject, setOrg, useProjects } = await import('../src/state/projects.js');
const { useAuth } = await import('../src/state/auth.js');
const { CfdStage } = await import('../src/features/cfd/CfdPage.jsx');
const { CfdSettings } = await import('../src/features/cfd/CfdSettings.jsx');
const { KeyNumbers } = await import('../src/features/cfd/result/KeyNumbers.jsx');
const { ResultOpen } = await import('../src/features/cfd/result/RunStatus.jsx');

test('tile marks its state and keeps its contents', () => {
  for (const state of [undefined, 'loading', 'empty', 'stale', 'held']) {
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
  // a state that is not one of the four is ignored, not turned into a class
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

const renderProjects = (state) => renderToStaticMarkup(createElement(ProjectsFrame, { ...useProjects.getInitialState(), projectsLoading: false, ...state }));
const updatedAt = '2026-01-01T00:00:00Z';
const calculations = [{ id: 'calc', kind: 'beam', name: 'Bracket check', updatedAt }];
const first = { id: 'first', name: 'First project', calculations: 1 };
const second = { id: 'second', name: 'Second project', calculations: 0 };
const withCalcs = { ...first, calculations };
const withoutCalcs = { ...second, calculations: [] };

test('Projects reserves both tiles and shows three placeholder rows before the first reply', () => {
  const html = renderToStaticMarkup(createElement(ProjectsPage));
  // the list's rows are busy, not its head (the organization picker stays as it is)
  assert.match(html, /class="tile span-4 md-span-12 is-loading project-list" aria-label="Project list">/);
  assert.match(html, /class="project-rows" style="--rows:3" aria-busy="true">/);
  assert.match(html, /class="tile span-8 md-span-12 is-loading project" aria-busy="true"/);
  assert.equal([...html.matchAll(/class="project-rows" style="--rows:3"/g)].length, 2);
  assert.equal([...html.matchAll(/class="project-item" aria-hidden="true"/g)].length, 3);
  assert.equal([...html.matchAll(/class="calc-row" aria-hidden="true"/g)].length, 3);
  assert.match(html, /<input[^>]+placeholder="New project"[^>]+disabled=""/);
  assert.match(html, /<button[^>]+type="submit"[^>]+disabled=""/);
  assert.doesNotMatch(html, /<h2>Deleted|No projects|No calculations/);
});

test('the new-project form is keyed by the organisation, so a typed name is not carried into the next', () => {
  // (the frame has no hooks, so its element tree can be read directly)
  const form = (org) => {
    const found = [], walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      if (node.type?.name === 'NewProject') found.push(node);
      walk(node.props.children);
    };
    walk(ProjectsFrame({ ...useProjects.getInitialState(), projectsLoading: false, projects: [first], org }));
    assert.equal(found.length, 1);
    return found[0];
  };
  assert.deepEqual([form('a').key, form('b').key], ['a', 'b']);
});

test('Projects enables the new-project field as soon as the list is ready', () => {
  const html = renderProjects({ projects: [first], selected: first.id, projectLoading: true });
  assert.match(html, /class="tile span-4 md-span-12 project-list"/);
  assert.match(html, /class="tile span-8 md-span-12 is-loading project" aria-busy="true"/);
  assert.match(html, /aria-current="true"[^>]*><span[^>]*>First project/);
  assert.doesNotMatch(html, /<input[^>]+disabled/);
});

test('Projects keeps both empty tiles and an enabled field for an organization without projects', () => {
  const html = renderProjects({ projects: [] });
  assert.match(html, /class="tile span-4 md-span-12 is-empty project-list"/);
  assert.match(html, /class="tile span-8 md-span-12 is-empty project"/);
  assert.equal([...html.matchAll(/style="--rows:3"/g)].length, 2);
  assert.match(html, />No projects<.*<h3>Calculations<\/h3>/);
  assert.doesNotMatch(html, /aria-busy|<input[^>]+disabled|No calculations/);
});

test('Projects marks a project without calculations empty and keeps its page links', () => {
  const html = renderProjects({ projects: [second], selected: second.id, project: withoutCalcs });
  assert.match(html, /class="tile span-8 md-span-12 is-empty project"/);
  assert.match(html, />No calculations<\/span>/);
  assert.deepEqual([...html.matchAll(/<a class="btn btn--sm" href="([^"]+)"/g)].map((m) => m[1]), ['/', '/beam', '/joints', '/cfd', '/fea']);
  assert.doesNotMatch(html, /aria-busy|<button[^>]+aria-label="Rename the project"[^>]*disabled/);
});

test('Projects keeps old calculations stale until the picked project is read', async (t) => {
  t.after(() => useProjects.setState(useProjects.getInitialState(), true));
  useProjects.setState({ projects: [first, second], projectsLoading: false, selected: first.id, project: withCalcs });
  const response = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', (url) => {
    assert.equal(url, '/api/projects/second');
    return response.promise;
  });

  const read = selectProject(second.id);
  const pending = renderProjects(useProjects.getState());
  assert.match(pending, /is-stale project" aria-busy="true".*First project.*Bracket check.*Updating/);
  assert.match(pending, /aria-label="Rename Bracket check"[^>]+disabled=""/);
  assert.match(pending, /aria-current="true"[^>]*><span[^>]*>Second project/);
  assert.doesNotMatch(pending, /<input[^>]+disabled/);

  response.resolve(Response.json(withoutCalcs));
  await read;
  const ready = renderProjects(useProjects.getState());
  assert.match(ready, /is-empty project".*Second project.*No calculations/);
  assert.doesNotMatch(ready, /Bracket check|Updating/);
});

test('Projects replaces each stale list when the new organization’s data arrives', async (t) => {
  t.after(() => useProjects.setState(useProjects.getInitialState(), true));
  const orgs = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }];
  useProjects.setState({ orgs, org: 'one', projects: [first], projectsLoading: false, project: withCalcs, selected: first.id });
  const list = Promise.withResolvers(), detail = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', (url) => {
    if (url === '/api/orgs') return Response.json(orgs);
    if (url === '/api/projects?org=two') return list.promise;
    if (url === '/api/deleted?org=two') return Response.json({ projects: [], calculations: [] });
    assert.equal(url, '/api/projects/second');
    return detail.promise;
  });

  const read = setOrg('two');
  const pending = renderProjects(useProjects.getState());
  assert.match(pending, /is-stale project-list"[^>]*>.*First project/);
  assert.match(pending, /is-stale project"[^>]*>.*Bracket check/);
  assert.match(pending, /<button[^>]+role="combobox"[^>]*>.*>Two<\/span>/);
  assert.match(pending, /<button[^>]+class="project-item"[^>]+disabled=""/);
  assert.match(pending, /<input[^>]+disabled=""/);

  list.resolve(Response.json([second]));
  await setImmediate();
  const listReady = renderProjects(useProjects.getState());
  assert.match(listReady, /class="tile span-4 md-span-12 project-list".*Second project/);
  assert.match(listReady, /is-stale project"[^>]*>.*Bracket check/);
  assert.doesNotMatch(listReady, /<input[^>]+disabled/);

  detail.resolve(Response.json(withoutCalcs));
  await read;
  const ready = renderProjects(useProjects.getState());
  assert.match(ready, /is-empty project".*Second project.*No calculations/);
  assert.doesNotMatch(ready, /First project|Bracket check|Updating/);
});

test('Projects renders a load error at the head of the project list without dropping the tiles', () => {
  const html = renderProjects({ error: 'Could not load organizations' });
  assert.match(html, /<h1 class="visually-hidden">Projects<\/h1><div class="bento"><section [^>]*project-list"[^>]*><div class="tile__head"><div class="tile__title"><p class="status-note">.*Could not load organizations<\/p>/);
  assert.match(html, /is-empty project-list".*is-empty project"/);
  assert.doesNotMatch(html, /aria-busy/);
});

test('Projects renders a supplied Deleted list after both tiles', () => {
  const html = renderProjects({
    projects: [first], selected: first.id, project: withCalcs,
    deleted: { projects: [{ id: 'deleted', name: 'Earlier project', calculations: 0, expiresAt: updatedAt }], calculations: [], readAt: 0 },
  });
  assert.match(html, /class="tile span-8 md-span-12 project"[^>]*>.*Bracket check.*<section[^>]*aria-label="Deleted".*Earlier project/);
});

test('the CFD stage shows the CAD error as an alert', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  Object.assign(initial, { partError: 'Unsupported CAD file.', uploading: false });

  const html = renderToStaticMarkup(createElement(CfdStage));
  assert.match(html, /class="cfd-message glass glass--strong" role="alert">Unsupported CAD file\.<\/div>/);
});

test('CFD settings keep their rows and enable setup controls without CAD', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  Object.assign(initial, { part: null, plan: null, setup: { ...DEFAULT_SETUP, physics: 'heat' } });

  for (const [uploading, partError] of [[true, null], [false, null], [false, 'CAD upload failed.']]) {
    Object.assign(initial, { uploading, partError });
    const html = renderToStaticMarkup(createElement(CfdSettings));
    const geometry = html.match(/<h3>Geometry<\/h3>.*?<\/section>/)?.[0];
    assert.ok(geometry);
    assert.match(geometry, /class="cfd-file"><span class="ph"/);
    for (const label of ['Triangles', 'L × W × H', 'Surface']) {
      assert.ok(geometry.includes(`<dt>${label}</dt><dd><span class="ph"`));
    }
    const mesh = html.match(/<h3>Mesh<\/h3>.*?<\/section>/)?.[0];
    assert.ok(mesh);
    assert.match(mesh, /aria-label="Mesh fidelity"/);
    assert.equal([...mesh.matchAll(/class="ph"/g)].length, 6);

    const disabled = html.match(/<fieldset[^>]* disabled=""[^>]*>(.*?)<\/fieldset>/)?.[1];
    assert.ok(disabled);
    assert.deepEqual([...disabled.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1]), ['Orientation', 'Duct']);
    assert.match(disabled, /<h3>Orientation<\/h3>.*?role="combobox"/);
    assert.match(disabled, /<h3>Duct<\/h3>.*?<input[^>]*type="number"/);
    for (const title of ['Physics', 'Mesh']) {
      const group = html.match(new RegExp(`<h3>${title}</h3>.*?</section>`))?.[0];
      assert.ok(group);
      assert.doesNotMatch(group, / disabled=/);
    }
    assert.match(html, />Air speed<\/label>.*?<input[^>]*type="number"/);
    assert.match(html, />Power<\/label>.*?<input[^>]*type="number"/);
  }
});

test('the Physics group holds the air speed, and the power for heat only, in CFD settings', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  for (const physics of ['heat', 'drag']) {
    initial.setup = { ...DEFAULT_SETUP, physics };
    const html = renderToStaticMarkup(createElement(CfdSettings));
    const titles = [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1]);
    assert.deepEqual(titles, ['Physics', 'Geometry', 'Orientation', 'Duct', 'Mesh']);
    const group = html.match(/<h3>Physics<\/h3>.*?<\/section>/)?.[0];
    assert.match(group, /aria-label="Physics".*>Air speed<\/label>/);
    assert.equal(group.includes('>Power</label>'), physics === 'heat');
    assert.equal(html.includes('>Power</label>'), physics === 'heat');
  }
});

test('CFD settings retain the current CAD, estimates and unique warnings while replacing the part', (t) => {
  const initial = usePart.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  const part = { id: 'body', name: 'body.stl', triangles: 12, closed: false, bounds: { lo: [0, 0, 0], hi: [40, 20, 10] },
    problems: ['Open surface', 'Zero volume', 'Open surface'] };
  const plan = { place: { dimensions: [40, 20, 10], margins: { up: 40, down: 80, side: 10, top: 5 } },
    levels: {
      draft: { cells: 70000, minutes: 5, warnings: ['Cell budget', 'Duct blockage'] },
      standard: { cells: 90000, minutes: 7, warnings: [] },
      fine: { cells: 150000, minutes: 10, warnings: [] },
    },
    warnings: ['Duct blockage'] };
  Object.assign(initial, { part, plan, setup: { ...DEFAULT_SETUP, part: part.id, fidelity: 'draft' }, planning: false });

  for (const uploading of [false, true]) {
    initial.uploading = uploading;
    const html = renderToStaticMarkup(createElement(CfdSettings));
    assert.match(html, /title="body\.stl">body\.stl<\/div>/);
    assert.match(html, /<dt>Triangles<\/dt><dd>12<\/dd>.*?<dt>L × W × H<\/dt><dd>40 × 20 × 10 mm<\/dd>/);
    assert.match(html, /<dt>Surface<\/dt><dd><span class="cfd-surface"><span class="status status--crit status--sm"[^>]*>.*?<\/span>Needs repair<\/span><\/dd>/);
    const fieldset = html.match(/<fieldset[^>]+>/)?.[0];
    assert.ok(fieldset);
    assert.doesNotMatch(fieldset, / disabled=/);
    assert.match(html, />Upstream<\/label>.*?<input[^>]*value="40"/);
    assert.match(html, />70k cells<\/span>.*?>5 min<\/span>/);
    assert.doesNotMatch(html, /class="ph"/);
    for (const group of ['Geometry', 'Mesh']) {
      const header = html.match(new RegExp(`<h3>${group}</h3>.*?</header>`))?.[0];
      assert.ok(header);
      assert.match(header, /class="info info--warn"/);
      assert.match(header, new RegExp(`<button[^>]*aria-label="2 ${group} warnings"[^>]*popoverTarget=`));
      assert.match(header, /popover="auto"/);
    }
    for (const warning of ['Open surface', 'Zero volume', 'Duct blockage', 'Cell budget']) {
      assert.equal(html.split(warning).length - 1, 1);
    }
  }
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

test('Projects shows a failed sign-in at the head of the project list, giving way to the list\'s own error', (t) => {
  // hosted, signed out, back from a sign-in that failed: Sign in heads the list, and why it failed beside it
  const auth = useAuth.getInitialState(), before = { ...auth };
  t.after(() => Object.assign(auth, before));
  Object.assign(auth, { mode: 'hosted', status: 'signed-out', canSignIn: true, error: 'Sign-in failed' });
  const html = renderToStaticMarkup(createElement(ProjectsPage));
  assert.match(html, /project-list" aria-label="Project list"><div class="tile__head"><div class="tile__title"><span class="title-row__status-content title-row__sign-in" title="Sign-in failed"><span class="status status--crit status--sm" role="img" aria-label="Error"[^>]*>.*?<\/span><span class="title-row__status-text">Sign-in failed<\/span><\/span><\/div><div class="tile__actions"><button[^>]*>.*?Sign in<\/button>/);
  // with an error of the list's own, the sign-in's comes second (and layout.css hides it)
  const both = renderProjects({ error: 'Could not load organizations', signInError: 'Sign-in failed' });
  assert.match(both, /<div class="tile__title"><p class="status-note">.*Could not load organizations<\/p><span class="title-row__status-content title-row__sign-in"/);
});

test('switching organization marks the project list\'s rows busy, not its head with the picker', () => {
  const orgs = [{ id: 'a', name: 'Home' }, { id: 'b', name: 'Acme' }];
  const html = renderProjects({ orgs, org: 'b', projects: null, previousProjects: [first], projectsLoading: true });
  assert.match(html, /<section class="tile span-4 md-span-12 is-stale project-list" aria-label="Project list"><div class="tile__head">.*?aria-label="Organization"/);
  assert.match(html, /class="project-rows" style="[^"]*" aria-busy="true"><ul>.*First project/);
});
