// Paid plans on the hosted service, through Stripe, per organization (tokens are per organization; a solo user's own
// organization is just them). Hosted only, and off unless STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
// STRIPE_PRICE_MONTHLY and STRIPE_PRICE_ANNUAL are all set (billingConfig). Card details never reach this server:
// upgrading is Stripe Checkout, Stripe's own page; changing the card, switching monthly and annual, cancelling and
// invoices are Stripe's Customer Portal. The prices live in Stripe; the tokens each plan grants live here (planTokens).
//   POST /api/billing/checkout   { org, interval: 'month' | 'year' } → { url }: Checkout for the org's paid plan. Owners
//                                and admins only (a member 403, anyone else 404); an org on a live subscription 409,
//                                with { portal: true }.
//   POST /api/billing/portal     { org } → { url }: the Customer Portal for the org's Stripe customer (none yet: 409)
//   POST /api/stripe/webhook     Stripe's signed events, without a token, on the raw body: the only way a plan changes
//                                and paid tokens are granted. A bad signature 400; an event seen before does nothing.
//   GET  /api/orgs               (projects.js's, through listOrgs here) each organization with its plan, status, interval,
//                                renewal date, the date it ends instead (cancelled), and whether it has a live
//                                subscription; and the free plan's monthly grant.
// Stripe is called over its REST API with fetch (no Stripe package): form-encoded, the secret key as a Bearer token, an
// Idempotency-Key on every create. fetch is injectable, so the tests answer for Stripe.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { sendErrors } from './projects.js';
import { createTokens } from './tokens.js';

export const STRIPE_API = 'https://api.stripe.com';
export const STRIPE_ENV = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_MONTHLY', 'STRIPE_PRICE_ANNUAL'];
// how far a webhook's signed time may be from now, in seconds (Stripe's own libraries' default)
export const TOLERANCE = 300;

