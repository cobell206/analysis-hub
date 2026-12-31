// The navbar: a link for each page with the page on screen marked, the theme button, and nothing else to follow.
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

const { Navbar, themeStep } = await import('../src/components/layout/Navbar.jsx');
const { PAGES, pagesFor } = await import('../src/lib/route.js');
const { Icon } = await import('../src/components/ui/Icon.jsx');

const links = (html) => [...html.matchAll(/<a [^>]*>/g)].map(([tag]) => tag);
// a link's markup, its tag through its closing tag
const linkTo = (html, path) => html.match(new RegExp(`<a [^>]*href="${path}"[^>]*>.*?</a>`))?.[0] ?? '';

test('the navbar links every page, each with its icon and its name inside the link', () => {
  const html = renderToStaticMarkup(createElement(Navbar, { page: 'beam' }));
  assert.deepEqual(links(html).map((tag) => tag.match(/href="([^"]*)"/)[1]), PAGES.map((p) => p.path));
  const empty = renderToStaticMarkup(createElement(Icon, { name: 'no such icon' }));
  for (const p of PAGES) {
    const link = linkTo(html, p.path), icon = renderToStaticMarkup(createElement(Icon, { name: p.icon }));
    // a page whose icon is missing from Icon.jsx would draw an empty picture
    assert.notEqual(icon, empty, p.icon);
    assert.ok(link.includes(icon), `${p.label}: its icon`);
    assert.ok(link.includes(`<span>${p.label}</span>`), `${p.label}: its name`);
  }
});

test('the navbar marks the page on screen and no other', () => {
  for (const page of PAGES) {
    const current = links(renderToStaticMarkup(createElement(Navbar, { page: page.value }))).filter((tag) => tag.includes('aria-current="page"'));
    assert.equal(current.length, 1);
    assert.ok(current[0].includes(`href="${page.path}"`));
  }
});

test('the navbar has no section links and one theme button that names the choice and the next', () => {
  const html = renderToStaticMarkup(createElement(Navbar, { page: 'thermal' }));
  assert.ok(!html.includes('href="#'));
  const buttons = [...html.matchAll(/<button [^>]*>/g)];
  assert.equal(buttons.length, 1);
  // (dark until the user picks: hooks/useTheme.js)
  assert.match(buttons[0][0], /aria-label="Color theme: dark\. Change to match system"/);
});

test('a click on the theme steps dark, match system, light and back to dark', () => {
  const seen = ['dark'];
  for (let i = 0; i < 3; i++) seen.push(themeStep(seen.at(-1)).next.value);
  assert.deepEqual(seen, ['dark', 'system', 'light', 'dark']);
  for (const value of ['system', 'light', 'dark']) assert.equal(themeStep(value).now.value, value);
});

test('a stored theme that is not a choice reads as match system, and a click takes light', () => {
  const { now, next } = themeStep('sepia');
  assert.equal(now.value, 'system');
  assert.equal(next.value, 'light');
});

const { useAuth } = await import('../src/state/auth.js');

test('the rail\'s foot: hosted, the account above the theme in its form: Sign in signed out, and signed in a link to the account page, marked while it is on screen; local, no account', (t) => {
  // (a static render reads a store's initial state)
  const initial = useAuth.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  const render = (state, page = 'thermal') => { Object.assign(initial, state); return renderToStaticMarkup(createElement(Navbar, { page })); };
  const foot = (html) => [...html.matchAll(/<(button|a) [^>]*class="navbar__item navbar__(?:account|theme)"[^>]*>.*?<\/\1>/g)].map(([b]) => b);
  const user = renderToStaticMarkup(createElement(Icon, { name: 'user' }));

  const out = foot(render({ mode: 'hosted', status: 'signed-out', email: null, canSignIn: true }));
  assert.equal(out.length, 2);
  assert.equal(out[0], `<button type="button" class="navbar__item navbar__account">${user}<span>Sign in</span></button>`);
  assert.match(out[1], /^<button type="button" class="navbar__item navbar__theme"/);
  // a hosted server that offers the page no sign-in: the same button, disabled
  assert.match(foot(render({ mode: 'hosted', status: 'signed-out', canSignIn: false }))[0], /navbar__account"[^>]* disabled=""/);

  const signedIn = { mode: 'hosted', status: 'signed-in', email: 'ada@example.com', canSignIn: true };
  const [account, theme] = foot(render(signedIn));
  assert.equal(account, `<a class="navbar__item navbar__account" href="/profile">${user}<span>Account</span></a>`);
  assert.match(theme, /navbar__theme/);
  // not one of the page links, and no Sign out on the rail: it is on the account page
  const html = render(signedIn);
  assert.equal(links(html).filter((tag) => !tag.includes('navbar__account')).length, pagesFor('hosted').length);
  assert.ok(!PAGES.some((p) => p.path === '/profile'));
  assert.ok(!html.includes('Sign out'));
  // on the account page, the link is the one marked
  const there = render(signedIn, 'profile');
  assert.equal(foot(there)[0], `<a class="navbar__item navbar__account" href="/profile" aria-current="page">${user}<span>Account</span></a>`);
  assert.equal(links(there).filter((tag) => tag.includes('aria-current')).length, 1);

  const local = render({ mode: 'local', status: 'signed-out', email: null, canSignIn: false });
  assert.equal(foot(local).length, 1);
  assert.ok(!local.includes('navbar__account') && !local.includes('Sign in') && !local.includes('/profile'));
});
