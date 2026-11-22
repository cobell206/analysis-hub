// The Projects store's lists when a read fails or stalls: nothing of another organisation may stay on screen, and the
// live lists do not wait for the deleted one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadProjects, setOrg, useProjects } from '../src/state/projects.js';

const reply = (routes) => async (url) => {
  const route = Object.keys(routes).find((path) => url.startsWith(path));
  if (!route) assert.fail(url);
  const value = await routes[route];
  return value instanceof Error ? Response.json({ error: value.message }, { status: 500 }) : Response.json(value);
};

test('a failed switch to another organisation clears the previous one\'s rows and project', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }, { id: 'b', name: 'B', role: 'member' }];
  const projects = [{ id: 'p1', name: 'Sink', calculations: 1 }];
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [] },
    '/api/projects': projects, '/api/deleted': { projects: [], calculations: [] } }));
  useProjects.setState({ org: 'a' });
  await loadProjects();
  assert.deepEqual(useProjects.getState().projects, projects);
  assert.equal(useProjects.getState().project.id, 'p1');

  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects': new Error('The server could not do that.'),
    '/api/deleted': { projects: [], calculations: [] } }));
  await setOrg('b');
  const state = useProjects.getState();
  assert.equal(state.org, 'b');
  assert.deepEqual([state.projects, state.previousProjects, state.project, state.projectsLoading], [null, null, null, false]);
  assert.equal(state.error, 'The server could not do that.');
});

test('a failed refresh of the organisation on screen keeps its rows', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }], projects = [{ id: 'p1', name: 'Sink', calculations: 0 }];
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [] },
    '/api/projects': projects, '/api/deleted': { projects: [], calculations: [] } }));
  useProjects.setState({ org: 'a', projects: null, previousProjects: null, project: null });
  await loadProjects();
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': new Error('The server could not do that.') }));
  await loadProjects();
  const state = useProjects.getState();
  assert.deepEqual(state.projects, projects);
  assert.equal(state.project.id, 'p1');
  assert.equal(state.projectsLoading, false);
});

test('a failed read of the next organisation\'s project clears the previous one\'s calculations', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }, { id: 'b', name: 'B', role: 'member' }];
  const empty = { projects: [], calculations: [] };
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [{ id: 'c1' }] },
    '/api/projects': [{ id: 'p1', name: 'Sink', calculations: 1 }], '/api/deleted': empty }));
  useProjects.setState({ org: 'a', projects: null, previousProjects: null, project: null, selected: null });
  await loadProjects();
  assert.equal(useProjects.getState().project.id, 'p1');

  const next = [{ id: 'p2', name: 'Bracket', calculations: 2 }];
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p2': new Error('The server could not do that.'),
    '/api/projects': next, '/api/deleted': empty }));
  await setOrg('b');
  const state = useProjects.getState();
  assert.deepEqual([state.org, state.projects, state.selected], ['b', next, 'p2']);
  assert.deepEqual([state.project, state.projectLoading, state.projectsLoading], [null, false, false]);
  assert.equal(state.error, 'The server could not do that.');
});

test('a failed refresh of the project picked keeps its own calculations', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }], projects = [{ id: 'p1', name: 'Sink', calculations: 1 }];
  const empty = { projects: [], calculations: [] };
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [{ id: 'c1' }] },
    '/api/projects': projects, '/api/deleted': empty }));
  useProjects.setState({ org: 'a', projects: null, previousProjects: null, project: null, selected: null });
  await loadProjects();
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': new Error('The server could not do that.'),
    '/api/projects': projects, '/api/deleted': empty }));
  await loadProjects();
  const state = useProjects.getState();
  assert.deepEqual([state.project.id, state.projectLoading], ['p1', false]);
  assert.equal(state.error, 'The server could not do that.');
});

test('the live lists are in place while the deleted list is still being read', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }], projects = [{ id: 'p1', name: 'Sink', calculations: 0 }];
  const removed = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [] },
    '/api/projects': projects, '/api/deleted': removed.promise }));
  useProjects.setState({ org: 'a', projects: null, previousProjects: null, project: null, selected: null, deleted: null });
  const loaded = loadProjects();
  // (a fixed wait, not a wait for the project: a store that holds the live lists back fails here and does not hang)
  await new Promise((resolve) => setTimeout(resolve, 20));
  let state = useProjects.getState();
  if (!state.project) removed.resolve({ projects: [], calculations: [] });
  assert.deepEqual([state.projects, state.project?.id, state.projectsLoading, state.projectLoading, state.deleted], [projects, 'p1', false, false, null]);

  removed.resolve({ projects: [{ id: 'gone' }], calculations: [] });
  await loaded;
  state = useProjects.getState();
  assert.deepEqual(state.deleted.projects, [{ id: 'gone' }]);
  assert.equal(state.error, null);
});

test('a failed read of the deleted list is reported and leaves the live lists', async (t) => {
  const orgs = [{ id: 'a', name: 'A', role: 'owner' }], projects = [{ id: 'p1', name: 'Sink', calculations: 0 }];
  t.mock.method(globalThis, 'fetch', reply({ '/api/orgs': orgs, '/api/projects/p1': { id: 'p1', name: 'Sink', calculations: [] },
    '/api/projects': projects, '/api/deleted': new Error('The deleted list could not be read.') }));
  useProjects.setState({ org: 'a', projects: null, previousProjects: null, project: null, selected: null, deleted: { projects: [], calculations: [] } });
  await loadProjects();
  const state = useProjects.getState();
  assert.deepEqual([state.projects, state.project.id, state.deleted], [projects, 'p1', null]);
  assert.equal(state.error, 'The deleted list could not be read.');
});
