// The profile's organizations with paid plans (src/features/profile/ProfilePage.jsx, src/state/profile.js;
// server/billing.js) as static markup, with fixtures in place of the server's answers: with billing off, no plan
// column; with it on, each organization's plan (free, paid monthly or annual with its renewal date, a mark when past
// due or unpaid), and for its owners and admins one action, Upgrade with its interval or Billing, which members do not
// get. Then the store: Upgrade and Billing leave for the address the server answers, and the return from Checkout
// reads the organizations again until the plan has changed.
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

const { ProfileFrame } = await import('../src/features/profile/ProfilePage.jsx');
const { CHECKOUT_READS, followCheckout, openBilling, upgrade, useProfile } = await import('../src/state/profile.js');

const ME = { id: 'sub-1', name: 'Ada Lovelace', created: '2026-11-01T00:00:00.000Z' };
const render = (props) => renderToStaticMarkup(createElement(ProfileFrame, { email: 'ada@example.com', me: ME, orgs: [], loading: false, ...props }));
const head = (html) => [...html.match(/<thead>(.*?)<\/thead>/)[1].matchAll(/<th[^>]*>([^<]*)<\/th>|<th\/>/g)].map((m) => m[1] ?? '');
const rows = (html) => [...html.matchAll(/<tbody>(.*?)<\/tbody>/g)].flatMap((m) => [...m[1].matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((r) => r[1]));
const cells = (row) => [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>|<td[^>]*\/>/g)].map((m) => m[1] ?? '');
const words = (html) => html.replace(/<option[^>]*>[^<]*<\/option>/g, '').replace(/<[^>]+>/g, '');
const buttons = (html) => [...html.matchAll(/<button [^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
const day = (iso) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));

const RENEWS = '2026-12-23T09:00:00.000Z';
const plan = (o) => ({ plan: 'free', status: null, interval: null, renews: null, ends: null, subscribed: false, tokens: 100, ...o });
const ORGS = [
  plan({ id: 'o1', name: 'Personal', role: 'owner' }),
  plan({ id: 'o2', name: 'Acme', role: 'admin', plan: 'paid', status: 'active', interval: 'month', renews: RENEWS, subscribed: true, tokens: 2000 }),
  plan({ id: 'o3', name: 'Lab', role: 'owner', plan: 'paid', status: 'past_due', interval: 'year', renews: RENEWS, subscribed: true }),
  plan({ id: 'o4', name: 'Shop', role: 'owner', status: 'unpaid', interval: 'month', renews: RENEWS, subscribed: true }),
];

test('billing off: the organizations have no plan column and no actions, whatever the server sent', () => {
  const html = render({ orgs: ORGS });
  assert.deepEqual(head(html), ['Name', 'Role', 'Tokens']);
  assert.ok(rows(html).every((r) => cells(r).length === 3));
  assert.ok(!/Upgrade|Billing|Free|Paid|<select/.test(html));
});

test('billing on, an owner or admin: the plan, its renewal date, a mark when past due or unpaid, and one action each', () => {
  const html = render({ orgs: ORGS, billing: true });
  assert.deepEqual(head(html), ['Name', 'Role', 'Plan', 'Period', 'Tokens', '']);
  assert.match(html, /<th scope="col">Plan<\/th><th scope="col" class="num">Period<\/th><th scope="col" class="num">Tokens<\/th><th><\/th>/);
  const [free, paid, pastDue, unpaid] = rows(html);
  // free: Upgrade, with Monthly or Annual picked beside it (monthly first), and no date
  assert.deepEqual(cells(free).slice(1, 5).map(words), ['Owner', 'Free', '', '100']);
  assert.match(free, /<td class="orgs__billing"><span class="orgs__upgrade"><span class="ctl-wrap ctl-wrap--select ctl-wrap--compact"><select class="ctl" aria-label="Personal: billing interval"><option value="month" selected="">Monthly<\/option><option value="year">Annual<\/option><\/select><\/span><button type="button" class="btn btn--sm">Upgrade<\/button><\/span><\/td>$/);
  // paid, monthly: the date it renews, and Billing
  assert.deepEqual(cells(paid).slice(1, 5).map(words), ['Admin', 'Paid, monthly', `Renews ${day(RENEWS)}`, '2000']);
  assert.match(paid, /<td class="orgs__billing"><button type="button" class="btn btn--sm">Billing<\/button><\/td>$/);
  assert.ok(!paid.includes('class="status'));
  // past due: still paid, with a warning mark before it
  assert.match(cells(pastDue)[2], /^<span class="status status--warn status--sm" role="img" aria-label="Past due" title="Past due">.*<\/span>Paid, annual$/);
  assert.deepEqual(buttons(pastDue).filter(Boolean), ['Billing']);
  // unpaid: back to free, marked, and the subscription is still there to be put right in Billing
  assert.match(cells(unpaid)[2], /^<span class="status status--crit status--sm" role="img" aria-label="Unpaid" title="Unpaid">.*<\/span>Free$/);
  assert.equal(words(cells(unpaid)[3]), '');
  assert.deepEqual(buttons(unpaid).filter(Boolean), ['Billing']);
  // cancelled in the portal: still paid until it ends, the date it ends in place of the renewal, and Billing to resume
  const ENDS = '2026-12-20T09:00:00.000Z';
  const [ending] = rows(render({ orgs: [{ ...ORGS[1], ends: ENDS }], billing: true }));
  assert.deepEqual(cells(ending).slice(2, 4).map(words), ['Paid, monthly', `Ends ${day(ENDS)}`]);
  assert.ok(!words(ending).includes('Renews'));
  assert.deepEqual(buttons(ending).filter(Boolean), ['Billing']);
  // one action per organization, and none of them sentences
  assert.deepEqual(buttons(html.match(/<tbody>.*<\/tbody>/)[0]), ['Upgrade', 'Billing', 'Billing', 'Billing']);
  // while one is being asked for, every action waits
  const busy = render({ orgs: ORGS, billing: true, billingOrg: 'o1' });
  assert.equal(busy.match(/class="btn btn--sm" disabled="">(Upgrade|Billing)</g).length, 4);
});

test('billing on, a member: the plan and its marks, without an action', () => {
  const orgs = ORGS.map((o) => ({ ...o, role: 'member' }));
  const html = render({ orgs, billing: true });
  const [free, paid, pastDue] = rows(html);
  assert.deepEqual(cells(free).map(words), ['Personal', 'Member', 'Free', '', '100', '']);
  assert.deepEqual(cells(paid).map(words), ['Acme', 'Member', 'Paid, monthly', `Renews ${day(RENEWS)}`, '2000', '']);
  assert.match(cells(pastDue)[2], /aria-label="Past due".*Paid, annual$/);
  assert.ok(rows(html).every((r) => r.endsWith('<td class="orgs__billing"></td>')));
  assert.ok(!/<select|Upgrade|Billing</.test(html));
});

test('billing on, before the first read: the plan\'s columns are there, waiting', () => {
  const html = render({ orgs: null, loading: true, billing: true });
  assert.deepEqual(head(html), ['Name', 'Role', 'Plan', 'Period', 'Tokens', '']);
  const [row] = rows(html);
  assert.equal(cells(row).length, 6);
  assert.equal(row.match(/<span class="ph"/g).length, 5);
});

// fetch, answered by method and path (a prefix ending in * matches the rest): a value is sent as JSON, an Error as a
// 400 with its message, a function is called for each request
const reply = (routes, calls) => async (url, init = {}) => {
  const key = `${init.method ?? 'GET'} ${url}`;
  calls.push([key, init.body && JSON.parse(init.body)]);
  const hit = Object.keys(routes).find((k) => k === key || (k.endsWith('*') && key.startsWith(k.slice(0, -1))));
  if (!hit) assert.fail(key);
  const value = typeof routes[hit] === 'function' ? routes[hit]() : routes[hit];
  return value instanceof Error ? Response.json({ error: value.message }, { status: 400 }) : Response.json(value);
};
// the address bar: where the page went, and what took the place of the address
const page = (t, search = '') => {
  const at = { left: null, replaced: [] };
  globalThis.window = {
    location: { pathname: '/profile', search, hash: '', assign: (url) => { at.left = url; } },
    history: { replaceState: (state, title, path) => { at.replaced.push(path); } },
  };
  globalThis.location = globalThis.window.location;
  t.after(() => { delete globalThis.window; delete globalThis.location; });
  return at;
};

test('the store: Upgrade and Billing ask the server, then leave for the address it answers; a refusal is said in the tile', async (t) => {
  const at = page(t), calls = [];
  t.mock.method(globalThis, 'fetch', reply({
    'POST /api/billing/checkout': { url: 'https://checkout.stripe.com/c/pay/cs_1' },
    'POST /api/billing/portal': new Error('Only an owner or an admin manages billing.'),
  }, calls));
  assert.equal(await upgrade('o1', 'year'), true);
  assert.deepEqual(calls, [['POST /api/billing/checkout', { org: 'o1', interval: 'year' }]]);
  assert.equal(at.left, 'https://checkout.stripe.com/c/pay/cs_1');
  assert.equal(useProfile.getState().billingOrg, null);
  at.left = null;
  assert.equal(await openBilling('o2'), false);
  assert.deepEqual(calls.at(-1), ['POST /api/billing/portal', { org: 'o2' }]);
  assert.equal(at.left, null);
  assert.deepEqual([useProfile.getState().orgsError, useProfile.getState().billingOrg], ['Only an owner or an admin manages billing.', null]);
});

test('back from Checkout: the query leaves the address, and the organizations are read again until one is subscribed, five times at most', async (t) => {
  assert.deepEqual(CHECKOUT_READS, { times: 5, every: 2000 });
  // not a return from Checkout: nothing
  page(t, '?other=1');
  assert.equal(await followCheckout({ wait: () => assert.fail('no wait') }), false);

  const at = page(t, '?billing=done&tab=orgs'), calls = [], waits = [];
  let reads = 0;
  const orgs = () => (++reads < 3 ? [plan({ id: 'o1', name: 'Personal', role: 'owner' })]
    : [plan({ id: 'o1', name: 'Personal', role: 'owner', plan: 'paid', status: 'active', interval: 'month', renews: RENEWS, subscribed: true })]);
  t.mock.method(globalThis, 'fetch', reply({ 'GET /api/me': ME, 'GET /api/orgs': orgs, 'GET /api/tokens?org=o1*': { tokens: 100, held: 0, entries: [] } }, calls));
  useProfile.setState({ orgs: null });
  assert.equal(await followCheckout({ wait: async (ms) => { waits.push(ms); } }), true);
  // (the address keeps anything else it had)
  assert.deepEqual(at.replaced, ['/profile?tab=orgs']);
  // the first read sets what is compared with; the third finds it subscribed, and the reads stop
  assert.equal(reads, 3);
  assert.deepEqual(waits, [2000, 2000, 2000]);
  assert.equal(useProfile.getState().orgs[0].plan, 'paid');

  // Stripe slower than that: five reads, then it stops
  reads = -100;
  waits.length = 0;
  page(t, '?billing=done');
  assert.equal(await followCheckout({ wait: async (ms) => { waits.push(ms); } }), true);
  assert.equal(waits.length, 5);
  assert.equal(reads, -95);
});
