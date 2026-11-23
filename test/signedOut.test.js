// The hosted page signed out, rendered without a browser: Sign in in Save's place, and the CAD upload disabled with
// its reason; the local page as it was.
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

const { SaveBar } = await import('../src/components/calc/SaveBar.jsx');
const { CfdSettings } = await import('../src/features/cfd/CfdSettings.jsx');
const { useAuth } = await import('../src/state/auth.js');

// (a static render reads a store's initial state)
const as = (t, state) => {
  const initial = useAuth.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  Object.assign(initial, state);
};
const SIGNED_OUT = { mode: 'hosted', status: 'signed-out', email: null, canSignIn: true };

test('hosted and signed out, the design card offers Sign in where Save was, and nothing else of saving', (t) => {
  as(t, SIGNED_OUT);
  for (const kind of ['heatsink', 'beam', 'joint', 'cfd']) {
    const html = renderToStaticMarkup(createElement(SaveBar, { kind }));
    assert.match(html, /^<div class="save-bar"><button type="button" class="btn btn--primary btn--sm"><svg[^>]*>.*<\/svg>Sign in<\/button><\/div>$/, kind);
    assert.doesNotMatch(html, /Save|popover|New calculation/, kind);
  }
});

test('hosted and signed out, Open CAD is disabled and says why; local, it is as it was', (t) => {
  as(t, SIGNED_OUT);
  const open = (html) => html.match(/<button[^>]*class="btn cfd-open"[^>]*>/)?.[0] ?? '';
  const out = open(renderToStaticMarkup(createElement(CfdSettings)));
  assert.match(out, /disabled=""/);
  assert.match(out, /title="Sign in to upload"/);
  Object.assign(useAuth.getInitialState(), { mode: 'local' });
  assert.doesNotMatch(open(renderToStaticMarkup(createElement(CfdSettings))), /title=/);
});

test('the local page keeps Save', () => {
  const html = renderToStaticMarkup(createElement(SaveBar, { kind: 'beam' }));
  assert.match(html, />Save<\/button>/);
  assert.doesNotMatch(html, /Sign in/);
});
