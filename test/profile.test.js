// The account page (src/features/profile/ProfilePage.jsx) as static markup, with fixtures in place of the server's
// answers: signed out, Sign in and nothing else; signed in, the email, the name's field, Reset password and Sign out,
// then the organizations, whose names are fields only for their owners and admins, then Delete account. /profile's page
// in each mode, and the page's store against fetch's answers.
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

const { DeleteAccount, ProfileFrame, confirms, nameFieldTakes } = await import('../src/features/profile/ProfilePage.jsx');
const { useAuth } = await import('../src/state/auth.js');
const { PAGES, PROFILE, currentPage } = await import('../src/lib/route.js');

const ME = { id: 'sub-1', name: 'Ada Lovelace', created: '2026-11-01T00:00:00.000Z' };
const render = (props) => renderToStaticMarkup(createElement(ProfileFrame, { email: 'ada@example.com', me: ME, orgs: [], loading: false, ...props }));
const sections = (html) => [...html.matchAll(/<section class="section"[^>]*><header class="section__head"><div class="section__title"><h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
const buttons = (html) => [...html.matchAll(/<button [^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
const rows = (html) => [...html.matchAll(/<tbody>(.*?)<\/tbody>/g)].flatMap((m) => [...m[1].matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((r) => r[1]));
const inputs = (html) => [...html.matchAll(/<input [^>]*>/g)].map(([tag]) => tag);
// one section's markup, by its title
const section = (html, title) => html.match(new RegExp(`<section class="section" aria-label="${title}">.*?</section>`))[0];

test('signed out: the page\'s hidden title and Sign in, in place of its sections', (t) => {
  const initial = useAuth.getInitialState(), before = { ...initial };
  t.after(() => Object.assign(initial, before));
  Object.assign(initial, { mode: 'hosted', status: 'signed-out', canSignIn: true });
  const html = render({ signIn: true, email: null, me: null, orgs: null });
  assert.match(html, /<main class="page__body"><h1 class="visually-hidden">Account<\/h1><div class="profile-page__sign-in"><button [^>]*class="btn btn--primary"[^>]*>.*?Sign in<\/button><\/div><\/main>/);
  assert.deepEqual(sections(html), []);
  assert.deepEqual(buttons(html), ['Sign in']);
  assert.ok(!html.includes('<input') && !html.includes('Sign out') && !html.includes('Organizations'));

  // a sign-in that failed (or a Reset password that could not come back): why, beside Sign in
  const failed = render({ signIn: true, email: null, me: null, orgs: null, signInError: 'Sign-in failed' });
  assert.match(failed, /<div class="profile-page__sign-in"><button [^>]*>.*?Sign in<\/button><p class="status-note"><span class="status status--crit status--sm" role="img" aria-label="Error"[^>]*>.*?<\/span>Sign-in failed<\/p><\/div>/);
  assert.deepEqual(sections(failed), []);
});

test('signed in, an owner: the email, the name as a field, Reset password and Sign out; each organization\'s name a field', () => {
  const orgs = [{ id: 'o1', name: 'Personal', role: 'owner', tokens: 25 }, { id: 'o2', name: 'Acme', role: 'admin', tokens: 1200 }];
  const html = render({ orgs });
  assert.ok(html.includes('<h1 class="visually-hidden">Account</h1>'));
  assert.deepEqual(sections(html), ['Account', 'Organizations', 'Delete account']);
  // the email is read only: text, not a field
  assert.match(html, /<span class="field__label">Email<\/span><span class="account__email">ada@example\.com<\/span>/);
  const [name, ...orgNames] = inputs(html);
  const id = html.match(/<label class="field__label" for="([^"]+)">Name<\/label>/)[1];
  assert.match(name, new RegExp(`id="${id}"`));
  assert.match(name, /value="Ada Lovelace"/);
  assert.ok(!name.includes('disabled'));
  assert.deepEqual(buttons(section(html, 'Account')), ['Reset password', 'Sign out']);
  // the organizations: a field each (an owner, an admin), the role, the tokens
  assert.deepEqual(orgNames.map((tag) => [tag.match(/aria-label="([^"]+)"/)[1], tag.match(/value="([^"]*)"/)[1]]), [['Personal: name', 'Personal'], ['Acme: name', 'Acme']]);
  assert.ok([name, ...orgNames].every((tag) => tag.includes('maxLength="48"')));
  const [personal, acme] = rows(html);
  assert.match(personal, /<th scope="row"><form class="name-field">.*<\/form><\/th><td>Owner<\/td><td class="num">25<\/td>/);
  assert.match(acme, /<td>Admin<\/td><td class="num">1200<\/td>$/);
  assert.match(html, /<thead><tr><th scope="col">Name<\/th><th scope="col">Role<\/th><th scope="col" class="num">Tokens<\/th><\/tr><\/thead>/);
});

test('signed in, a member: the organization\'s name is text, with no field to rename it', () => {
  const html = render({ orgs: [{ id: 'o3', name: 'Big Co', role: 'member', tokens: 0 }, { id: 'o4', name: 'Lab', role: 'member', tokens: null }] });
  const [big, lab] = rows(html);
  assert.equal(big, '<th scope="row">Big Co</th><td>Member</td><td class="num">0</td>');
  // a balance that could not be read: an em dash, not the placeholder of a value on its way
  assert.equal(lab, '<th scope="row">Lab</th><td>Member</td><td class="num">—</td>');
  // the only field on the page is the user's own name
  assert.equal(inputs(html).length, 1);
  assert.ok(!html.includes(': name"'));
});

test('signed in, before the first read: the frame, waiting; and a failed save said in its tile', () => {
  const waiting = render({ me: null, orgs: null, loading: true });
  assert.deepEqual(sections(waiting), ['Account', 'Organizations', 'Delete account']);
  // (deleting the account needs nothing read)
  assert.deepEqual(waiting.match(/class="tile [^"]*"/g), ['class="tile span-12 is-loading account"', 'class="tile span-12 is-loading orgs"', 'class="tile span-12 delete-account"']);
  // the name waits for its read before it can be changed; the organizations hold a row's place
  assert.match(inputs(waiting)[0], /disabled=""/);
  assert.equal(rows(waiting).length, 1);
  assert.match(rows(waiting)[0], /<span class="ph"/);
  const failed = render({ accountError: 'name: 1–48 characters.', orgsError: 'Only an owner or an admin renames an organization.' });
  assert.match(failed, /class="tile span-12 account"><div class="tile__head"><div class="tile__title"><p class="status-note">.*name: 1–48 characters\.<\/p>/);
  assert.match(failed, /class="tile span-12 orgs"><div class="tile__head"><div class="tile__title"><p class="status-note">.*Only an owner or an admin renames an organization\.<\/p>/);
});

test('the last section, Delete account: one button, behind which the account\'s email, the final Delete account and Keep; a refusal said in its tile', () => {
  const page = render({ orgs: [] }), last = section(page, 'Delete account');
  assert.ok(page.endsWith(`${last}</main></div>`));
  // the explanation behind the title's info button, and one button, a plain one with the delete icon
  assert.match(last, /<h2>Delete account<\/h2><span class="info"><button [^>]*aria-label="About Delete account"/);
  assert.match(last, /class="info__panel[^"]*"><p>[^<]+30 days[^<]+<\/p><\/div>/);
  assert.match(last, /<div class="tile span-12 delete-account"><button type="button" class="btn"><svg [^>]*><path d="M2\.8 4\.6h10\.4[^"]*"[^>]*><\/path><\/svg>Delete account<\/button><\/div>/);
  assert.deepEqual(buttons(last), ['', 'Delete account']);
  assert.deepEqual(inputs(last), []);
  // pressed: the email typed to confirm, then the final Delete account, off until it is, and Keep
  const asked = renderToStaticMarkup(createElement(DeleteAccount, { email: 'ada@example.com', open: true }));
  const [field] = inputs(asked), id = asked.match(/<label class="field__label" for="([^"]+)">Email<\/label>/)[1];
  assert.match(field, new RegExp(`id="${id}"`));
  assert.match(field, /aria-label="Email, to confirm"/);
  assert.match(field, /value=""/);
  assert.match(asked, /<form class="delete-account__confirm"><div class="field">.*<\/div><button type="submit" class="btn" disabled="">.*?Delete account<\/button><button type="button" class="btn">Keep<\/button><\/form>/);
  assert.ok(!asked.includes('tile__head'));
  // the email in any case, with spaces around it, and nothing else
  assert.deepEqual(['ada@example.com', ' Ada@Example.com ', 'ada@example', 'ada@example.co', ''].map((typed) => confirms(typed, 'ada@example.com')), [true, true, false, false, false]);
  assert.equal(confirms('', null), false);
  // on its way: nothing more can be pressed or typed
  const sending = renderToStaticMarkup(createElement(DeleteAccount, { email: 'ada@example.com', open: true, deleting: true }));
  assert.match(inputs(sending)[0], /disabled=""/);
  assert.equal(sending.match(/<button type="(submit|button)" class="btn" disabled="">/g).length, 2);
  // refused: the server's message in the tile's head
  const refused = render({ deleteError: 'Make another owner first: Acme.' });
  assert.match(section(refused, 'Delete account'), /class="tile span-12 delete-account"><div class="tile__head"><div class="tile__title"><p class="status-note">.*Make another owner first: Acme\.<\/p>/);
});

test('/profile is the account page on the hosted server, not one of the rail\'s links, and anywhere else falls back as any address does', (t) => {
  const initial = useAuth.getState();
  t.after(() => { useAuth.setState(initial); delete globalThis.window; });
  const at = (pathname) => { globalThis.window = { location: { pathname } }; return currentPage(); };
  assert.ok(!PAGES.some((p) => p.value === PROFILE.value || p.path === PROFILE.path));
  useAuth.setState({ mode: 'hosted' });
  assert.deepEqual([at('/profile'), at('/profile/'), at('/profiles'), at('/projects')], ['profile', 'profile', 'thermal', 'projects']);
  useAuth.setState({ mode: 'local' });
  assert.deepEqual([at('/profile'), at('/no-such-page'), at('/beam')], ['thermal', 'thermal', 'beam']);
});

const { SIGN_IN_KEPT, deleteAccount, loadProfile, rename, renameOrg, useProfile } = await import('../src/state/profile.js');
const { useProjects } = await import('../src/state/projects.js');

// fetch, answered by method and path: a value is sent as JSON, an Error as a 400 with its message
const reply = (routes, calls) => async (url, init = {}) => {
  const key = `${init.method ?? 'GET'} ${url}`;
  calls.push([key, init.body && JSON.parse(init.body)]);
  if (!(key in routes)) assert.fail(key);
  const value = routes[key];
  return value instanceof Error ? Response.json({ error: value.message }, { status: 400 }) : Response.json(value);
};

test('the store: the record, the organizations and each one\'s balance; a rename saved, and one refused', async (t) => {
  const calls = [], orgs = [{ id: 'o1', name: 'Personal', role: 'owner' }, { id: 'o/2', name: 'Acme', role: 'member' }];
  t.mock.method(globalThis, 'fetch', reply({
    'GET /api/me': ME, 'GET /api/orgs': orgs,
    'GET /api/tokens?org=o1&entries=0': { tokens: 25, held: 0, entries: [] }, 'GET /api/tokens?org=o%2F2&entries=0': new Error('No such organization.'),
    'PATCH /api/me': { ...ME, name: null },
    'PATCH /api/orgs/o1': { id: 'o1', name: 'Home', role: 'owner' },
    'PATCH /api/orgs/o%2F2': new Error('Only an owner or an admin renames an organization.'),
  }, calls));
  await loadProfile();
  // (a balance that could not be read is null: the page shows a dash)
  assert.deepEqual(useProfile.getState(), { ...useProfile.getState(), me: ME, loading: false, accountError: null, orgsError: null,
    orgs: [{ ...orgs[0], tokens: 25 }, { ...orgs[1], tokens: null }] });

  assert.equal(await rename(null), true);
  assert.deepEqual(calls.at(-1), ['PATCH /api/me', { name: null }]);
  assert.equal(useProfile.getState().me.name, null);

  useProjects.setState({ orgs });
  assert.equal(await renameOrg('o1', 'Home'), true);
  assert.deepEqual(calls.at(-1), ['PATCH /api/orgs/o1', { name: 'Home' }]);
  assert.deepEqual(useProfile.getState().orgs.map((o) => o.name), ['Home', 'Acme']);
  // the Projects page's organization picker takes the new name too
  assert.deepEqual(useProjects.getState().orgs.map((o) => o.name), ['Home', 'Acme']);

  assert.equal(await renameOrg('o/2', 'Mine'), false);
  assert.deepEqual([useProfile.getState().orgsError, useProfile.getState().orgs[1].name], ['Only an owner or an admin renames an organization.', 'Acme']);
  assert.equal(useProfile.getState().accountError, null);
});

test('a name field takes a new name saved only while the user has not typed since', () => {
  const at = { text: 'Ada', shown: 'Ada', sent: null };
  // the same name: nothing changes
  assert.equal(nameFieldTakes(at, 'Ada'), at);
  // untouched: a name read since is taken
  assert.deepEqual(nameFieldTakes(at, 'Ada L'), { text: 'Ada L', shown: 'Ada L', sent: null });
  // typed, not sent: the typing stays, and the field knows the new name saved
  assert.deepEqual(nameFieldTakes({ ...at, text: 'Ad' }, 'Bo'), { text: 'Ad', shown: 'Bo', sent: null });
  // sent with spaces: the answer, trimmed, is taken
  assert.deepEqual(nameFieldTakes({ text: ' Bo ', shown: 'Ada', sent: 'Bo' }, 'Bo'), { text: 'Bo', shown: 'Bo', sent: 'Bo' });
  // sent, then typed on before the answer: the typing stays
  assert.deepEqual(nameFieldTakes({ text: 'Bob', shown: 'Ada', sent: 'Bo' }, 'Bo'), { text: 'Bob', shown: 'Bo', sent: 'Bo' });
  // emptied and sent (clearing it): the cleared name is taken
  assert.deepEqual(nameFieldTakes({ text: '  ', shown: 'Ada', sent: '' }, ''), { text: '', shown: '', sent: '' });
});

test('the store: a rename that finishes while a read is out keeps its answer, and the read the rest', async (t) => {
  const orgs = [{ id: 'o1', name: 'Personal', role: 'owner' }];
  let routes;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => Response.json(await routes[`${init.method ?? 'GET'} ${url}`]));
  // a read whose answers (with the names before) are held until opened
  const readHeld = () => {
    let open;
    const held = new Promise((resolve) => { open = resolve; });
    routes = {
      'GET /api/me': held.then(() => ({ ...ME, name: 'Old' })), 'GET /api/orgs': held.then(() => orgs),
      'GET /api/tokens?org=o1&entries=0': { tokens: 7, held: 0, entries: [] },
      'PATCH /api/me': { ...ME, name: 'New' }, 'PATCH /api/orgs/o1': { id: 'o1', name: 'Home', role: 'owner' },
    };
    return { read: loadProfile(), open };
  };
  const shown = () => { const { me, orgs: o, loading } = useProfile.getState(); return { name: me.name, orgs: o.map((x) => [x.name, x.tokens]), loading }; };
  useProfile.setState({ me: { ...ME, name: 'Old' }, orgs: [{ ...orgs[0], tokens: 5 }], loading: false, accountError: null, orgsError: null });

  // the user's name saved while the page is read again: the name stays the saved one; the balances are the read's
  let r = readHeld();
  assert.equal(await rename('New'), true);
  r.open();
  await r.read;
  assert.deepEqual(shown(), { name: 'New', orgs: [['Personal', 7]], loading: false });

  // an organization renamed while the page is read again: its name stays the saved one; the user's name is the read's
  r = readHeld();
  assert.equal(await renameOrg('o1', 'Home'), true);
  r.open();
  await r.read;
  assert.deepEqual(shown(), { name: 'Old', orgs: [['Home', 7]], loading: false });

  // a read with no rename during it is taken whole
  r = readHeld();
  r.open();
  await r.read;
  assert.deepEqual(shown(), { name: 'Old', orgs: [['Personal', 7]], loading: false });
});

test('the store: a deletion done ends its wait even where the page stays (no sign-in service to leave for); one not finished says what is left', async (t) => {
  const calls = [];
  let answer = { deleted: true, signIn: false };
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => { calls.push([`${init.method} ${url}`, JSON.parse(init.body)]); return Response.json(answer); });
  assert.equal(await deleteAccount(), false);
  assert.deepEqual([useProfile.getState().deleting, useProfile.getState().deleteError], [false, SIGN_IN_KEPT]);
  // said in the tile, over the final button, which stays on with the email typed
  assert.match(render({ deleteError: SIGN_IN_KEPT }), /class="tile span-12 delete-account"><div class="tile__head"><div class="tile__title"><p class="status-note">.*Sign-in not removed<\/p>/);
  answer = { deleted: true, signIn: true };
  assert.equal(await deleteAccount(), true);
  assert.deepEqual([useProfile.getState().deleting, useProfile.getState().deleteError], [false, null]);
  assert.deepEqual(calls, Array(2).fill(['DELETE /api/me', { confirm: 'delete' }]));
});
