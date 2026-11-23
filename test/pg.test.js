// The projects' database over a local Postgres socket and in-process PGlite, with stand-ins for DSQL sign-in and
// serialization failures so the wire adapter can be checked without a cluster.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { dbConfig, dsqlMigration, openDb, openPostgres } from '../server/pg.js';
import { createWorkspace } from '../server/workspace.js';

const endpoint = 'abc123.dsql.us-east-1.on.aws';
const connectionString = 'postgresql://user:secret@db.example/project?sslmode=verify-full';
const postgres = dbConfig({ DATABASE_URL: connectionString });
const dsql = dbConfig({ DSQL_ENDPOINT: endpoint });
const indexes = [
  'CREATE INDEX IF NOT EXISTS members_user ON members (user_id)',
  'CREATE INDEX IF NOT EXISTS runs_calculation ON runs (calculation_id)',
  'CREATE INDEX IF NOT EXISTS proposals_user ON proposals (user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS jobs_user ON jobs (user_id, kind, created_at)',
  'CREATE INDEX IF NOT EXISTS token_ledger_org ON token_ledger (org_id, created_at)',
  'CREATE INDEX IF NOT EXISTS orgs_stripe_customer ON orgs (stripe_customer)',
];
const deletedColumns = [
  'ALTER TABLE projects ADD COLUMN deleted_at TIMESTAMPTZ',
  'ALTER TABLE projects ADD COLUMN deleted_by TEXT',
  'ALTER TABLE calculations ADD COLUMN deleted_at TIMESTAMPTZ',
  'ALTER TABLE calculations ADD COLUMN deleted_by TEXT',
];
// billing's columns on orgs (server/billing.js)
const billingColumns = ['plan TEXT', 'stripe_customer TEXT', 'stripe_subscription TEXT', 'billing_status TEXT',
  'billing_interval TEXT', 'billing_period_end TIMESTAMPTZ', 'billing_event_at TIMESTAMPTZ'].map((c) => `ALTER TABLE orgs ADD COLUMN ${c}`);
const migrationCount = 34, nameMigration = 22;
const schemaCount = 'SELECT COUNT(*)::int AS done FROM schema_version';
const schemaCreate = 'CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY, at TIMESTAMPTZ NOT NULL)';
const schemaRecord = 'INSERT INTO schema_version (id, at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING';
const at = '2026-01-02T03:04:05.000Z';

async function workspaceFlow(db) {
  const ws = createWorkspace(db), user = 'pat';
  const [org] = await ws.enter(user, 'Pat');
  assert.deepEqual(await ws.enter(user), [org]);
  const project = await ws.createProject(user, org.id, { name: 'Frame', note: 'Rev B' });
  const calc = await ws.createCalculation(user, project.id, { kind: 'beam', name: 'Arm', inputs: { L: 500 } });
  const saved = await ws.saveCalculation(user, calc.id, { inputs: { L: 600 }, results: { safety: 2 }, version: 1 });
  assert.deepEqual(await ws.calculation(user, calc.id), saved);
  assert.deepEqual([saved.version, saved.inputs, saved.results], [2, { L: 600 }, { safety: 2 }]);
  await ws.putRun(user, calc.id, { id: 'run-1', kind: 'cfd', status: 'done', files: '/run-1', bytes: 1234,
    submitted: at, finished: at });
  const read = await ws.calculation(user, calc.id), detail = await ws.project(user, project.id);
  const projects = await ws.projects(user, org.id), listed = await ws.calculations(user, 'beam');
  const storage = await ws.storage(user, org.id);
  assert.deepEqual(projects.map(({ name, calculations }) => [name, calculations]), [['First project', 0], ['Frame', 1]]);
  assert.deepEqual(listed.map(({ id }) => id), [calc.id]);
  assert.equal(detail.calculations[0].runs, 1);
  assert.deepEqual(storage, { bytes: 1234, runs: 1 });
  const ids = new Map([[org.id, 'org'], [project.id, 'project'], [calc.id, 'calculation'], [projects[0].id, 'first']]);
  return JSON.parse(JSON.stringify({ org, project, calc, saved, read, detail, projects, listed, storage },
    (_, value) => ids.get(value) ?? value));
}

