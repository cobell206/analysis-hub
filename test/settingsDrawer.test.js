// The Setup drawer's first frame (and whether the window is wide) and its automatic opening on the first visit to a
// calculator.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { navigate } from '../src/lib/route.js';

function stubWindow(t, pathname, innerWidth) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const window = Object.assign(new EventTarget(), {
    location: { pathname },
    innerWidth,
    matchMedia(query) {
      assert.equal(query, '(min-width: 1100px)');
      return { matches: this.innerWidth >= 1100 };
    },
    history: { pushState(_state, _unused, path) { window.location.pathname = path; } },
    scrollTo() {},
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
  return window;
}

for (const [path, page, opensWide] of [
  ['/', 'thermal', false],
  ['/projects', 'projects', false],
  ['/cfd', 'cfd', true],
  ['/beam', 'beam', true],
  ['/joints', 'joint', true],
]) {
  for (const width of [1099, 1100]) {
    test(`${path} starts with the right drawer state at ${width} px`, async (t) => {
      stubWindow(t, path, width);
      const { useSettingsDrawer } = await import(`../src/state/settingsDrawer.js?${page}-${width}`);
      const initial = useSettingsDrawer.getInitialState();
      assert.deepEqual([initial.page, initial.open, initial.wide], [page, width === 1100 && opensWide, width === 1100]);
    });
  }
}

test('Projects to Beam publishes the new page and open drawer in one update', async (t) => {
  const window = stubWindow(t, '/projects', 1440);
  const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js?navigation');
  const transitions = [];
  t.after(useSettingsDrawer.subscribe(({ page, open }) => transitions.push([window.location.pathname, page, open])));

  navigate('/beam');

  assert.deepEqual(transitions, [['/beam', 'beam', true]]);
});

test('a closed drawer stays closed on return, and another calculator can still open it', async (t) => {
  const window = stubWindow(t, '/beam', 1440);
  const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js?revisit');
  const state = useSettingsDrawer.getState;
  state().setOpen(false);
  navigate('/projects');
  window.location.pathname = '/beam';
  window.dispatchEvent(new Event('popstate'));
  assert.deepEqual([state().page, state().open], ['beam', false]);

  window.location.pathname = '/joints';
  window.dispatchEvent(new Event('popstate'));
  assert.deepEqual([state().page, state().open], ['joint', true]);

  navigate('/projects');
  navigate('/');
  assert.deepEqual([state().page, state().open], ['thermal', true]);
});

test('a page entered with the drawer already open counts as visited: closing it there is kept', async (t) => {
  const window = stubWindow(t, '/', 1440);
  const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js?entered-open');
  const state = useSettingsDrawer.getState;
  state().setOpen(true);
  navigate('/beam');
  assert.deepEqual([state().page, state().open], ['beam', true]);
  state().setOpen(false);
  navigate('/projects');
  window.location.pathname = '/beam';
  window.dispatchEvent(new Event('popstate'));
  assert.deepEqual([state().page, state().open], ['beam', false]);
});

test('a first visit at a narrow width uses the page’s automatic opening', async (t) => {
  const window = stubWindow(t, '/projects', 1099);
  const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js?narrow');
  const state = useSettingsDrawer.getState;
  navigate('/cfd');
  assert.deepEqual([state().page, state().open], ['cfd', false]);

  window.innerWidth = 1440;
  navigate('/');
  navigate('/cfd');
  assert.deepEqual([state().page, state().open], ['cfd', false]);
});
