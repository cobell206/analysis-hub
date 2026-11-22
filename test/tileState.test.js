// Tile, value placeholder, and Projects frame states, rendered without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { setImmediate } from 'node:timers/promises';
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

const { Tile } = await import('../src/components/layout/Bento.jsx');
const { Ph, Stat, KeyValues } = await import('../src/components/ui/display.jsx');
const { ProjectsFrame, ProjectsPage } = await import('../src/features/projects/ProjectsPage.jsx');
const { selectProject, setOrg, useProjects } = await import('../src/state/projects.js');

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

const renderProjects = (state) => renderToStaticMarkup(createElement(ProjectsFrame, { ...useProjects.getInitialState(), projectsLoading: false, ...state }));
const updatedAt = '2026-01-01T00:00:00Z';
const calculations = [{ id: 'calc', kind: 'beam', name: 'Bracket check', updatedAt }];
const first = { id: 'first', name: 'First project', calculations: 1 };
const second = { id: 'second', name: 'Second project', calculations: 0 };
const withCalcs = { ...first, calculations };
const withoutCalcs = { ...second, calculations: [] };

test('Projects reserves both tiles and shows three placeholder rows before the first reply', () => {
  const html = renderToStaticMarkup(createElement(ProjectsPage));
  assert.match(html, /class="tile span-4 md-span-12 is-loading project-list" aria-busy="true"/);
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

test('Projects marks a project without calculations empty and keeps its four page links', () => {
  const html = renderProjects({ projects: [second], selected: second.id, project: withoutCalcs });
  assert.match(html, /class="tile span-8 md-span-12 is-empty project"/);
  assert.match(html, />No calculations<\/span>/);
  assert.deepEqual([...html.matchAll(/<a class="btn btn--sm" href="([^"]+)"/g)].map((m) => m[1]), ['/', '/beam', '/joints', '/cfd']);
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

test('Projects renders a load error in the title row without dropping the tiles', () => {
  const html = renderProjects({ error: 'Could not load organizations' });
  assert.match(html, /class="title-row__status"[^>]*>.*Could not load organizations.*<\/header><div class="bento">/);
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