test('Postgres migrations, handle and workspace over a local wire connection', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(at) });
  const backend = await PGlite.create();
  const server = new PGLiteSocketServer({ db: backend, host: '127.0.0.1', port: 0 });
  let wire, local;
  t.after(async () => { await wire?.close(); await local?.close(); await server.stop(); await backend.close(); });
  await server.start();
  const config = dbConfig({ DATABASE_URL: `postgresql://postgres@${server.getServerConn()}/postgres?sslmode=disable` });
  const statements = [];
  class Pool extends pg.Pool {
    constructor(options) { super({ ...options, max: 1, connectionTimeoutMillis: 2000 }); }
    query(sql, params) { statements.push(sql); return super.query(sql, params); }
  }
  wire = await openPostgres(config, { Pool });
  const installed = statements.filter((sql) => /^(CREATE|ALTER) /.test(sql)).slice(1);
  assert.equal(installed.length, migrationCount);
  assert.deepEqual(installed.filter((sql) => sql.startsWith('ALTER TABLE')),
    [...deletedColumns, 'ALTER TABLE jobs ADD COLUMN org_id TEXT', 'ALTER TABLE users ADD COLUMN name TEXT',
      'ALTER TABLE users ADD COLUMN deleted_at TIMESTAMPTZ', 'ALTER TABLE orgs ADD COLUMN deleted_at TIMESTAMPTZ', ...billingColumns,
      'ALTER TABLE orgs ADD COLUMN billing_ends_at TIMESTAMPTZ']);
  assert.deepEqual(installed.filter((sql) => sql.startsWith('CREATE INDEX')), indexes);
  assert.equal(statements.filter((sql) => sql === schemaRecord).length, installed.length);
  const versions = () => wire.query('SELECT * FROM schema_version ORDER BY id');
  const recorded = await versions();
  assert.deepEqual(recorded, installed.map((_, i) => ({ id: i + 1, at: new Date(at) })));
  await wire.close();
  wire = undefined;
  // Drain the server side of the old connection before reopening the one-slot listener.
  await server.stop();
  await server.start();
  statements.length = 0;
  wire = await openPostgres(config, { Pool });
  assert.deepEqual(statements, [schemaCreate, schemaCount]);
  assert.deepEqual(await versions(), recorded);

  assert.equal(await wire.run('CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT)'), 0);
  assert.equal(await wire.run('INSERT INTO probe VALUES ($1, $2), ($3, $4)', [1, 'one', 2, 'two']), 2);
  assert.deepEqual(await wire.query('SELECT name FROM probe WHERE id = $1', [1]), [{ name: 'one' }]);
  assert.equal(await wire.run('SELECT * FROM probe'), 0);
  assert.equal(await wire.run('DELETE FROM probe WHERE id = $1', [9]), 0);
  const committed = await wire.tx(async (q) => {
    assert.equal(await q.run('UPDATE probe SET name = $1 WHERE id = $2', ['changed', 1]), 1);
    return q.query('SELECT name FROM probe WHERE id = $1', [1]);
  });
  assert.deepEqual(committed, [{ name: 'changed' }]);
  await assert.rejects(wire.tx(async (q) => {
    await q.run('DELETE FROM probe WHERE id = $1', [2]);
    await q.run('INSERT INTO probe VALUES ($1, $2)', [1, 'duplicate']);
  }), { code: '23505' });
  assert.deepEqual(await wire.query('SELECT * FROM probe ORDER BY id'), [{ id: 1, name: 'changed' }, { id: 2, name: 'two' }]);

  local = await openDb();
  const sql = `SELECT $2::date AS day, $1::timestamptz AS at, COUNT(*) AS count, COUNT(*)::int AS int_count,
    1234::bigint AS bytes, 9007199254740993::bigint AS large`, params = [at, '2026-01-02'];
  assert.deepEqual(await wire.query(sql, params), await local.query(sql, params));
  assert.deepEqual(await wire.tx((q) => q.query(sql, params)), [
    { day: new Date('2026-01-02'), at: new Date(at), count: 1, int_count: 1, bytes: 1234, large: 9007199254740993n },
  ]);
  assert.deepEqual(await workspaceFlow(wire), await workspaceFlow(local));
});

