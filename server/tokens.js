// Each organization's tokens: the ledger records every change and the balance holds what can be spent.
// Members can read both. Only server code calls the writes, which do not check membership.
import { randomUUID } from 'node:crypto';
import { createWorkspace } from './workspace.js';

export const TOKEN_KINDS = ['grant', 'purchase', 'spend', 'hold', 'settle', 'storage'];

const bad = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });
const entry = (r) => ({ id: r.id, delta: Number(r.delta), kind: r.kind, ref: r.ref,
  user: r.user_id, note: r.note, at: new Date(r.created_at).toISOString() });

function checkAmount(amount, min = 1) {
  if (!Number.isSafeInteger(amount) || amount < min) {
    throw bad(min ? 'Amount must be a positive whole number of tokens.'
      : 'Actual cost must be zero or a positive whole number of tokens.');
  }
}

export function createTokens(db) {
  const { orgs } = createWorkspace(db);
  const inOrg = async (user, org) => {
    if (typeof org !== 'string' || !(await orgs(user)).some((o) => o.id === org)) {
      throw bad('No such organization.', 404);
    }
  };
  const find = async (q, org, kind, ref) => (await q.query(
    'SELECT * FROM token_ledger WHERE org_id = $1 AND kind = $2 AND ref = $3', [org, kind, ref]))[0];
  const settleDelta = async (q, org, ref, actual) => {
    const hold = await find(q, org, 'hold', ref);
    if (!hold) throw bad('No such hold.', 404);
    return -Number(hold.delta) - actual;
  };
  const write = async (org, { kind, ref, user = null, note = '', delta, actual, limited = false }) => {
    if (typeof ref !== 'string' || !ref.trim()) throw bad('A token reference is required.');
    if (/.{201}/su.test(ref)) throw bad('A token reference must be at most 200 characters.');
    const id = randomUUID(), at = new Date().toISOString();
    return db.tx(async (q) => {
      const change = kind === 'settle' ? await settleDelta(q, org, ref, actual) : delta;
      // Claim the reference before changing the balance. A refused debit rolls back its ledger row too.
      const [made] = await q.query(`INSERT INTO token_ledger (id, org_id, delta, kind, ref, user_id, note, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (org_id, kind, ref) DO NOTHING RETURNING *`,
      [id, org, change, kind, ref, user, note, at]);
      if (!made) {
        const existing = entry(await find(q, org, kind, ref));
        if (existing.delta !== change) throw bad('This token reference already has a different amount.', 409);
        return existing;
      }
      if (limited) {
        const taken = await q.run(`UPDATE token_balances SET tokens = tokens - $2, updated_at = $3
          WHERE org_id = $1 AND tokens >= $2`, [org, -change, at]);
        if (!taken) throw bad('Not enough tokens.', 402);
      } else {
        await q.run(`INSERT INTO token_balances (org_id, tokens, updated_at) VALUES ($1, $2, $3)
          ON CONFLICT (org_id) DO UPDATE SET tokens = token_balances.tokens + excluded.tokens,
          updated_at = excluded.updated_at`, [org, change, at]);
      }
      return entry(made);
    });
  };

  return {
    balance: async (user, org) => {
      await inOrg(user, org);
      const [row] = await db.query(`SELECT
        COALESCE((SELECT tokens FROM token_balances WHERE org_id = $1), 0) AS tokens,
        COALESCE((SELECT SUM(-h.delta) FROM token_ledger h WHERE h.org_id = $1 AND h.kind = 'hold'
          AND NOT EXISTS (SELECT 1 FROM token_ledger s
            WHERE s.org_id = h.org_id AND s.kind = 'settle' AND s.ref = h.ref)), 0) AS held`, [org]);
      return { tokens: Number(row.tokens), held: Number(row.held) };
    },
    entries: async (user, org, { limit = 50, before } = {}) => {
      await inOrg(user, org);
      if (!Number.isSafeInteger(limit) || limit < 0) throw bad('Limit must be a whole number of entries.');
      const cutoff = before == null ? null : new Date(before);
      if (cutoff && !Number.isFinite(cutoff.getTime())) throw bad('Before must be a timestamp.');
      return (await db.query(`SELECT * FROM token_ledger WHERE org_id = $1
        AND ($2::timestamptz IS NULL OR created_at < $2) ORDER BY created_at DESC, id DESC LIMIT $3`,
      [org, cutoff?.toISOString() ?? null, Math.min(limit, 200)])).map(entry);
    },
    add: async (org, amount, { kind = 'grant', ref, user, note } = {}) => {
      checkAmount(amount);
      if (kind !== 'grant' && kind !== 'purchase') throw bad('Tokens can be added as a grant or purchase.');
      return write(org, { kind, ref, user, note, delta: amount });
    },
    spend: async (org, amount, options = {}) => {
      const { ref, user, note, kind = 'spend', overdraw } = options;
      checkAmount(amount);
      if (kind !== 'spend' && kind !== 'storage') throw bad('Tokens can be taken as a spend or storage charge.');
      if (overdraw !== undefined && typeof overdraw !== 'boolean') throw bad('overdraw: true or false.');
      return write(org, { kind, ref, user, note, delta: -amount, limited: overdraw !== true });
    },
    hold: async (org, amount, { ref, user, note } = {}) => {
      checkAmount(amount);
      return write(org, { kind: 'hold', ref, user, note, delta: -amount, limited: true });
    },
    settle: async (org, ref, actual, { note } = {}) => {
      checkAmount(actual, 0);
      return write(org, { kind: 'settle', ref, note, actual });
    },
  };
}
