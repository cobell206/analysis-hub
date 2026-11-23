// Paid plans on the hosted service (server/billing.js), over HTTP with an in-memory database and a stand-in for
// Stripe's API (nothing calls Stripe): the configuration, all or none; the webhook's signature; each event moving an
// organization's plan, a replay doing nothing and a paid invoice granting its tokens once; Checkout and the portal as
// Stripe would be asked for them, for owners and admins only, and not twice for one subscription; the free plan's
// monthly tokens; deleting an account cancelling its organizations' subscriptions; and the server with billing off.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth } from '../server/auth.js';
import { TOKEN_DEFAULTS, billingConfig, createBilling, planTokens, signatureError, stripeForm, stripeSignature } from '../server/billing.js';
import { mountHosted } from '../server/hosted.js';
import { openDb } from '../server/pg.js';
import { createWorkspace } from '../server/workspace.js';

const issuer = 'https://issuer.example', resource = 'https://designer.example/mcp';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] });
const token = (sub) => new SignJWT({ sub, username: sub, token_use: 'access' }).setProtectedHeader({ alg: 'RS256', kid: 'test' })
  .setIssuer(issuer).setAudience(resource).setExpirationTime('5m').sign(privateKey);
const ENV = { STRIPE_SECRET_KEY: 'sk_test_key', STRIPE_WEBHOOK_SECRET: 'whsec_test_secret', STRIPE_PRICE_MONTHLY: 'price_month', STRIPE_PRICE_ANNUAL: 'price_year' };
const SECRET = ENV.STRIPE_WEBHOOK_SECRET, cfg = billingConfig(ENV);
const auth = hostedAuth(authConfig({ AUTH_ISSUER: issuer, MCP_URL: resource, AUTH_CLIENT_ID: 'page', AUTH_DOMAIN: 'https://sign-in.example' }), keys);