test('the users\' name and the deletion marks come to a database made before them, and the rows there stay', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-pg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a database at the migration before the name: no name column, no deletion marks, and the schema short of them
  let db = await openDb(dir);
  for (const sql of ['ALTER TABLE users DROP COLUMN name', 'ALTER TABLE users DROP COLUMN deleted_at', 'ALTER TABLE orgs DROP COLUMN deleted_at']) await db.run(sql);
  await db.run('DELETE FROM schema_version WHERE id >= $1', [nameMigration]);
  await db.run('INSERT INTO users (id, created_at) VALUES ($1, $2)', ['early', at]);
  await db.run('INSERT INTO orgs (id, name, created_at) VALUES ($1, $2, $3)', ['o-early', 'Early', at]);
  await db.close();
  db = await openDb(dir);
  try {
    assert.deepEqual(await db.query('SELECT id, name, deleted_at FROM users'), [{ id: 'early', name: null, deleted_at: null }]);
    assert.deepEqual(await db.query('SELECT id, deleted_at FROM orgs'), [{ id: 'o-early', deleted_at: null }]);
    assert.deepEqual(await db.query('SELECT MAX(id) AS id FROM schema_version'), [{ id: migrationCount }]);
    assert.equal(await db.run('UPDATE users SET name = $2 WHERE id = $1', ['early', 'Ada']), 1);
    assert.deepEqual(await db.query('SELECT name FROM users WHERE id = $1', ['early']), [{ name: 'Ada' }]);
  } finally { await db.close(); }
});

const failure = (code) => Object.assign(new Error(`Postgres error ${code}`), { code });

function fakePostgres({ done = migrationCount, query = () => undefined } = {}) {
  const statements = [], releases = [], waits = [];
  let pool;
  class Pool extends EventEmitter {
    constructor(options) { super(); this.options = options; pool = this; }
    async query(sql, params) {
      statements.push([sql, params]);
      return query(sql, params) ?? { rows: sql === schemaCount ? [{ done }] : [], command: sql.split(' ')[0], rowCount: 1 };
    }
    async connect() { return { query: this.query.bind(this), release: (discard) => releases.push(discard) }; }
    async end() { this.closed = true; }
  }
  return { deps: { Pool, sleep: async (ms) => { waits.push(ms); } }, statements, releases, waits,
    get pool() { return pool; } };
}

test('a conflict at COMMIT reruns the whole transaction and returns the third value', async (t) => {
  let commits = 0, calls = 0;
  const fake = fakePostgres({ query: (sql) => { if (sql === 'COMMIT' && ++commits < 3) throw failure('40001'); } });
  const db = await openPostgres(postgres, fake.deps);
  t.after(() => db.close());
  const value = await db.tx(async (q) => { await q.run('UPDATE probe SET id = $1', [++calls]); return calls; });
  assert.equal(value, 3);
  assert.equal(calls, 3);
  assert.deepEqual(fake.statements.slice(2).map(([sql]) => sql), [
    'BEGIN', 'UPDATE probe SET id = $1', 'COMMIT', 'ROLLBACK',
    'BEGIN', 'UPDATE probe SET id = $1', 'COMMIT', 'ROLLBACK',
    'BEGIN', 'UPDATE probe SET id = $1', 'COMMIT',
  ]);
  assert.equal(fake.waits.length, 2);
  assert.deepEqual(fake.releases, [false, false, false]);
});

test('transactions exhaust serialization retries and preserve other errors', async (t) => {
  const errors = Array.from({ length: 3 }, () => failure('40001'));
  let calls = 0;
  const fake = fakePostgres(), db = await openPostgres(postgres, fake.deps);
  t.after(() => db.close());
  await assert.rejects(db.tx(() => { throw errors[calls++]; }), (e) => e === errors[2]);
  assert.equal(calls, 3);
  const unique = failure('23505');
  await assert.rejects(db.tx(() => { throw unique; }), (e) => e === unique);
  assert.deepEqual(fake.statements.slice(2).map(([sql]) => sql), Array(4).fill(['BEGIN', 'ROLLBACK']).flat());
  assert.equal(fake.waits.length, 2);
  assert.equal(fake.releases.length, 4);
});

test('standalone query and run retry serialization failures', async (t) => {
  const attempts = new Map();
  const fake = fakePostgres({ query(sql) {
    if (!sql.includes('probe')) return;
    const n = (attempts.get(sql) ?? 0) + 1;
    attempts.set(sql, n);
    if (n < 3) throw failure('40001');
    return { command: sql.split(' ')[0], rowCount: 2, rows: [{ id: 1 }] };
  } });
  const db = await openPostgres(postgres, fake.deps);
  t.after(() => db.close());
  assert.deepEqual(await db.query('SELECT id FROM probe'), [{ id: 1 }]);
  assert.equal(await db.run('UPDATE probe SET id = $1', [1]), 2);
  assert.deepEqual([...attempts.values()], [3, 3]);
  assert.equal(fake.waits.length, 4);
});

