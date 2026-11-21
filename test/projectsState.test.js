// The Projects store's lists when a read fails: nothing of another organisation may stay on screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadProjects, setOrg, useProjects } from '../src/state/projects.js';

const reply = (routes) => async (url) => {
  const route = Object.keys(routes).find((path) => url.startsWith(path));
  if (!route) assert.fail(url);
  const value = routes[route];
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
