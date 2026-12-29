// The static demo: Vite's environment, the three addresses, page startup and the controls left on each page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import config from '../vite.config.js';

const { base } = config({ mode: 'demo' });

// Supply the build environment to the real flag module and a palette for the drawings, without a DOM.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  export async function load(url, context, nextLoad) {
    if (url.endsWith('/src/lib/demo.js')) {
      const source = 'import.meta.env = ${JSON.stringify({ MODE: 'demo', BASE_URL: base })};' + await readFile(new URL(url), 'utf8');
      return { format: 'module', source, shortCircuit: true };
    }
    if (url.endsWith('/hooks/useTheme.js')) return { format: 'module', shortCircuit: true,
      source: 'export const usePalette = () => ({ fs: { caption: 11 } }), useThemePreference = () => ["dark"];' };
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const { default: Pages, start } = await import('../src/Pages.jsx');
const { currentPage, PAGES } = await import('../src/lib/route.js');
const { startAuth } = await import('../src/lib/auth.js');
const { api } = await import('../src/lib/api.js');
const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js');
const { useBeam } = await import('../src/state/beam.js');

test('the demo recognizes just its three page addresses, with or without a final slash', (t) => {
  assert.equal(base, '/heat-sink-designer/app/');
  t.after(() => { delete globalThis.window; });
  const at = (pathname) => { globalThis.window = { location: { pathname } }; return currentPage(); };
  assert.deepEqual(PAGES.map((p) => p.path), [base, base + 'beam', base + 'joints']);
  for (const { path, value } of PAGES) {
    const bare = path.replace(/\/$/, '');
    assert.equal(at(bare), value);
    assert.equal(at(bare + '/'), value);
  }
  for (const path of ['/beam', '/joints', base + 'projects', base + 'profile', base + 'cfd']) assert.equal(at(path), 'thermal');
});

test('startup runs the heat sink worker once and never contacts a server', async (t) => {
  const calls = [], jobs = [], { Worker, EventSource, fetch } = globalThis;
  t.after(() => Object.assign(globalThis, { Worker, EventSource, fetch }));
  globalThis.fetch = async (url) => { calls.push(url); throw new Error('Unexpected request'); };
  globalThis.EventSource = class { constructor(url) { calls.push(url); } };
  globalThis.Worker = class { postMessage(job) { jobs.push(job); } };
  assert.equal(await startAuth(), true);
  for (const { value } of PAGES) start(value);
  start('thermal');
  assert.equal(jobs.length, 1);
  assert.ok(jobs[0].design);
  await assert.rejects(api('/api/screen'));
  assert.deepEqual(calls, []);
});

// Zustand's static render uses the initial snapshot.
function render(page) {
  const initial = useSettingsDrawer.getInitialState(), before = initial.page;
  initial.page = page;
  try { return renderToStaticMarkup(createElement(Pages)); }
  finally { initial.page = before; }
}

test('the three calculators keep their local tools and link back to the same project page', () => {
  for (const { value, path } of PAGES) {
    const html = render(value);
    const nav = html.match(/<header class="navbar glass">.*?<\/header>/)[0];
    const links = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => new URL(m[1], 'https://example.org' + path + '/').pathname);
    assert.deepEqual(links, [base, base + 'beam', base + 'joints', '/heat-sink-designer/']);
    assert.match(nav, />About<\/span>/);
    assert.doesNotMatch(html, /save-bar|Untitled|Sign in|Projects|agent-cards|aria-label="Design"/);
    if (value === 'thermal') {
      assert.match(html, /id="th-fin-types"/);
      assert.match(html, /heat-sink-designer#quick-start/);
      assert.doesNotMatch(html, /th-optimization|>CFD<\/button>|Run CFD check/);
    } else assert.ok(html.includes(`id="${value}-optimization"`));
  }
});

test('an invalid design still offers a reset without a save bar', (t) => {
  const initial = useBeam.getInitialState(), before = initial.design;
  t.after(() => { initial.design = before; });
  initial.design = { ...before, L: -1 };
  const html = render('beam');
  assert.match(html, /aria-label="Reset to defaults"/);
  assert.doesNotMatch(html, /save-bar/);
});

test('the build emits the page file for each direct-link address', () => {
  const plugin = config({ mode: 'demo' }).plugins.find((p) => p?.name === 'demo-pages');
  const emitted = [];
  plugin.generateBundle.call({ emitFile: (file) => emitted.push(file) }, {}, { 'index.html': { source: '<!doctype html>' } });
  assert.deepEqual(emitted.map((f) => f.fileName).sort(), ['beam/index.html', 'joints/index.html']);
  for (const f of emitted) assert.equal(f.source, '<!doctype html>');
});
