// The bar at the window's top right with the Setup drawer open: on a wide window it stays in view, beside the drawer,
// with Setup pressed; on a narrower one the drawer covers it and it is hidden. And the design card it holds: the page's
// hidden name, then the design's name, actions and status. Rendered without a browser.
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

const { PageBar } = await import('../src/Pages.jsx');
const { TitleRow } = await import('../src/components/layout/Bento.jsx');
const { useSettingsDrawer } = await import('../src/state/settingsDrawer.js');
const { useAuth } = await import('../src/state/auth.js');

// The bar over a drawer store whose initial state (what a server render reads) has the window's width patched in, and
// whether the drawer is still on screen (shown: sliding out after it closed).
function bar(open, wide, shown = open) {
  const initial = useSettingsDrawer.getInitialState(), before = { wide: initial.wide, shown: initial.shown };
  Object.assign(initial, { wide, shown });
  try {
    return renderToStaticMarkup(createElement(PageBar, { open }));
  } finally {
    Object.assign(initial, before);
  }
}

test('a wide window keeps the bar in view beside the open drawer, Setup pressed', () => {
  const html = bar(true, true);
  assert.match(html, /^<div class="page-bar glass page-bar--beside">/);
  assert.match(html, /<button type="button" class="btn btn--sm" aria-expanded="true" aria-controls="settings-drawer"><svg[^>]*>.*<\/svg>Setup<\/button>/);
});

test('a narrower window hides the bar under the open drawer', () => {
  assert.match(bar(true, false), /^<div[^>]*hidden/);
});

test('a narrower window keeps the bar hidden while the closed drawer slides out; a wide one shows it at once', () => {
  assert.match(bar(false, false, true), /^<div[^>]*hidden/);
  assert.doesNotMatch(bar(false, true, true), /^<div[^>]*hidden/);
});

test('with the drawer closed the bar is at the window\'s edge, Setup not pressed', () => {
  for (const wide of [true, false]) {
    const html = bar(false, wide);
    assert.match(html, /class="page-bar glass"/);
    assert.doesNotMatch(html, /^<div[^>]*hidden/);
    assert.match(html, /aria-expanded="false"/);
  }
});

test('the design card: the page\'s name hidden, then the name, actions and status; a failed sign-in is a status', (t) => {
  const initial = useAuth.getInitialState(), before = initial.error;
  t.after(() => { initial.error = before; });
  const card = () => renderToStaticMarkup(createElement(TitleRow, { title: 'Beam', name: 'Untitled', actions: 'Save', status: null }));
  assert.equal(card(), '<h1 class="visually-hidden">Beam</h1><section class="title-row" aria-label="Design"><div class="title-row__head">'
    + '<div class="title-row__name">Untitled</div><div class="title-row__actions">Save</div></div>'
    + '<div class="title-row__status" aria-live="polite"></div></section>');
  initial.error = 'Sign-in failed';
  assert.match(card(), /<div class="title-row__status" aria-live="polite"><span class="title-row__status-content title-row__sign-in" title="Sign-in failed">.*Sign-in failed<\/span><\/span><\/div><\/section>$/);
});