// The tokens each plan grants, the one place they are set: env, else the default. Not decided yet, so these are
// placeholders. free: each calendar month (UTC) an organization is on the free plan; month and year: each paid
// period, when its invoice is paid. 0 grants nothing.
export const TOKEN_DEFAULTS = { BILLING_TOKENS_FREE: 100, BILLING_TOKENS_MONTH: 2000, BILLING_TOKENS_YEAR: 24000 };
export function planTokens(env = process.env) {
  const read = (name) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return TOKEN_DEFAULTS[name];
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a whole number of tokens, 0 or more: got "${raw}".`);
    return n;
  };
  return { free: read('BILLING_TOKENS_FREE'), month: read('BILLING_TOKENS_MONTH'), year: read('BILLING_TOKENS_YEAR') };
}

// Billing's configuration from the environment, or null when it is off. All four STRIPE_* or none: a partial set is a
// mistake that would leave billing half on, so the server does not start.
export function billingConfig(env = process.env) {
  const missing = STRIPE_ENV.filter((name) => !env[name]);
  if (missing.length === STRIPE_ENV.length) return null;
  if (missing.length) {
    throw new Error(`Billing needs all of ${STRIPE_ENV.join(', ')}, or none of them: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.`);
  }
  return {
    secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    prices: { month: env.STRIPE_PRICE_MONTHLY, year: env.STRIPE_PRICE_ANNUAL }, tokens: planTokens(env),
  };
}

// Stripe's form encoding: nested objects and arrays as key[sub][0]=value; undefined and null left out.
export function stripeForm(params, prefix = '', form = new URLSearchParams()) {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') stripeForm(v, key, form);
    else form.append(key, String(v));
  }
  return form;
}

// The Stripe calls billing makes, each → Stripe's answer, or throws { status, code } with Stripe's message. A call that
// is safe to send again (a create with its Idempotency-Key, or a DELETE) is sent once more when Stripe is not reached
// or answers 5xx, with the same key, so it is done at most once.
export function stripeClient({ secretKey, fetch = globalThis.fetch }) {
  const call = async (method, path, params, idempotencyKey) => {
    const headers = { Authorization: `Bearer ${secretKey}` };
    if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const body = params ? stripeForm(params).toString() : undefined, again = Boolean(idempotencyKey) || method === 'DELETE';
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(`${STRIPE_API}${path}`, { method, headers, body, signal: AbortSignal.timeout(10_000) });
      } catch (e) {
        if (again && attempt === 1) continue;
        throw Object.assign(new Error(`Stripe was not reached: ${e?.message ?? e}`), { status: 0 });
      }
      const answer = await res.json().catch(() => ({}));
      if (res.ok) return answer;
      if (res.status >= 500 && again && attempt === 1) continue;
      throw Object.assign(new Error(`Stripe answered ${res.status}: ${answer.error?.message ?? ''}`.trim()),
        { status: res.status, code: answer.error?.code ?? null });
    }
  };
  return {
    // (one key per organization: two upgrades at once make one customer)
    createCustomer: (org) => call('POST', '/v1/customers', { metadata: { org_id: org } }, `customer-${org}`),
    createCheckout: (params) => call('POST', '/v1/checkout/sessions', params, `checkout-${randomUUID()}`),
    createPortal: (params) => call('POST', '/v1/billing_portal/sessions', params, `portal-${randomUUID()}`),
    cancelSubscription: (id) => call('DELETE', `/v1/subscriptions/${encodeURIComponent(id)}`),
  };
}

// A Stripe-Signature header for body, as Stripe signs a webhook: t, the time in seconds, and v1, an HMAC-SHA256 of
// `${t}.${body}` with the endpoint's secret. For the tests, and for trying the webhook by hand.
export function stripeSignature(body, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;
}

// Why a webhook's signature fails, or null when it holds: its header's t and any of its v1 values (Stripe sends more
// than one while a secret is being rolled), compared in constant time, and t within TOLERANCE of now (seconds).
export function signatureError(body, header, secret, { now = Date.now() / 1000, tolerance = TOLERANCE } = {}) {
  if (typeof header !== 'string' || !header) return 'no Stripe-Signature header';
  let t = null;
  const v1 = [];
  for (const part of header.split(',')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const key = part.slice(0, at).trim(), value = part.slice(at + 1).trim();
    if (key === 't') t = value;
    else if (key === 'v1') v1.push(value);
  }
  if (!/^\d+$/.test(t ?? '') || !v1.length) return 'no timestamp or no v1 signature';
  if (Math.abs(now - Number(t)) > tolerance) return 'timestamp outside the tolerance';
  const expected = createHmac('sha256', secret).update(`${t}.`).update(body).digest();
  const matches = (sig) => /^[0-9a-f]{64}$/i.test(sig) && timingSafeEqual(Buffer.from(sig, 'hex'), expected);
  return v1.some(matches) ? null : 'no signature matches';
}

// Stripe's subscription statuses. paid: the plan is 'paid' (past_due marked on the page). live: the subscription goes
// on, so its owners manage it in the portal and do not start another. ended: it never comes back.
const PAID = new Set(['active', 'trialing', 'past_due']);
export const LIVE = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);
const ENDED = new Set(['canceled', 'incomplete_expired']);
// The subscription that holds an organization: the one stored on it, unless that one ended or never got going
// (incomplete). Null status is one just linked by its checkout, whose own events have not come yet.
const holds = (o) => Boolean(o.stripe_subscription) && !ENDED.has(o.billing_status) && o.billing_status !== 'incomplete';
// The invoices that start a paid period (https://docs.stripe.com/api/invoices/object#invoice_object-billing_reason):
// tokens follow money paid, so a period's tokens come with its first invoice, when it is paid in money.
const PERIOD_STARTS = new Set(['subscription_create', 'subscription_cycle', 'subscription_update']);
// a line that adjusts for a change mid-period (older API versions: on the line; from 2025-03-31: under its parent)
const proration = (l) => l?.proration === true || l?.parent?.subscription_item_details?.proration === true
  || l?.parent?.invoice_item_details?.proration === true;
// (an hour either side, for the seconds between Stripe's own stamps)
const SLACK = 3600;

const bad = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });
const iso = (d) => (d ? new Date(d).toISOString() : null);
const seconds = (s) => (Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null);
// an id as Stripe gives it: a string, or the object when it was expanded
const idOf = (v) => (typeof v === 'string' && v ? v : typeof v?.id === 'string' && v.id ? v.id : null);
const text = (v) => (typeof v === 'string' && v ? v : null);
// the free plan's period: the calendar month, UTC
const monthOf = (at) => new Date(at).toISOString().slice(0, 7);

// cfg: billingConfig's. origin: the public site's origin (Checkout and the portal come back to it). userOf and before
// as the other routers take them. stripe stands in for Stripe's API (stripeClient with an injected fetch, in tests).
export function createBilling(db, cfg, { origin, userOf, before = [], fetch, stripe = stripeClient({ secretKey: cfg.secretKey, fetch }),
  tokens = createTokens(db), now = () => Date.now() } = {}) {
  const priceInterval = (price) => {
    const id = idOf(price);
    if (id && id === cfg.prices.year) return 'year';
    if (id && id === cfg.prices.month) return 'month';
    const i = price?.recurring?.interval ?? price?.interval;
    return i === 'month' || i === 'year' ? i : null;
  };
  const grantOf = (interval) => (interval === 'year' ? cfg.tokens.year : interval === 'month' ? cfg.tokens.month : null);
  const lock = (q, org) => q.run('UPDATE orgs SET name = name WHERE id = $1', [org]);
  const row = async (q, org) => (await q.query('SELECT * FROM orgs WHERE id = $1', [org]))[0] ?? null;
  // (a failed call to Stripe is the caller's 502; what Stripe said is logged, not sent)
  const viaStripe = async (what, fn) => {
    try { return await fn(); } catch (e) {
      console.error(`billing: ${what}:`, e?.message ?? e);
      throw bad('The payment service did not answer. Try again.', 502);
    }
  };

  // The org, for an owner or an admin of it: 404 to anyone not in it, 403 to a member.
  const managed = async (user, org) => {
    const [o] = typeof org === 'string' && org ? await db.query(`SELECT o.*, m.role FROM orgs o
      JOIN members m ON m.org_id = o.id AND m.user_id = $2 WHERE o.id = $1 AND o.deleted_at IS NULL`, [org, user]) : [];
    if (!o) throw bad('No such organization.', 404);
    if (o.role !== 'owner' && o.role !== 'admin') throw bad('Only an owner or an admin manages billing.', 403);
    return o;
  };
  // The org's Stripe customer, made the first time (with the org's id in its metadata). Of two made at once, the one
  // stored first is used: the same idempotency key makes them the same customer anyway.
  const customerOf = async (o) => {
    if (o.stripe_customer) return o.stripe_customer;
    const made = await viaStripe('customer', () => stripe.createCustomer(o.id));
    if (!idOf(made)) throw bad('The payment service did not answer. Try again.', 502);
    await db.run('UPDATE orgs SET stripe_customer = $2 WHERE id = $1 AND stripe_customer IS NULL', [o.id, made.id]);
    return (await row(db, o.id)).stripe_customer;
  };

  // The free plan's tokens for this month, once per organization and month (the ledger's org, kind and ref are unique),
  // granted when its members next list their organizations. A failure is logged: the list still answers.
  const grantFree = async (org, at = now()) => {
    if (!cfg.tokens.free) return;
    const month = monthOf(at);
    try {
      await tokens.add(org, cfg.tokens.free, { kind: 'grant', ref: `free:${month}`, note: `Free plan, ${month}` });
    } catch (e) { console.error(`billing: free tokens for ${org}, ${month}:`, e?.message ?? e); }
  };

  // The user's organizations as workspace.orgs lists them (not those an account's deletion marked), each with its billing:
  // [{ id, name, role, plan: 'free' | 'paid', status, interval, renews (the period's end), ends (when the subscription
  // ends instead of renewing, or null), subscribed }]
  const orgs = async (user) => {
    const ref = `free:${monthOf(now())}`;
    const rows = await db.query(`SELECT o.id, o.name, m.role, o.plan, o.billing_status, o.billing_interval,
        o.billing_period_end, o.billing_ends_at, EXISTS (SELECT 1 FROM token_ledger l
          WHERE l.org_id = o.id AND l.kind = 'grant' AND l.ref = $2) AS granted
      FROM orgs o JOIN members m ON m.org_id = o.id WHERE m.user_id = $1 AND o.deleted_at IS NULL
      ORDER BY o.created_at, o.id`, [user, ref]);
    // (a marked organization is not listed, so it is granted nothing: nothing is written into it before its purge)
    for (const o of rows) if (o.plan !== 'paid' && !o.granted) await grantFree(o.id);
    return rows.map((o) => ({
      id: o.id, name: o.name, role: o.role, plan: o.plan === 'paid' ? 'paid' : 'free', status: o.billing_status ?? null,
      interval: o.billing_interval ?? null, renews: iso(o.billing_period_end), ends: iso(o.billing_ends_at),
      subscribed: LIVE.has(o.billing_status),
    }));
  };

  // The organization an event is about: by the Stripe customer stored on it, else by the org id in the metadata we
  // put on Stripe's objects (when it has no customer stored, or that same one). null when neither names one.
  const orgFor = async (customer, metaOrg) => {
    if (customer) {
      const [o] = await db.query('SELECT * FROM orgs WHERE stripe_customer = $1 ORDER BY created_at LIMIT 1', [customer]);
      if (o) return o;
    }
    const o = text(metaOrg) && await row(db, metaOrg);
    return o && (!o.stripe_customer || o.stripe_customer === customer) ? o : null;
  };
  const unknown = (event, customer) => {
    console.warn(`billing: ${event.type} ${event.id} names no organization here (customer ${customer ?? 'none'}); ignored.`);
  };

  // Whether a subscription's event may change what the org holds. Stripe does not promise the order of its events,
  // so: an event older than the last one applied changes nothing; another subscription than the org's own changes
  // nothing unless none holds the org (holds); and for its own, an ended subscription stays ended, and one never goes
  // back to incomplete.
  const applies = (o, sub, status, at) => {
    if (o.billing_event_at && at < iso(o.billing_event_at)) return false;
    if (o.stripe_subscription !== sub) return !holds(o);
    if (ENDED.has(o.billing_status) && !ENDED.has(status)) return false;
    return !(status === 'incomplete' && o.billing_status && o.billing_status !== 'incomplete');
  };

  const subscriptionChanged = async (event) => {
    const sub = event.data.object, id = idOf(sub), customer = idOf(sub.customer);
    if (!id) return;
    const o = await orgFor(customer, sub.metadata?.org_id);
    if (!o) return unknown(event, customer);
    const status = event.type === 'customer.subscription.deleted' ? 'canceled' : text(sub.status);
    const items = Array.isArray(sub.items?.data) ? sub.items.data : [];
    const interval = items.map((it) => priceInterval(it.price) ?? priceInterval(it.plan)).find(Boolean) ?? priceInterval(sub.plan);
    // (the period's end is on the subscription in older API versions, on its items from 2025-03-31)
    const end = seconds(sub.current_period_end) ?? seconds(Math.max(0, ...items.map((it) => it.current_period_end).filter(Number.isFinite)));
    // cancelled but still running: it ends at cancel_at (the portal sets it from 2025-03-31), or at the period's end
    const ends = ENDED.has(status) ? null : seconds(sub.cancel_at) ?? (sub.cancel_at_period_end === true ? end : null);
    const at = seconds(event.created) ?? new Date(now()).toISOString();
    const changed = await db.tx(async (q) => {
      await lock(q, o.id);
      const current = await row(q, o.id);
      if (!applies(current, id, status, at)) return false;
      await q.run(`UPDATE orgs SET plan = $2, billing_status = $3, billing_interval = $4, billing_period_end = $5,
        stripe_subscription = $6, stripe_customer = COALESCE(stripe_customer, $7), billing_event_at = $8, billing_ends_at = $9
        WHERE id = $1`, [o.id, PAID.has(status) ? 'paid' : 'free', status, interval, end, id, customer, at, ends]);
      return true;
    });
    // A subscription that goes on for an organization deleted meanwhile (its checkout finished after the account went)
    // is cancelled, as deleting the account cancels one. A failure is logged; Stripe's next event tries again.
    if (changed && o.deleted_at && !ENDED.has(status)) {
      await stripe.cancelSubscription(id).catch((e) => console.error(`billing: cancelling ${id} of deleted ${o.id}:`, e?.message ?? e));
    }
  };

  // A finished Checkout links its subscription to the org. Where another subscription already holds the org (two
  // checkouts finished), the new one is cancelled at once, grants nothing (invoicePaid) and is logged with both ids, to
  // be refunded by hand. A failed cancel is a 500, so Stripe sends the event again.
  const checkoutCompleted = async (event) => {
    const s = event.data.object, customer = idOf(s.customer), sub = idOf(s.subscription);
    if (s.mode !== 'subscription') return;
    const o = (text(s.client_reference_id) && await row(db, s.client_reference_id)) || await orgFor(customer, s.metadata?.org_id);
    if (!o) return unknown(event, customer);
    const held = await db.tx(async (q) => {
      await lock(q, o.id);
      const current = await row(q, o.id);
      if (customer && current.stripe_customer && current.stripe_customer !== customer) {
        console.warn(`billing: checkout ${s.id} for ${o.id} paid as customer ${customer}, not its own ${current.stripe_customer}.`);
      }
      await q.run('UPDATE orgs SET stripe_customer = COALESCE(stripe_customer, $2) WHERE id = $1', [o.id, customer]);
      if (!sub || current.stripe_subscription === sub) return null;
      if (holds(current)) return current.stripe_subscription;
      // A new subscription takes the place of one that ended; its own events then set the plan, from no status. The
      // time of the last event applied stays, so a late event of the old one is still older (applies).
      await q.run('UPDATE orgs SET stripe_subscription = $2, billing_status = NULL, billing_ends_at = NULL WHERE id = $1', [o.id, sub]);
      return null;
    });
    if (!held) return;
    console.warn(`billing: ${o.id} has subscription ${held} already; checkout ${s.id} made a second, ${sub}, cancelled now. Refund ${sub}'s payment by hand.`);
    try { await stripe.cancelSubscription(sub); } catch (e) { if (e.status !== 404) throw e; }
  };

  const invoiceOf = (event) => {
    const inv = event.data.object, details = inv.parent?.subscription_details ?? inv.subscription_details;
    // (the subscription is on the invoice in older API versions, under parent from 2025-03-31)
    return { inv, sub: idOf(inv.subscription) ?? idOf(details?.subscription), customer: idOf(inv.customer),
      metaOrg: details?.metadata?.org_id ?? inv.metadata?.org_id };
  };

  // A paid period's tokens, once per invoice (the ledger's ref is the invoice's id). Tokens follow money paid: only an
  // invoice that starts a period (PERIOD_STARTS), paid with more than nothing (one a credit covered grants nothing), of
  // the subscription that holds a live org. The amount is the period's that the invoice starts: its line that is not
  // a proration, whose period starts within the invoice's (a renewal's starts at its end; a switch of interval starts
  // one at once). A change within the same period has no such line, so it grants nothing.
  const invoicePaid = async (event) => {
    const { inv, sub, customer, metaOrg } = invoiceOf(event);
    if (!sub || !idOf(inv)) return;
    if (!PERIOD_STARTS.has(inv.billing_reason) || !(Number(inv.amount_paid) > 0)) return;
    const o = await orgFor(customer, metaOrg);
    if (!o) return unknown(event, customer);
    if (o.deleted_at) return;
    if (o.stripe_subscription !== sub) {
      if (holds(o)) return console.warn(`billing: invoice ${inv.id} is for ${sub}, not ${o.id}'s subscription ${o.stripe_subscription}; no tokens.`);
      // (not linked yet: a 500, so Stripe sends it again once checkout or the subscription's own event has linked it)
      throw new Error(`invoice ${inv.id}: subscription ${sub} is not ${o.id}'s yet`);
    }
    const lines = Array.isArray(inv.lines?.data) ? inv.lines.data : [];
    const from = (inv.period_start ?? inv.created) - SLACK, to = (inv.period_end ?? inv.created) + SLACK;
    const line = lines.find((l) => !proration(l) && l.period?.start >= from && l.period?.start <= to);
    if (!line) return;
    const interval = priceInterval(line.price) ?? priceInterval(line.pricing?.price_details?.price) ?? priceInterval(line.plan) ?? o.billing_interval;
    const amount = grantOf(interval);
    // (no interval yet: a 500, so Stripe sends it again once the subscription's own event has said)
    if (amount === null) throw new Error(`invoice ${inv.id} for ${o.id}: no interval known`);
    if (!amount) return;
    await tokens.add(o.id, amount, { kind: 'grant', ref: `invoice:${inv.id}`,
      note: `Paid plan, ${interval === 'year' ? 'annual' : 'monthly'}: invoice ${text(inv.number) ?? inv.id}` });
  };

  // A failed renewal: past due at once (the subscription's own event follows). A first payment that fails leaves the
  // subscription incomplete, and that is left as it is.
  const invoiceFailed = async (event) => {
    const { sub, customer, metaOrg } = invoiceOf(event);
    if (!sub) return;
    const o = await orgFor(customer, metaOrg);
    if (!o) return unknown(event, customer);
    const at = seconds(event.created) ?? new Date(now()).toISOString();
    await db.run(`UPDATE orgs SET billing_status = 'past_due', billing_event_at = $3 WHERE id = $1 AND stripe_subscription = $2
      AND billing_status IN ('active', 'trialing') AND (billing_event_at IS NULL OR billing_event_at <= $3)`, [o.id, sub, at]);
  };

  const HANDLERS = {
    'checkout.session.completed': checkoutCompleted,
    'customer.subscription.created': subscriptionChanged,
    'customer.subscription.updated': subscriptionChanged,
    'customer.subscription.deleted': subscriptionChanged,
    'invoice.paid': invoicePaid,
    'invoice.payment_failed': invoiceFailed,
  };

  // Stripe's events: checked, then handled once. An event is recorded once handled, so one sent again (a retry, a
  // replay) does nothing; one that failed is not, so Stripe's retry handles it. Each handler can also run twice (two
  // deliveries at once) without harm. Unknown events are 200 and ignored.
  const webhook = express.Router();
  webhook.post('/stripe/webhook', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const problem = signatureError(raw, req.get('stripe-signature'), cfg.webhookSecret, { now: now() / 1000 });
    if (problem) return res.status(400).json({ error: `Signature: ${problem}.` });
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { event = null; }
    if (typeof event?.id !== 'string' || typeof event.type !== 'string' || typeof event.data?.object !== 'object' || !event.data.object) {
      return res.status(400).json({ error: 'Not a Stripe event.' });
    }
    try {
      if ((await db.query('SELECT 1 FROM stripe_events WHERE id = $1', [event.id])).length) return res.json({ received: true });
      if (Object.hasOwn(HANDLERS, event.type)) await HANDLERS[event.type](event);
      await db.run('INSERT INTO stripe_events (id, type, received_at) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
        [event.id, event.type, new Date(now()).toISOString()]);
      res.json({ received: true });
    } catch (e) {
      console.error(`billing: ${event.type} ${event.id}:`, e);
      res.status(500).json({ error: 'The server could not do that.' });
    }
  });

  const router = express.Router(), body = express.json({ limit: '16kb' });
  router.post('/billing/checkout', ...before, body, async (req, res) => {
    const { org, interval } = req.body || {};
    if (interval !== 'month' && interval !== 'year') throw bad('interval: "month" or "year".');
    const o = await managed(userOf(req), org);
    if (holds(o)) throw Object.assign(bad('Already subscribed: manage it in Billing.', 409), { portal: true });
    const customer = await customerOf(o);
    const session = await viaStripe('checkout', () => stripe.createCheckout({
      mode: 'subscription', customer, client_reference_id: o.id,
      line_items: [{ price: cfg.prices[interval], quantity: 1 }],
      success_url: `${origin}/profile?billing=done`, cancel_url: `${origin}/profile`,
      metadata: { org_id: o.id }, subscription_data: { metadata: { org_id: o.id } },
    }));
    res.json({ url: session.url });
  });
  router.post('/billing/portal', ...before, body, async (req, res) => {
    const o = await managed(userOf(req), (req.body || {}).org);
    if (!o.stripe_customer) throw bad('No billing yet: upgrade first.', 409);
    const session = await viaStripe('portal', () => stripe.createPortal({ customer: o.stripe_customer, return_url: `${origin}/profile` }));
    res.json({ url: session.url });
  });
  router.use((e, req, res, next) => (e.expose && e.portal ? res.status(e.status).json({ error: e.message, portal: true }) : next(e)));
  router.use(sendErrors('billing'));

  // The subscription of each organization in ids, cancelled at once. Each is tried; one already ended is skipped and
  // one Stripe no longer has counts as done, so a repeat sends nothing twice. Throws, naming those that failed.
  const cancelOrgs = async (ids = []) => {
    const failed = [];
    for (const id of ids) {
      const o = await row(db, id);
      if (!o?.stripe_subscription || ENDED.has(o.billing_status)) continue;
      try {
        await stripe.cancelSubscription(o.stripe_subscription);
      } catch (e) {
        if (e.status !== 404) { failed.push(`${id} (${e.message})`); continue; }
      }
      await db.run(`UPDATE orgs SET plan = 'free', billing_status = 'canceled' WHERE id = $1 AND stripe_subscription = $2`,
        [id, o.stripe_subscription]);
    }
    if (failed.length) throw new Error(`Stripe did not cancel the subscription of ${failed.join(', ')}`);
  };

  // Deleting an account (server/me.js's steps; account: { user, deletedAt }): the subscriptions of the organizations
  // its deletion marked, found by the moment they were marked, as restoreAccount finds them. A repeated DELETE /api/me
  // runs the steps again with no organizations newly marked, so this finds them again and retries any that failed.
  const cancelAccount = async ({ user, deletedAt } = {}) => {
    if (!deletedAt) return;
    const ids = await db.query(`SELECT o.id FROM orgs o JOIN members m ON m.org_id = o.id AND m.user_id = $1
      WHERE o.deleted_at = $2 ORDER BY o.created_at, o.id`, [user, deletedAt]);
    await cancelOrgs(ids.map((o) => o.id));
  };

  return { webhook, router, orgs, cancelOrgs, cancelAccount, grantFree };
}
