// The token ledger and balance, over local PGlite and the Postgres wire, with competing and repeated writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { openDb, openPostgres } from '../server/pg.js';
import { createStore } from '../server/store.js';
import { createTokens } from '../server/tokens.js';
import { createWorkspace } from '../server/workspace.js';

const fails = (call, status) => assert.rejects(call, { status, expose: true });

async function openWire(dir, options) {
  const backend = await PGlite.create(dir);
  const server = new PGLiteSocketServer({ db: backend, host: '127.0.0.1', port: 0, maxConnections: 4 });
  const stop = async () => { await server.stop(); await backend.close(); };
  try {
    await server.start();
    const db = await openPostgres({
      connectionString: `postgresql://postgres@${server.getServerConn()}/postgres?sslmode=disable`,
    }, options);
    return { ...db, close: async () => { try { await db.close(); } finally { await stop(); } } };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function checkBalance(db, tokens, user, org, available, held = 0, count) {
  const [sum] = await db.query(`SELECT COALESCE(SUM(delta), 0) AS total, COUNT(*)::int AS count
    FROM token_ledger WHERE org_id = $1`, [org]);
  assert.equal(Number(sum.total), available);
  if (count !== undefined) assert.equal(sum.count, count);
  assert.deepEqual(await tokens.balance(user, org), { tokens: available, held });
}

for (const [name, open] of [['PGlite', openDb], ['Postgres wire', openWire]]) {
  test(`${name}: token ledger and balance`, async (t) => {
    const db = await open(), ws = createWorkspace(db), tokens = createTokens(db), user = 'pat';
    t.after(() => db.close());
    const setup = async () => {
      const { id: org } = await ws.createOrg(user, 'Tokens');
      return { org, check: (available, held, count) => checkBalance(db, tokens, user, org, available, held, count) };
    };
    await t.test('grants, spends, holds and settlements at, below and above the hold', async () => {
      const { org, check } = await setup();
      await check(0);
      await tokens.add(org, 100, { ref: 'allowance', user, note: 'January' });
      await check(100);
      await tokens.spend(org, 10, { ref: 'job' });
      await check(90);
      await tokens.hold(org, 30, { ref: 'below' });
      await check(60, 30);
      await tokens.hold(org, 30, { ref: 'exact' });
      await check(30, 60);
      assert.equal((await tokens.settle(org, 'below', 10)).delta, 20);
      await check(50, 30);
      assert.equal((await tokens.settle(org, 'exact', 30)).delta, 0);
      await check(50);
      await tokens.hold(org, 30, { ref: 'above' });
      await check(20, 30);
      assert.equal((await tokens.settle(org, 'above', 55)).delta, -25);
      await check(-5);
      await tokens.add(org, 15, { kind: 'purchase', ref: 'payment' });
      await check(10);
      await tokens.hold(org, 10, { ref: 'released' });
      await check(0, 10);
      assert.equal((await tokens.settle(org, 'released', 0)).delta, 10);
      await check(10);
    });

    await t.test('refused writes leave no row, while an overdraft is recorded', async () => {
      const { org, check } = await setup();
      await fails(tokens.spend(org, 5, { ref: 'job' }), 402);
      await fails(tokens.hold(org, 1, { ref: 'work' }), 402);
      await fails(tokens.settle(org, 'work', 1), 404);
      await check(0, 0, 0);
      assert.deepEqual(await db.query('SELECT tokens FROM token_balances WHERE org_id = $1', [org]), []);
      const storage = await tokens.spend(org, 4, { ref: '2026-01-02', kind: 'storage', overdraw: true });
      assert.equal(storage.delta, -4);
      await check(-4, 0, 1);
      await tokens.add(org, 8, { ref: 'allowance' });
      await fails(tokens.spend(org, 5, { ref: 'job' }), 402);
      await fails(tokens.hold(org, 5, { ref: 'work' }), 402);
      await check(4, 0, 2);
      await tokens.spend(org, 3, { ref: 'job' });
      await tokens.hold(org, 1, { ref: 'work' });
      await check(0, 1, 4);
    });

    await t.test('overdraw is true or false and nothing else; only true goes below zero', async () => {
      const { org, check } = await setup();
      for (const overdraw of ['false', 1, null]) {
        await fails(tokens.spend(org, 1, { ref: 'job', overdraw }), 400);
        await check(0, 0, 0);
      }
      for (const options of [{ ref: 'job' }, { ref: 'job', overdraw: false }, { ref: 'job', overdraw: undefined }]) {
        await fails(tokens.spend(org, 1, options), 402);
        await check(0, 0, 0);
      }
      await tokens.spend(org, 1, { ref: 'job', overdraw: true });
      await check(-1, 0, 1);
    });

    await t.test('each write claims its reference once and rejects a different amount', async () => {
      const { org, check } = await setup();
      const cases = [
        [(n) => tokens.add(org, n, { ref: 'same', user, note: 'Plan' }), 12, 12, 0],
        [(n) => tokens.add(org, n, { kind: 'purchase', ref: 'same' }), 8, 20, 0],
        [(n) => tokens.spend(org, n, { ref: 'same' }), 12, 8, 0],
        [(n) => tokens.hold(org, n, { ref: 'same' }), 8, 0, 8],
        [(n) => tokens.settle(org, 'same', n, { note: 'Done' }), 6, 2, 0],
        [(n) => tokens.spend(org, n, { kind: 'storage', ref: '2026-01-02', overdraw: true }), 3, -1, 0],
      ];
      let count = 0;
      for (const [write, amount, available, held] of cases) {
        const [first, duplicate] = await Promise.all([write(amount), write(amount)]);
        assert.deepEqual(duplicate, first);
        await assert.rejects(write(999), {
          status: 409, expose: true, message: 'This token reference already has a different amount.',
        });
        await check(available, held, ++count);
      }
      const { org: other, check: checkOther } = await setup();
      assert.equal((await tokens.add(other, 1, { ref: 'same' })).delta, 1);
      await checkOther(1, 0, 1);
      await check(-1, 0, 6);
    });

    await t.test('token references can contain up to 200 characters', async () => {
      const { org, check } = await setup(), ref = '🚀'.repeat(200), long = ref + '\n';
      assert.equal((await tokens.add(org, 2, { ref })).ref, ref);
      await check(2, 0, 1);
      for (const write of [tokens.add, tokens.spend, tokens.hold]) {
        await fails(write(org, 1, { ref: long }), 400);
        await check(2, 0, 1);
      }
      await fails(tokens.settle(org, long, 0), 400);
      await check(2, 0, 1);
    });

    await t.test('competing spends use only the funds available', async () => {
      const { org, check } = await setup();
      await tokens.add(org, 23, { ref: 'allowance' });
      const spent = await Promise.all(Array.from({ length: 24 }, (_, i) =>
        tokens.spend(org, 3, { ref: `job-${i}` }).then(() => 1, (e) => {
          assert.equal(e.status, 402);
          return 0;
        })));
      assert.equal(spent.reduce((sum, n) => sum + n, 0), 7);
      await check(2, 0, 8);
    });

    await t.test('only members see the balance and entries', async () => {
      const { org, check } = await setup(), other = await ws.createOrg('bob', 'Other');
      const grant = await tokens.add(org, 10, { ref: 'allowance', user, note: 'January' });
      assert.deepEqual(grant, { id: grant.id, delta: 10, kind: 'grant', ref: 'allowance',
        user, note: 'January', at: grant.at });
      assert.equal(new Date(grant.at).toISOString(), grant.at);
      assert.deepEqual(await tokens.entries(user, org), [grant]);
      await fails(tokens.balance('bob', org), 404);
      await fails(tokens.entries('bob', org), 404);
      assert.deepEqual(await tokens.balance('bob', other.id), { tokens: 0, held: 0 });
      assert.deepEqual(await tokens.entries('bob', other.id), []);
      await ws.setMember(user, org, 'bob', 'member');
      assert.deepEqual(await tokens.balance('bob', org), { tokens: 10, held: 0 });
      assert.deepEqual(await tokens.entries('bob', org), [grant]);
      await check(10, 0, 1);
    });

    await t.test('entries page from a timestamp, newest first, with a cap of 200', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-02T03:04:05Z') });
      const { org, check } = await setup(), grants = [];
      for (let i = 0; i < 201; i++) {
        grants.unshift(await tokens.add(org, 1, { ref: String(i) }));
        t.mock.timers.tick(1);
      }
      assert.deepEqual(await tokens.entries(user, org), grants.slice(0, 50));
      assert.deepEqual(await tokens.entries(user, org, { limit: 2 }), grants.slice(0, 2));
      assert.deepEqual(await tokens.entries(user, org, { limit: 2, before: grants[1].at }), grants.slice(2, 4));
      assert.deepEqual(await tokens.entries(user, org, { limit: 250 }), grants.slice(0, 200));
      await check(201, 0, 201);
    });

    await t.test('amounts and references must be valid', async () => {
      const { org, check } = await setup();
      const options = { ref: 'job' };
      for (const n of [-1, 0.5, '1', Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        for (const write of [tokens.add, tokens.spend, tokens.hold]) await fails(write(org, n, options), 400);
        await fails(tokens.settle(org, 'job', n), 400);
      }
      for (const write of [tokens.add, tokens.spend, tokens.hold]) {
        await fails(write(org, 0, options), 400);
        for (const ref of [undefined, '', ' ']) await fails(write(org, 1, { ref }), 400);
      }
      await fails(tokens.settle(org, '', 0), 400);
      await fails(tokens.add(org, 1, { ...options, kind: 'settle' }), 400);
      await fails(tokens.spend(org, 1, { ...options, kind: 'hold' }), 400);
      await check(0, 0, 0);
      await tokens.add(org, Number.MAX_SAFE_INTEGER, { ref: 'large' });
      await tokens.add(org, 2, { ref: 'more' });
      const [row] = await db.query('SELECT tokens FROM token_balances WHERE org_id = $1', [org]);
      assert.equal(row.tokens, 9007199254740993n);
      await check(Number(9007199254740993n), 0, 2);
      await tokens.spend(org, Number.MAX_SAFE_INTEGER, options);
      await check(2, 0, 3);
    });
  });

  test(`${name}: an older database gains the token tables and job organization, keeping its rows`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-tokens-')), user = 'pat';
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const old = await open(dir), ws = createWorkspace(old);
    let org;
    try {
      [org] = await ws.enter(user, 'Pat');
      const store = createStore(old).of(user, org.id);
      await store.putJob({ id: 'old', kind: 'cfd', status: 'done', request: { mesh: 'base' } });
      await old.run('ALTER TABLE jobs DROP COLUMN org_id');
      await old.run('DROP TABLE token_ledger');
      await old.run('DROP TABLE token_balances');
      await old.run('DELETE FROM schema_version WHERE id > 17');
    } finally { await old.close(); }

    const db = await open(dir), tokens = createTokens(db), reopened = createWorkspace(db);
    try {
      assert.deepEqual(await reopened.orgs(user), [org]);
      assert.equal((await reopened.projects(user, org.id))[0].name, 'First project');
      const job = await createStore(db).of(user).job('old');
      assert.deepEqual([job.org, job.status, job.request], [null, 'done', { mesh: 'base' }]);
      await checkBalance(db, tokens, user, org.id, 0, 0, 0);
      assert.deepEqual(await tokens.entries(user, org.id), []);
      assert.equal((await tokens.add(org.id, 1, { ref: 'allowance' })).delta, 1);
      await checkBalance(db, tokens, user, org.id, 1, 0, 1);
    } finally { await db.close(); }
  });
}

test('a hold that fails at COMMIT rechecks funds after a competing hold', async (t) => {
  let failCommit = false, failedCommits = 0, winner;
  class Pool extends pg.Pool {
    async connect(callback) {
      if (callback || !failCommit) return super.connect(callback);
      const client = await super.connect();
      return {
        query: async (sql, params) => {
          if (sql === 'COMMIT') {
            assert.deepEqual((await client.query('SELECT tokens FROM token_balances WHERE org_id = $1', [org])).rows,
              [{ tokens: 0 }]);
            failCommit = false;
            failedCommits++;
            throw Object.assign(new Error('Postgres error 40001'), { code: '40001' });
          }
          return client.query(sql, params);
        },
        release: (discard) => client.release(discard),
      };
    }
  }
  const db = await openWire(undefined, { Pool, sleep: async () => {
    assert.equal(failedCommits, 1);
    await check(10, 0, 1);
    winner = await tokens.hold(org, 10, { ref: 'winner' });
  } });
  t.after(() => db.close());
  const user = 'pat', tokens = createTokens(db), { id: org } = await createWorkspace(db).createOrg(user, 'Tokens');
  const check = (available, held, count) => checkBalance(db, tokens, user, org, available, held, count);
  await tokens.add(org, 10, { ref: 'allowance' });
  await check(10, 0, 1);

  failCommit = true;
  await fails(tokens.hold(org, 10, { ref: 'retried' }), 402);
  assert.equal(failedCommits, 1);
  await check(0, 10, 2);
  assert.deepEqual((await tokens.entries(user, org)).filter((e) => e.kind === 'hold'), [winner]);
});