test('DSQL migrations use async indexes, retry conflicts and allow another opener to record a migration', async (t) => {
  const plain = fakePostgres({ done: 0 });
  const ordinary = await openPostgres(postgres, plain.deps);
  t.after(() => ordinary.close());
  const asyncIndexes = indexes.map((sql) => sql.replace('CREATE INDEX ', 'CREATE INDEX ASYNC '));
  let builds = 0, inserts = 0;
  const fake = fakePostgres({ done: 0, query(sql, params) {
    if (sql === asyncIndexes[0]) throw failure(++builds === 1 ? '40001' : '42P07');
    if (sql === deletedColumns[0]) throw failure('42701');
    if (sql.startsWith('INSERT INTO schema_version') && params[0] === 3) {
      assert.equal(sql, schemaRecord);
      if (++inserts === 1) throw failure('40001');
      return { command: 'INSERT', rowCount: 0 };
    }
  } });
  const db = await openPostgres(dsql, { ...fake.deps, signer: {} });
  t.after(() => db.close());
  const schema = (f) => f.statements.map(([sql]) => sql).filter((sql) => /^(CREATE|ALTER) /.test(sql));
  const original = schema(plain), changed = [...new Set(schema(fake))];
  assert.deepEqual(original.map(dsqlMigration), changed);
  assert.deepEqual(changed.filter((sql) => sql.startsWith('CREATE INDEX')), asyncIndexes);
  assert.deepEqual(changed.filter((sql) => sql.startsWith('CREATE TABLE')),
    original.filter((sql) => sql.startsWith('CREATE TABLE')));
  assert.deepEqual(fake.statements.filter(([sql]) => sql === schemaRecord).map(([, params]) => params[0]),
    [1, 2, 3, 3, ...Array.from({ length: migrationCount - 3 }, (_, i) => i + 4)]);
  assert.deepEqual([builds, inserts, fake.waits.length], [2, 2, 2]);
});

test('DSQL signs each new connection for its user and verifies TLS', async (t) => {
  const signed = [];
  const signer = {
    async getDbConnectAdminAuthToken() { signed.push('admin'); return `admin-${signed.length}`; },
    async getDbConnectAuthToken() { signed.push('app'); return `app-${signed.length}`; },
  };
  for (const [user, first] of [['admin', 1], ['app', 3]]) {
    const fake = fakePostgres(), db = await openPostgres({ ...dsql, user }, { ...fake.deps, signer });
    t.after(() => db.close());
    const { host, port, database, user: login, ssl, password, max, maxLifetimeSeconds, idleTimeoutMillis } = fake.pool.options;
    assert.deepEqual({ host, port, database, login, ssl },
      { host: endpoint, port: 5432, database: 'postgres', login: user, ssl: { rejectUnauthorized: true } });
    assert.ok(max > 0 && max <= 5);
    assert.ok(maxLifetimeSeconds > 0 && maxLifetimeSeconds <= 3300);
    assert.ok(idleTimeoutMillis > 0);
    assert.equal(signed.length, first - 1);
    assert.equal(await password(), `${user}-${first}`);
    assert.equal(await password(), `${user}-${first + 1}`);
    assert.doesNotThrow(() => fake.pool.emit('error', new Error('idle connection closed')));
  }
  assert.deepEqual(signed, ['admin', 'admin', 'app', 'app']);
});

test('database environment chooses PGlite, Postgres or DSQL and resolves the DSQL region in order', () => {
  assert.equal(dbConfig({ AWS_REGION: 'us-west-2' }), null);
  assert.deepEqual(dbConfig({ DATABASE_URL: connectionString, DSQL_USER: 'ignored' }), { connectionString });
  assert.deepEqual(dbConfig({ DSQL_ENDPOINT: endpoint }), { endpoint, region: 'us-east-1', user: 'admin' });
  assert.deepEqual(dbConfig({ DSQL_ENDPOINT: endpoint, AWS_REGION: 'us-west-2' }),
    { endpoint, region: 'us-west-2', user: 'admin' });
  assert.deepEqual(dbConfig({ DSQL_ENDPOINT: endpoint, DSQL_REGION: 'eu-west-1', AWS_REGION: 'us-west-2', DSQL_USER: 'app' }),
    { endpoint, region: 'eu-west-1', user: 'app' });
  assert.throws(() => dbConfig({ DSQL_ENDPOINT: endpoint, DATABASE_URL: connectionString }), /DSQL_ENDPOINT.*DATABASE_URL/);
  assert.throws(() => dbConfig({ DSQL_ENDPOINT: 'db.example' }), /DSQL_REGION.*AWS_REGION/);
});