// Stripe's side: every request as { method, path, auth, key, form }, answered by `answer` (by method and path)
const stripe = { calls: [], answer: null };
const reset = (answer) => { stripe.calls = []; stripe.answer = answer; };
let made = 0;
const ANSWERS = (method, path) => {
  if (method === 'POST' && path === '/v1/customers') return { id: `cus_${++made}` };
  if (method === 'POST' && path === '/v1/checkout/sessions') return { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' };
  if (method === 'POST' && path === '/v1/billing_portal/sessions') return { id: 'bps_1', url: 'https://billing.stripe.com/p/session/bps_1' };
  if (method === 'DELETE' && path.startsWith('/v1/subscriptions/')) return { id: path.split('/').pop(), status: 'canceled' };
  return null;
};
const stripeFetch = async (url, init) => {
  const u = new URL(url), headers = init.headers;
  stripe.calls.push({ method: init.method, path: u.pathname, origin: u.origin, auth: headers.Authorization, key: headers['Idempotency-Key'] ?? null,
    type: headers['Content-Type'] ?? null, form: init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null });
  const value = (stripe.answer ?? ANSWERS)(init.method, u.pathname);
  if (value instanceof Response) return value;
  return value ? Response.json(value) : Response.json({ error: { message: 'No such thing' } }, { status: 404 });
};

const db = await openDb(), workspace = createWorkspace(db);
const deleteSignIn = async () => {};
const listen = async (options) => {
  const app = express();
  await mountHosted(app, db, workspace, auth, { deleteSignIn, ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
};
const [on, off] = [await listen({ billing: cfg, stripeFetch }), await listen()];
after(async () => { on.close(); off.close(); await db.close(); });
const apiOn = (server) => async (path, bearer, method = 'GET', body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: {
    ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const [api, apiOff] = [apiOn(on), apiOn(off)];

// A webhook delivery: the event as Stripe signs it (or with what signs it changed)
const T = () => Math.floor(Date.now() / 1000);
const deliver = async (event, { secret = SECRET, t = T(), header, body = JSON.stringify(event), server = on } = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/stripe/webhook`, { method: 'POST', body,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(header === null ? {} : { 'Stripe-Signature': header ?? stripeSignature(body, secret, t) }) } });
  return { status: res.status, body: await res.json() };
};
let events = 0;
const event = (type, object, created = T()) => ({ id: `evt_${++events}`, object: 'event', type, created, data: { object } });
const DAY = 86400;
const subscription = (id, customer, status, { interval = 'month', end = T() + 30 * DAY, metadata = {}, basil = false } = {}) => ({
  id, object: 'subscription', customer, status, metadata,
  ...(basil ? {} : { current_period_end: end }),
  items: { data: [{ price: { id: interval === 'year' ? 'price_year' : 'price_month', recurring: { interval } }, ...(basil ? { current_period_end: end } : {}) }] },
});
const billingOf = async (org) => (await db.query(`SELECT plan, stripe_customer, stripe_subscription, billing_status,
  billing_interval, billing_period_end FROM orgs WHERE id = $1`, [org]))[0];
const grants = async (org) => (await db.query("SELECT delta, ref FROM token_ledger WHERE org_id = $1 AND kind = 'grant' ORDER BY created_at, ref", [org]))
  .map((g) => [g.ref, Number(g.delta)]);
const freeRef = () => `free:${new Date().toISOString().slice(0, 7)}`;
// a user's own organization, set up by their first call
const personal = async (user) => { const bearer = await token(user); const [org] = (await api('/orgs', bearer)).body; return { bearer, org }; };

test('the configuration: all four STRIPE_* or none, a clear message for a partial set; the plans\' tokens from env or their defaults', () => {
  assert.equal(billingConfig({}), null);
  assert.deepEqual(cfg, { secretKey: 'sk_test_key', webhookSecret: SECRET, prices: { month: 'price_month', year: 'price_year' },
    tokens: { free: 100, month: 2000, year: 24000 } });
  assert.throws(() => billingConfig({ ...ENV, STRIPE_PRICE_ANNUAL: '' }), /^Error: Billing needs all of STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_ANNUAL, or none of them: STRIPE_PRICE_ANNUAL is not set\.$/);
  assert.throws(() => billingConfig({ STRIPE_SECRET_KEY: 'sk' }), /STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_ANNUAL are not set/);
  assert.deepEqual(TOKEN_DEFAULTS, { BILLING_TOKENS_FREE: 100, BILLING_TOKENS_MONTH: 2000, BILLING_TOKENS_YEAR: 24000 });
  assert.deepEqual(planTokens({ BILLING_TOKENS_FREE: '0', BILLING_TOKENS_MONTH: '500', BILLING_TOKENS_YEAR: '' }), { free: 0, month: 500, year: 24000 });
  for (const bad of ['-1', '1.5', 'lots']) assert.throws(() => planTokens({ BILLING_TOKENS_MONTH: bad }), /BILLING_TOKENS_MONTH must be a whole number/);
  // Stripe's form encoding, nested
  assert.equal(decodeURIComponent(stripeForm({ a: 1, line_items: [{ price: 'p', quantity: 1 }], m: { org_id: 'o' }, skip: null }).toString()),
    'a=1&line_items[0][price]=p&line_items[0][quantity]=1&m[org_id]=o');
});

test('the signature: valid; any of several v1 values; refused for the wrong secret, a stale or future time, a tampered body, or none', () => {
  const body = Buffer.from('{"id":"evt_x"}'), now = 1_800_000_000;
  const good = stripeSignature(body, SECRET, now), v1 = good.split('v1=')[1];
  assert.match(good, /^t=1800000000,v1=[0-9a-f]{64}$/);
  assert.equal(signatureError(body, good, SECRET, { now }), null);
  // within the tolerance either way, and several v1 values (a secret being rolled) with one that matches
  assert.equal(signatureError(body, good, SECRET, { now: now + 300 }), null);
  const other = stripeSignature(body, 'whsec_old', now).split('v1=')[1];
  assert.equal(signatureError(body, `t=${now},v1=${other},v0=abc,v1=${v1}`, SECRET, { now }), null);
  assert.equal(signatureError(body, `t=${now},v1=${other}`, SECRET, { now }), 'no signature matches');
  assert.equal(signatureError(body, stripeSignature(body, 'whsec_wrong', now), SECRET, { now }), 'no signature matches');
  assert.equal(signatureError(body, good, SECRET, { now: now + 301 }), 'timestamp outside the tolerance');
  assert.equal(signatureError(body, good, SECRET, { now: now - 301 }), 'timestamp outside the tolerance');
  assert.equal(signatureError(Buffer.from('{"id":"evt_y"}'), good, SECRET, { now }), 'no signature matches');
  for (const header of [undefined, '', `v1=${v1}`, `t=${now}`, `t=soon,v1=${v1}`]) assert.notEqual(signatureError(body, header, SECRET, { now }), null, header);
  // (a v1 that is not 64 hex digits is no match, not an error)
  assert.equal(signatureError(body, `t=${now},v1=${v1.slice(2)}`, SECRET, { now }), 'no signature matches');
});

test('the webhook over HTTP: 400 for a bad signature, nothing recorded; 200 for a good one, and an unknown event ignored', async () => {
  const e = event('customer.created', { id: 'cus_nobody' });
  for (const opts of [{ secret: 'whsec_wrong' }, { t: T() - 301 }, { header: null }, { body: JSON.stringify({ ...e, type: 'invoice.paid' }), header: stripeSignature(JSON.stringify(e), SECRET) }]) {
    const r = await deliver(e, opts);
    assert.equal(r.status, 400, JSON.stringify(opts));
    assert.match(r.body.error, /^Signature: /);
  }
  assert.equal((await db.query('SELECT 1 FROM stripe_events WHERE id = $1', [e.id])).length, 0);
  assert.deepEqual(await deliver(e), { status: 200, body: { received: true } });
  assert.equal((await db.query('SELECT type FROM stripe_events WHERE id = $1', [e.id]))[0].type, 'customer.created');
  // signed, but not an event
  assert.equal((await deliver({ hello: 'world' })).status, 400);
});

test('checkout: a customer made once with the org in its metadata, then a Checkout Session as Stripe expects it; annual too', async () => {
  reset();
  const { bearer, org } = await personal('owen');
  const r = await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  assert.deepEqual(r, { status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_1' } });
  const [customer, session] = stripe.calls;
  assert.deepEqual([customer.method, customer.origin, customer.path, customer.auth, customer.type, customer.key, customer.form],
    ['POST', 'https://api.stripe.com', '/v1/customers', 'Bearer sk_test_key', 'application/x-www-form-urlencoded', `customer-${org.id}`, { 'metadata[org_id]': org.id }]);
  const cus = (await billingOf(org.id)).stripe_customer;
  assert.match(cus, /^cus_\d+$/);
  assert.deepEqual([session.method, session.path, session.auth], ['POST', '/v1/checkout/sessions', 'Bearer sk_test_key']);
  assert.match(session.key, /^checkout-[0-9a-f-]{36}$/);
  assert.deepEqual(session.form, {
    mode: 'subscription', customer: cus, client_reference_id: org.id,
    'line_items[0][price]': 'price_month', 'line_items[0][quantity]': '1',
    success_url: 'https://designer.example/profile?billing=done', cancel_url: 'https://designer.example/profile',
    'metadata[org_id]': org.id, 'subscription_data[metadata][org_id]': org.id,
  });
  // again, annual: the same customer, a new key
  reset();
  assert.equal((await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'year' })).status, 200);
  assert.deepEqual(stripe.calls.map((c) => c.path), ['/v1/checkout/sessions']);
  assert.equal(stripe.calls[0].form['line_items[0][price]'], 'price_year');
  assert.notEqual(stripe.calls[0].key, session.key);
  // nothing to Stripe for a bad interval
  reset();
  for (const interval of [undefined, 'week', 'Month']) assert.equal((await api('/billing/checkout', bearer, 'POST', { org: org.id, interval })).status, 400);
  assert.deepEqual(stripe.calls, []);
});

test('checkout and the portal: owners and admins only (a member 403, anyone else 404); the portal needs a customer', async () => {
  const { bearer: olga, org } = await personal('olga');
  const [mia, ada, eve] = await Promise.all(['mia', 'ada', 'eve'].map(token));
  await workspace.setMember('olga', org.id, 'mia', 'member');
  await workspace.setMember('olga', org.id, 'ada', 'admin');
  reset();
  for (const path of ['/billing/checkout', '/billing/portal']) {
    assert.deepEqual(await api(path, mia, 'POST', { org: org.id, interval: 'month' }), { status: 403, body: { error: 'Only an owner or an admin manages billing.' } });
    assert.deepEqual(await api(path, eve, 'POST', { org: org.id, interval: 'month' }), { status: 404, body: { error: 'No such organization.' } });
    assert.equal((await api(path, undefined, 'POST', { org: org.id })).status, 401);
  }
  assert.deepEqual(await api('/billing/portal', olga, 'POST', { org: org.id }), { status: 409, body: { error: 'No billing yet: upgrade first.' } });
  assert.deepEqual(stripe.calls, []);
  // an admin may
  assert.equal((await api('/billing/checkout', ada, 'POST', { org: org.id, interval: 'year' })).status, 200);
  reset();
  const portal = await api('/billing/portal', ada, 'POST', { org: org.id });
  assert.deepEqual(portal, { status: 200, body: { url: 'https://billing.stripe.com/p/session/bps_1' } });
  const [call] = stripe.calls;
  assert.deepEqual([call.method, call.path, call.auth, call.form],
    ['POST', '/v1/billing_portal/sessions', 'Bearer sk_test_key', { customer: (await billingOf(org.id)).stripe_customer, return_url: 'https://designer.example/profile' }]);
  assert.match(call.key, /^portal-[0-9a-f-]{36}$/);
});

test('Stripe not answering: a 5xx sent once more with the same key, then a 502 with nothing said of Stripe\'s answer', async (t) => {
  const { bearer, org } = await personal('sid');
  const logged = t.mock.method(console, 'error', () => {});
  let failures = 1;
  reset((method, path) => (path === '/v1/customers' && failures-- > 0 ? new Response('{}', { status: 503 }) : ANSWERS(method, path)));
  assert.equal((await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' })).status, 200);
  assert.deepEqual(stripe.calls.map((c) => [c.path, c.key]), [['/v1/customers', `customer-${org.id}`], ['/v1/customers', `customer-${org.id}`], ['/v1/checkout/sessions', stripe.calls[2].key]]);
  reset(() => Response.json({ error: { message: 'Invalid API Key provided: sk_test_***' } }, { status: 401 }));
  assert.deepEqual(await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' }), { status: 502, body: { error: 'The payment service did not answer. Try again.' } });
  assert.equal(stripe.calls.length, 1);
  assert.match(logged.mock.calls.at(-1).arguments.join(' '), /billing: checkout: Stripe answered 401: Invalid API Key/);
});

test('events move the plan: checkout links the subscription, then created, updated, past due, unpaid and deleted', async () => {
  reset();
  const { bearer, org } = await personal('pat');
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  const cus = (await billingOf(org.id)).stripe_customer, end = T() + 30 * DAY, t0 = T();
  assert.deepEqual(await billingOf(org.id), { plan: null, stripe_customer: cus, stripe_subscription: null, billing_status: null, billing_interval: null, billing_period_end: null });

  await deliver(event('checkout.session.completed', { id: 'cs_1', object: 'checkout.session', mode: 'subscription', customer: cus, subscription: 'sub_1', client_reference_id: org.id }, t0));
  assert.deepEqual(await billingOf(org.id), { plan: null, stripe_customer: cus, stripe_subscription: 'sub_1', billing_status: null, billing_interval: null, billing_period_end: null });
  // created incomplete, updated active, in the same second, the updated one first: active stays
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'active', { end }), t0 + 1));
  await deliver(event('customer.subscription.created', subscription('sub_1', cus, 'incomplete', { end }), t0 + 1));
  const paid = { plan: 'paid', stripe_customer: cus, stripe_subscription: 'sub_1', billing_status: 'active', billing_interval: 'month', billing_period_end: new Date(end * 1000) };
  assert.deepEqual(await billingOf(org.id), paid);
  // the org as the page reads it
  const [listed] = (await api('/orgs', bearer)).body;
  assert.deepEqual(listed, { id: org.id, name: 'Personal', role: 'owner', plan: 'paid', status: 'active', interval: 'month', renews: new Date(end * 1000).toISOString(), ends: null, subscribed: true });
  // subscribed: Checkout again is a 409 that points to Billing, and Stripe is not asked
  reset();
  assert.deepEqual(await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'year' }), { status: 409, body: { error: 'Already subscribed: manage it in Billing.', portal: true } });
  assert.deepEqual(stripe.calls, []);

  // a renewal fails: past due, still paid (the invoice's event, then the subscription's)
  await deliver(event('invoice.payment_failed', { id: 'in_f', object: 'invoice', customer: cus, subscription: 'sub_1' }, t0 + 10));
  assert.deepEqual(await billingOf(org.id), { ...paid, billing_status: 'past_due' });
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'past_due', { end }), t0 + 11));
  assert.deepEqual(await billingOf(org.id), { ...paid, billing_status: 'past_due' });
  // an older event arriving late changes nothing
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'active', { end }), t0 + 5));
  assert.equal((await billingOf(org.id)).billing_status, 'past_due');
  // unpaid: back to free, still subscribed (its owners fix it in the portal)
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'unpaid', { end }), t0 + 20));
  assert.deepEqual(await billingOf(org.id), { ...paid, plan: 'free', billing_status: 'unpaid' });
  assert.deepEqual((await api('/orgs', bearer)).body[0].subscribed, true);
  // paid again, annual now, the period's end on its items (Stripe's API from 2025-03-31)
  const yearEnd = T() + 365 * DAY;
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'active', { interval: 'year', end: yearEnd, basil: true }), t0 + 30));
  assert.deepEqual(await billingOf(org.id), { ...paid, billing_interval: 'year', billing_period_end: new Date(yearEnd * 1000) });
  // deleted: free, and it stays ended whatever comes later for it
  await deliver(event('customer.subscription.deleted', subscription('sub_1', cus, 'canceled', { interval: 'year', end: yearEnd }), t0 + 40));
  assert.deepEqual(await billingOf(org.id), { ...paid, plan: 'free', billing_status: 'canceled', billing_interval: 'year', billing_period_end: new Date(yearEnd * 1000) });
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'active', { end }), t0 + 50));
  assert.equal((await billingOf(org.id)).billing_status, 'canceled');
  assert.deepEqual((await api('/orgs', bearer)).body[0], { ...listed, plan: 'free', status: 'canceled', interval: 'year', renews: new Date(yearEnd * 1000).toISOString(), subscribed: false });

  // a new subscription after it: Checkout is open again, and the new one's events set the plan
  assert.equal((await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' })).status, 200);
  await deliver(event('checkout.session.completed', { id: 'cs_2', object: 'checkout.session', mode: 'subscription', customer: cus, subscription: 'sub_2', client_reference_id: org.id }, t0 + 60));
  // a late event of the old one, newer than the last one applied, before the new one's own events: it is not the
  // org's subscription any more, so it changes nothing
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'canceled', { interval: 'year', end: yearEnd }), t0 + 45));
  assert.deepEqual([(await billingOf(org.id)).stripe_subscription, (await billingOf(org.id)).billing_status], ['sub_2', null]);
  await deliver(event('customer.subscription.created', subscription('sub_2', cus, 'active', { end }), t0 + 60));
  assert.deepEqual(await billingOf(org.id), { ...paid, stripe_subscription: 'sub_2' });
  // and a late event of the old one does not touch it
  await deliver(event('customer.subscription.updated', subscription('sub_1', cus, 'canceled', { end }), t0 + 70));
  assert.deepEqual(await billingOf(org.id), { ...paid, stripe_subscription: 'sub_2' });
});

test('a subscription cancelled at its period end, or at a set time, ends then instead of renewing; resumed, it renews again', async () => {
  const { bearer, org } = await personal('cara');
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  const cus = (await billingOf(org.id)).stripe_customer, end = T() + 30 * DAY, t0 = T();
  const listed = async () => { const [o] = (await api('/orgs', bearer)).body; return [o.plan, o.subscribed, o.renews, o.ends]; };
  const at = (s) => new Date(s * 1000).toISOString();
  await deliver(event('customer.subscription.created', subscription('sub_c', cus, 'active', { end }), t0));
  assert.deepEqual(await listed(), ['paid', true, at(end), null]);
  // cancelled in the portal at the period's end: still paid until then, and it ends rather than renews
  await deliver(event('customer.subscription.updated', { ...subscription('sub_c', cus, 'active', { end }), cancel_at_period_end: true, cancel_at: null }, t0 + 1));
  assert.deepEqual(await listed(), ['paid', true, at(end), at(end)]);
  // at a set time (cancel_at, as Stripe's API from 2025-03-31 has the portal set it)
  await deliver(event('customer.subscription.updated', { ...subscription('sub_c', cus, 'active', { end, basil: true }), cancel_at_period_end: false, cancel_at: end - DAY }, t0 + 2));
  assert.deepEqual(await listed(), ['paid', true, at(end), at(end - DAY)]);
  // resumed: it renews again
  await deliver(event('customer.subscription.updated', { ...subscription('sub_c', cus, 'active', { end }), cancel_at_period_end: false, cancel_at: null }, t0 + 3));
  assert.deepEqual(await listed(), ['paid', true, at(end), null]);
  // cancelled, then ended: free, and nothing ends any more
  await deliver(event('customer.subscription.updated', { ...subscription('sub_c', cus, 'active', { end }), cancel_at_period_end: true }, t0 + 4));
  await deliver(event('customer.subscription.deleted', { ...subscription('sub_c', cus, 'canceled', { end }), cancel_at_period_end: true }, t0 + 5));
  assert.deepEqual(await listed(), ['free', false, at(end), null]);
});

// An invoice as Stripe sends it for a subscription: why it was made, what was paid, its own period (a renewal's is the
// period before; one made at once has none) and its lines, each a price for a period, prorations marked
const periodLine = (interval, start, { proration = false, amount = 500, basil = false } = {}) => {
  const price = interval === 'year' ? 'price_year' : 'price_month', period = { start, end: start + (interval === 'year' ? 365 : 30) * DAY };
  return basil ? { amount, period, pricing: { price_details: { price } }, parent: { subscription_item_details: { proration } } }
    : { amount, period, proration, price: { id: price, recurring: { interval } } };
};
const invoice = (id, customer, sub, { reason = 'subscription_create', paid = 500, start = T(), end = start, lines, basil = false } = {}) => ({
  id, object: 'invoice', customer, billing_reason: reason, amount_paid: paid, period_start: start, period_end: end, created: end,
  ...(basil ? { parent: { subscription_details: { subscription: sub } } } : { subscription: sub }),
  lines: { data: lines ?? [periodLine('month', end)] },
});

test('invoice.paid: tokens follow money paid, once per invoice, for the period an invoice starts, of the org\'s own subscription', async (t) => {
  const { bearer, org } = await personal('ivy');
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  const cus = (await billingOf(org.id)).stripe_customer, now = T();
  await deliver(event('customer.subscription.created', subscription('sub_i', cus, 'active')));
  const before = await grants(org.id);
  assert.deepEqual(before, [[freeRef(), 100]]);
  // the first invoice: the month's tokens, once, however often it is sent
  const paid = event('invoice.paid', invoice('in_1', cus, 'sub_i'));
  assert.deepEqual(await deliver(paid), { status: 200, body: { received: true } });
  await deliver(paid);
  await deliver({ ...paid, id: 'evt_again' });
  assert.deepEqual(await grants(org.id), [...before, ['invoice:in_1', 2000]]);
  assert.equal((await api(`/tokens?org=${org.id}`, bearer)).body.tokens, 2100);
  // a renewal: its own period is the month before, and its line's starts at that period's end
  await deliver(event('invoice.paid', invoice('in_cycle', cus, 'sub_i', { reason: 'subscription_cycle', start: now - 30 * DAY, end: now })));
  assert.deepEqual((await grants(org.id)).at(-1), ['invoice:in_cycle', 2000]);

  // monthly to annual (Stripe's API from 2025-03-31): the unused month's credit first, then the year, which starts at
  // once; the year's tokens, once
  const switched = event('invoice.paid', invoice('in_year', cus, 'sub_i', { reason: 'subscription_update', paid: 5600, start: now, basil: true,
    lines: [periodLine('month', now, { proration: true, amount: -400, basil: true }), periodLine('year', now, { amount: 6000, basil: true })] }));
  await deliver(switched);
  await deliver({ ...switched, id: 'evt_year_again' });
  assert.deepEqual((await grants(org.id)).slice(-1), [['invoice:in_year', 24000]]);
  const count = (await grants(org.id)).length;
  // annual to monthly, the year's credit covering the month: nothing paid, no tokens
  await deliver(event('invoice.paid', invoice('in_zero', cus, 'sub_i', { reason: 'subscription_update', paid: 0,
    lines: [periodLine('year', now, { proration: true, amount: -5000 }), periodLine('month', now)] })));
  // a change within the month (a proration charge): the month's line started before the invoice, so no period started
  await deliver(event('invoice.paid', invoice('in_prorate', cus, 'sub_i', { reason: 'subscription_update', paid: 300,
    lines: [periodLine('month', now, { proration: true, amount: 300 }), periodLine('month', now - 10 * DAY)] })));
  // prorations alone
  await deliver(event('invoice.paid', invoice('in_only', cus, 'sub_i', { reason: 'subscription_update', paid: 300,
    lines: [periodLine('month', now, { proration: true, amount: 300 })] })));
  // an invoice not for a period (by hand), and one that is not a subscription's
  await deliver(event('invoice.paid', invoice('in_manual', cus, 'sub_i', { reason: 'manual' })));
  await deliver(event('invoice.paid', { ...invoice('in_none', cus, null), subscription: null }));
  // another subscription than the org's: warned, nothing
  const warned = t.mock.method(console, 'warn', () => {});
  await deliver(event('invoice.paid', invoice('in_other', cus, 'sub_other')));
  assert.match(warned.mock.calls.at(-1).arguments[0], /invoice in_other is for sub_other, not .*'s subscription sub_i; no tokens/);
  assert.equal((await grants(org.id)).length, count);

  // a replay does nothing even where the event alone would change something now
  const pastDue = event('customer.subscription.updated', subscription('sub_i', cus, 'past_due'));
  await deliver(pastDue);
  assert.equal((await billingOf(org.id)).billing_status, 'past_due');
  await db.run("UPDATE orgs SET billing_status = 'active', billing_event_at = NULL WHERE id = $1", [org.id]);
  assert.deepEqual(await deliver(pastDue), { status: 200, body: { received: true } });
  assert.equal((await billingOf(org.id)).billing_status, 'active');
});

test('invoice.paid before its subscription is linked: a 500 so Stripe sends it again, then granted; none for a deleted org', async (t) => {
  const { bearer, org } = await personal('una');
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  const cus = (await billingOf(org.id)).stripe_customer, logged = t.mock.method(console, 'error', () => {});
  const early = event('invoice.paid', invoice('in_u', cus, 'sub_u'));
  assert.equal((await deliver(early)).status, 500);
  assert.match(logged.mock.calls[0].arguments.join(' '), /subscription sub_u is not .* yet/);
  await deliver(event('checkout.session.completed', { id: 'cs_u', mode: 'subscription', customer: cus, subscription: 'sub_u', client_reference_id: org.id }));
  assert.deepEqual(await deliver(early), { status: 200, body: { received: true } });
  assert.deepEqual((await grants(org.id)).at(-1), ['invoice:in_u', 2000]);
  // a deleted (marked) organization is granted nothing
  await db.run('UPDATE orgs SET deleted_at = $2 WHERE id = $1', [org.id, new Date().toISOString()]);
  await deliver(event('invoice.paid', invoice('in_u2', cus, 'sub_u', { reason: 'subscription_cycle', start: T() - 30 * DAY, end: T() })));
  assert.deepEqual((await grants(org.id)).at(-1), ['invoice:in_u', 2000]);
});

test('two checkouts that both finish: the second subscription is cancelled at once, logged with both ids, and grants nothing', async (t) => {
  const { bearer, org } = await personal('duo');
  // (both opened before either finished)
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' });
  await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'year' });
  const cus = (await billingOf(org.id)).stripe_customer, warned = t.mock.method(console, 'warn', () => {});
  reset();
  await deliver(event('checkout.session.completed', { id: 'cs_a', mode: 'subscription', customer: cus, subscription: 'sub_a', client_reference_id: org.id }));
  assert.deepEqual(stripe.calls, []);
  assert.equal((await billingOf(org.id)).stripe_subscription, 'sub_a');
  await deliver(event('checkout.session.completed', { id: 'cs_b', mode: 'subscription', customer: cus, subscription: 'sub_b', client_reference_id: org.id }));
  assert.deepEqual(stripe.calls.map((c) => [c.method, c.path, c.auth]), [['DELETE', '/v1/subscriptions/sub_b', 'Bearer sk_test_key']]);
  assert.match(warned.mock.calls.at(-1).arguments[0], new RegExp(`${org.id} has subscription sub_a already; checkout cs_b made a second, sub_b, cancelled now\\. Refund sub_b's payment by hand\\.`));
  // the second one's events and paid invoice change nothing and grant nothing; the first one's set the plan
  await deliver(event('customer.subscription.created', subscription('sub_b', cus, 'active', { interval: 'year' })));
  await deliver(event('invoice.paid', invoice('in_b', cus, 'sub_b', { lines: [periodLine('year', T())] })));
  await deliver(event('customer.subscription.deleted', subscription('sub_b', cus, 'canceled', { interval: 'year' })));
  assert.deepEqual(await grants(org.id), [[freeRef(), 100]]);
  assert.deepEqual([(await billingOf(org.id)).stripe_subscription, (await billingOf(org.id)).billing_status], ['sub_a', null]);
  // Checkout is refused while the first one holds the org, even before its own events came
  assert.equal((await api('/billing/checkout', bearer, 'POST', { org: org.id, interval: 'month' })).status, 409);
  await deliver(event('customer.subscription.created', subscription('sub_a', cus, 'active')));
  await deliver(event('invoice.paid', invoice('in_a', cus, 'sub_a')));
  assert.deepEqual([(await billingOf(org.id)).plan, (await billingOf(org.id)).stripe_subscription], ['paid', 'sub_a']);
  assert.deepEqual(await grants(org.id), [[freeRef(), 100], ['invoice:in_a', 2000]]);
});

test('an event finds its organization by the stored customer, else by the metadata; one for no organization here is 200 and logged', async (t) => {
  const { org } = await personal('meta');
  // no customer stored yet: the subscription's metadata names the org, and links the customer
  await deliver(event('customer.subscription.created', subscription('sub_m', 'cus_meta', 'active', { metadata: { org_id: org.id } })));
  assert.deepEqual([(await billingOf(org.id)).plan, (await billingOf(org.id)).stripe_customer], ['paid', 'cus_meta']);
  // metadata naming an org that has another customer is not believed
  const { org: other } = await personal('other');
  await db.run("UPDATE orgs SET stripe_customer = 'cus_other' WHERE id = $1", [other.id]);
  const warned = t.mock.method(console, 'warn', () => {});
  const stray = event('customer.subscription.created', subscription('sub_x', 'cus_stranger', 'active', { metadata: { org_id: other.id } }));
  assert.deepEqual(await deliver(stray), { status: 200, body: { received: true } });
  assert.equal((await billingOf(other.id)).plan, null);
  assert.match(warned.mock.calls[0].arguments[0], new RegExp(`customer.subscription.created ${stray.id} names no organization here \\(customer cus_stranger\\)`));
  await deliver(event('invoice.paid', invoice('in_x', 'cus_unknown', 'sub_y')));
  assert.equal(warned.mock.calls.length, 2);
});

test('the free plan\'s tokens: granted once a month to each free organization when its members list them; none to a paid or a marked one', async () => {
  const { bearer, org } = await personal('fay');
  assert.deepEqual(await grants(org.id), [[freeRef(), 100]]);
  await api('/orgs', bearer);
  await Promise.all([api('/orgs', bearer), api('/orgs', bearer)]);
  assert.deepEqual(await grants(org.id), [[freeRef(), 100]]);
  assert.equal((await api(`/tokens?org=${org.id}`, bearer)).body.tokens, 100);
  // a paid organization, new this month, gets none
  const paid = await workspace.createOrg('fay', 'Paid Co');
  await db.run("UPDATE orgs SET plan = 'paid', billing_status = 'active' WHERE id = $1", [paid.id]);
  await api('/orgs', bearer);
  assert.deepEqual(await grants(paid.id), []);
  // only listing them grants it: a first call elsewhere, which picks the default organization, does not
  const gil = await token('gil');
  assert.equal((await api('/projects', gil)).status, 200);
  assert.equal((await api('/tokens', gil)).status, 200);
  const [{ org_id: gils }] = await db.query("SELECT org_id FROM members WHERE user_id = 'gil'");
  assert.deepEqual(await grants(gils), []);
  await api('/orgs', gil);
  assert.deepEqual(await grants(gils), [[freeRef(), 100]]);
  // an organization an account's deletion marked is not listed, and is granted nothing
  const marked = await workspace.createOrg('fay', 'Marked');
  await db.run('UPDATE orgs SET deleted_at = $2 WHERE id = $1', [marked.id, new Date().toISOString()]);
  assert.deepEqual((await api('/orgs', bearer)).body.map((o) => o.name), ['Personal', 'Paid Co']);
  assert.deepEqual(await grants(marked.id), []);
});

test('deleting an account cancels the subscription of each organization it deletes; a Stripe failure does not stop it, and the same call again retries it', async (t) => {
  const { bearer: dan, org } = await personal('dan');
  await db.run("UPDATE orgs SET plan = 'paid', stripe_customer = 'cus_dan', stripe_subscription = 'sub_dan', billing_status = 'active' WHERE id = $1", [org.id]);
  // a shared organization he leaves keeps its subscription
  const { org: team } = await personal('tia');
  await workspace.setMember('tia', team.id, 'dan', 'admin');
  await db.run("UPDATE orgs SET plan = 'paid', stripe_subscription = 'sub_team', billing_status = 'active' WHERE id = $1", [team.id]);
  reset();
  assert.deepEqual(await api('/me', dan, 'DELETE', { confirm: 'delete' }), { status: 200, body: { deleted: true, signIn: true, billing: true } });
  assert.deepEqual(stripe.calls.map((c) => [c.method, c.path, c.auth, c.form]), [['DELETE', '/v1/subscriptions/sub_dan', 'Bearer sk_test_key', null]]);
  assert.deepEqual([(await billingOf(org.id)).plan, (await billingOf(org.id)).billing_status], ['free', 'canceled']);
  assert.equal((await billingOf(team.id)).billing_status, 'active');

  // Stripe failing: the account is deleted all the same, billing false, logged
  const { bearer: fin, org: finOrg } = await personal('fin');
  await db.run("UPDATE orgs SET stripe_subscription = 'sub_fin', billing_status = 'past_due', plan = 'paid' WHERE id = $1", [finOrg.id]);
  const logged = t.mock.method(console, 'error', () => {});
  reset(() => Response.json({ error: { message: 'Stripe is down' } }, { status: 500 }));
  assert.deepEqual(await api('/me', fin, 'DELETE', { confirm: 'delete' }), { status: 200, body: { deleted: true, signIn: true, billing: false } });
  assert.equal(stripe.calls.length, 2);
  assert.ok((await db.query('SELECT deleted_at FROM users WHERE id = $1', ['fin']))[0].deleted_at);
  assert.equal((await billingOf(finOrg.id)).billing_status, 'past_due');
  assert.match(logged.mock.calls.map((c) => c.arguments.join(' ')).join('\n'), new RegExp(`account fin deleted, but not its billing: Stripe did not cancel the subscription of ${finOrg.id} \\(Stripe answered 500: Stripe is down\\)`));
  assert.equal((await api('/orgs', fin)).status, 401);
  // the same call again, which a deleted account may still make: the steps run again, and the cancel goes through
  reset();
  assert.deepEqual(await api('/me', fin, 'DELETE', { confirm: 'delete' }), { status: 200, body: { deleted: true, signIn: true, billing: true } });
  assert.deepEqual(stripe.calls.map((c) => [c.method, c.path]), [['DELETE', '/v1/subscriptions/sub_fin']]);
  assert.deepEqual([(await billingOf(finOrg.id)).plan, (await billingOf(finOrg.id)).billing_status], ['free', 'canceled']);
  // and again: nothing more is sent to Stripe
  reset();
  assert.deepEqual((await api('/me', fin, 'DELETE', { confirm: 'delete' })).body, { deleted: true, signIn: true, billing: true });
  assert.deepEqual(stripe.calls, []);

  // a subscription that starts for an organization deleted meanwhile is cancelled
  reset();
  await db.run("UPDATE orgs SET stripe_customer = 'cus_late', stripe_subscription = NULL, billing_status = NULL WHERE id = $1", [org.id]);
  await deliver(event('customer.subscription.created', subscription('sub_late', 'cus_late', 'active')));
  assert.deepEqual(stripe.calls.map((c) => [c.method, c.path]), [['DELETE', '/v1/subscriptions/sub_late']]);
});

test('the purge keeps a deleted account\'s organization whose subscription still runs, until it can be cancelled', async (t) => {
  const pdb = await openDb(), ws = createWorkspace(pdb), cancels = [], stripeDown = { now: true };
  t.after(() => pdb.close());
  const billing = createBilling(pdb, cfg, { stripe: { cancelSubscription: async (id) => {
    cancels.push(id);
    if (stripeDown.now) throw Object.assign(new Error('Stripe answered 500: down'), { status: 500 });
  } } });
  await pdb.run('INSERT INTO users (id, created_at) VALUES ($1, $2)', ['gus', new Date().toISOString()]);
  const [org] = await ws.enter('gus');
  await pdb.run("UPDATE orgs SET plan = 'paid', stripe_customer = 'cus_gus', stripe_subscription = 'sub_gus', billing_status = 'active' WHERE id = $1", [org.id]);
  await ws.removeAccount('gus');
  const later = new Date(Date.now() + 31 * 864e5).toISOString(), logged = t.mock.method(console, 'error', () => {});
  const left = async () => (await pdb.query('SELECT stripe_subscription, billing_status FROM orgs WHERE id = $1', [org.id]))[0] ?? null;
  // nothing to cancel it with: kept
  await ws.purgeDeleted(later);
  assert.deepEqual(await left(), { stripe_subscription: 'sub_gus', billing_status: 'active' });
  // Stripe failing: kept, and logged
  await ws.purgeDeleted(later, { cancelBilling: billing.cancelOrgs });
  assert.deepEqual([cancels, await left()], [['sub_gus'], { stripe_subscription: 'sub_gus', billing_status: 'active' }]);
  assert.match(logged.mock.calls.at(-1).arguments.join(' '), new RegExp(`purge: ${org.id} kept, its subscription not cancelled: Stripe did not cancel`));
  // cancelled: then it goes, with the user's rows
  stripeDown.now = false;
  await ws.purgeDeleted(later, { cancelBilling: billing.cancelOrgs });
  assert.deepEqual([cancels, await left()], [['sub_gus', 'sub_gus'], null]);
  assert.deepEqual(await pdb.query("SELECT org_id FROM members WHERE user_id = 'gus'"), []);
});

test('billing off: no billing routes, no webhook, no plans on the organizations, and the page is not told of billing', async () => {
  const bearer = await token('nora');
  const orgs = (await apiOff('/orgs', bearer)).body;
  assert.deepEqual(Object.keys(orgs[0]).sort(), ['id', 'name', 'role']);
  assert.deepEqual(await grants(orgs[0].id), []);
  for (const path of ['/billing/checkout', '/billing/portal']) {
    assert.deepEqual(await apiOff(path, bearer, 'POST', { org: orgs[0].id, interval: 'month' }), { status: 404, body: { error: 'Not part of the hosted service yet.' } });
  }
  // the webhook's path is behind the token guard like any other
  assert.equal((await deliver(event('invoice.paid', { id: 'in_off' }), { server: off })).status, 401);
  assert.equal((await apiOff('/auth/config')).body.billing, undefined);
  assert.equal((await api('/auth/config')).body.billing, true);
  // and the delete answer has no billing step
  assert.deepEqual((await apiOff('/me', bearer, 'DELETE', { confirm: 'delete' })).body, { deleted: true, signIn: true });
});
