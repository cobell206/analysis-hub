// The projects' database can open in this process with PGlite (in a folder or in memory), or over the Postgres wire
// with a connection URL or an Aurora DSQL endpoint. DSQL uses verified TLS and a fresh IAM token per connection.
// DSQL supports foreign keys and builds indexes with CREATE INDEX ASYNC. Each schema statement runs in its own
// transaction. Its write limit is 3,000 rows per transaction (workspace.js keeps a project under that).
// The wire adapter retries standalone statements and whole transactions on serialization failures, including at commit.
//   query(sql, params) → rows      run(sql, params) → rows changed      tx(fn(handle)) → fn's value, all or nothing
//   close()
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { DsqlSigner } from '@aws-sdk/dsql-signer';
import { PGlite, types as liteTypes } from '@electric-sql/pglite';
import pg from 'pg';

// The schema, one statement each, in order (schema_version records how many have run). Each can run twice, so a
// server stopped between a statement and its record starts again cleanly.
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS orgs (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS members (
     org_id TEXT NOT NULL REFERENCES orgs (id), user_id TEXT NOT NULL, role TEXT NOT NULL, joined_at TIMESTAMPTZ NOT NULL,
     PRIMARY KEY (org_id, user_id))`,
  'CREATE INDEX IF NOT EXISTS members_user ON members (user_id)',
  // name_key: the name in lower case, so a name is unique whatever its case
  `CREATE TABLE IF NOT EXISTS projects (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs (id), name TEXT NOT NULL, name_key TEXT NOT NULL,
     note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
     UNIQUE (org_id, name_key))`,
  `CREATE TABLE IF NOT EXISTS calculations (
     id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects (id), kind TEXT NOT NULL, name TEXT NOT NULL,
     name_key TEXT NOT NULL, inputs TEXT NOT NULL, results TEXT, version INTEGER NOT NULL DEFAULT 1,
     created_by TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
     UNIQUE (project_id, kind, name_key))`,
  `CREATE TABLE IF NOT EXISTS runs (
     id TEXT PRIMARY KEY, calculation_id TEXT NOT NULL REFERENCES calculations (id), kind TEXT NOT NULL, status TEXT NOT NULL,
     request TEXT NOT NULL, result TEXT, error TEXT, files TEXT, bytes BIGINT NOT NULL DEFAULT 0, expires_at TIMESTAMPTZ,
     created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, finished_at TIMESTAMPTZ)`,
  'CREATE INDEX IF NOT EXISTS runs_calculation ON runs (calculation_id)',
  // Each user's working state (server/store.js). screens: the design on each of their pages (page: heatsink, beam,
  // joint), as the page last sent it. proposals: what agents put to them and their answers. jobs: background work
  // (CFD checks, optimizations) and its results. Ids are unique within a user, and every read names the user.
  `CREATE TABLE IF NOT EXISTS screens (
     user_id TEXT NOT NULL, page TEXT NOT NULL, design TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
     PRIMARY KEY (user_id, page))`,
  `CREATE TABLE IF NOT EXISTS proposals (
     user_id TEXT NOT NULL, id TEXT NOT NULL, proposal TEXT NOT NULL, status TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL, answered_at TIMESTAMPTZ,
     PRIMARY KEY (user_id, id))`,
  'CREATE INDEX IF NOT EXISTS proposals_user ON proposals (user_id, created_at)',
  `CREATE TABLE IF NOT EXISTS jobs (
     user_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, request TEXT NOT NULL,
     result TEXT, error TEXT, created_at TIMESTAMPTZ NOT NULL, finished_at TIMESTAMPTZ,
     PRIMARY KEY (user_id, id))`,
  'CREATE INDEX IF NOT EXISTS jobs_user ON jobs (user_id, kind, created_at)',
  // everyone who has signed in to the hosted service (server/hosted.js): the row is the claim that makes a new
  // user's own organization once, however many servers see their first request at the same moment
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL)',
  'ALTER TABLE projects ADD COLUMN deleted_at TIMESTAMPTZ',
  'ALTER TABLE projects ADD COLUMN deleted_by TEXT',
  'ALTER TABLE calculations ADD COLUMN deleted_at TIMESTAMPTZ',
  'ALTER TABLE calculations ADD COLUMN deleted_by TEXT',
  `CREATE TABLE IF NOT EXISTS token_ledger (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs (id), delta BIGINT NOT NULL,
     kind TEXT NOT NULL, ref TEXT NOT NULL, user_id TEXT, note TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL, UNIQUE (org_id, kind, ref))`,
  'CREATE INDEX IF NOT EXISTS token_ledger_org ON token_ledger (org_id, created_at)',
  `CREATE TABLE IF NOT EXISTS token_balances (
     org_id TEXT PRIMARY KEY REFERENCES orgs (id), tokens BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL)`,
  'ALTER TABLE jobs ADD COLUMN org_id TEXT',
  // the name a user gives themselves (server/me.js); none until they do
  'ALTER TABLE users ADD COLUMN name TEXT',
  // A deleted account (DELETE /api/me): the user's row and each organization no one else was in are marked, kept
  // LIMITS.days for support to restore by hand, then purged (workspace.js purgeAccounts), all but the user's row: it
  // stays for good with only its id and dates, so a new users column that holds anything personal is cleared there.
  'ALTER TABLE users ADD COLUMN deleted_at TIMESTAMPTZ',
  'ALTER TABLE orgs ADD COLUMN deleted_at TIMESTAMPTZ',
  // Billing (server/billing.js), set only by Stripe's signed webhooks, so nothing here lets anyone pay for anything:
  // the plan ('paid'; none or 'free' is free), the org's Stripe customer and subscription, the subscription's status,
  // interval ('month', 'year') and the end of its period, and the time of the last subscription event applied (Stripe
  // does not promise their order).
  'ALTER TABLE orgs ADD COLUMN plan TEXT',
  'ALTER TABLE orgs ADD COLUMN stripe_customer TEXT',
  'ALTER TABLE orgs ADD COLUMN stripe_subscription TEXT',
  'ALTER TABLE orgs ADD COLUMN billing_status TEXT',
  'ALTER TABLE orgs ADD COLUMN billing_interval TEXT',
  'ALTER TABLE orgs ADD COLUMN billing_period_end TIMESTAMPTZ',
  'ALTER TABLE orgs ADD COLUMN billing_event_at TIMESTAMPTZ',
  'CREATE INDEX IF NOT EXISTS orgs_stripe_customer ON orgs (stripe_customer)',
  // the Stripe events handled, so one sent again does nothing
  'CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, type TEXT NOT NULL, received_at TIMESTAMPTZ NOT NULL)',
  // when the org's subscription ends instead of renewing (cancelled at its period end, or at a set time); none while
  // it renews
  'ALTER TABLE orgs ADD COLUMN billing_ends_at TIMESTAMPTZ',
];

const handle = (query) => ({
  query: async (sql, params = []) => (await query(sql, params)).rows,
  run: async (sql, params = []) => {
    const { affectedRows, command, rowCount } = await query(sql, params);
    // pg reports SELECT's row count too. Match the command tags PGlite counts as rows changed.
    return affectedRows ?? (/^(INSERT|UPDATE|DELETE|COPY|MERGE)$/.test(command) ? rowCount ?? 0 : 0);
  },
});

export function dsqlMigration(sql) {
  return sql.replace(/^(CREATE INDEX) (?!ASYNC\b)/i, '$1 ASYNC ');
}

async function migrate(db, dsql = false) {
  // Two servers starting on an empty database can both find a table missing: the second one's CREATE then fails on
  // the catalog's own unique rule. Asked again it finds the table there; an index DSQL is already building is done.
  const create = async (sql) => {
    try { await db.run(sql); } catch (e) {
      if (e?.code === '42701' && /^ALTER TABLE \w+ ADD COLUMN /.test(sql)) return;
      if (e?.code !== '23505' && e?.code !== '42P07') throw e;
      if (!(dsql && sql.startsWith('CREATE INDEX ASYNC '))) await db.run(sql);
    }
  };
  await create('CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY, at TIMESTAMPTZ NOT NULL)');
  const [{ done }] = await db.query('SELECT COUNT(*)::int AS done FROM schema_version');
  for (let i = done; i < MIGRATIONS.length; i++) {
    const sql = dsql ? dsqlMigration(MIGRATIONS[i]) : MIGRATIONS[i];
    await create(sql);
    await db.run('INSERT INTO schema_version (id, at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [i + 1, new Date().toISOString()]);
  }
}

// Opens (or makes) the database in the folder `dir`; with no folder it is in memory, gone when closed (the tests').
export async function openDb(dir) {
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir || undefined), db = handle(lite.query.bind(lite));
  await migrate(db);
  return { ...db, tx: (fn) => lite.transaction((t) => fn(handle(t.query.bind(t)))), close: () => lite.close() };
}

export function dbConfig(env = process.env) {
  const { DSQL_ENDPOINT: endpoint, DATABASE_URL: connectionString } = env;
  if (endpoint && connectionString) throw new Error('Set only one of DSQL_ENDPOINT and DATABASE_URL.');
  if (!endpoint) return connectionString ? { connectionString } : null;
  const region = env.DSQL_REGION || env.AWS_REGION || /^.+\.dsql\.([^.]+)\.on\.aws$/i.exec(endpoint)?.[1];
  if (!region) throw new Error('Set DSQL_REGION or AWS_REGION for DSQL_ENDPOINT, or use a DSQL cluster hostname.');
  return { endpoint, region, user: env.DSQL_USER || 'admin' };
}

// Use the same timestamp and integer parsers as PGlite, including BigInt outside the safe integer range.
const { DATE, INT8, TIMESTAMP, TIMESTAMPTZ } = liteTypes;
const sharedTypes = new Set([DATE, INT8, TIMESTAMP, TIMESTAMPTZ]);
const types = {
  getTypeParser: (oid, format) => format === 'text' && sharedTypes.has(oid)
    ? liteTypes.parsers[oid] : pg.types.getTypeParser(oid, format),
};

export async function openPostgres(config, { Pool = pg.Pool, signer, sleep = delay } = {}) {
  const { endpoint, region, user = 'admin', connectionString } = config;
  let options = { connectionString };
  if (endpoint) {
    const auth = signer ?? new DsqlSigner({ hostname: endpoint, region });
    options = {
      host: endpoint, port: 5432, database: 'postgres', user, ssl: { rejectUnauthorized: true },
      password: async () => user === 'admin' ? auth.getDbConnectAdminAuthToken() : auth.getDbConnectAuthToken(),
      maxLifetimeSeconds: 2700, idleTimeoutMillis: 10_000,
    };
  }
  // (a connection that never completes must not hold a starting server past its start-up time)
  const pool = new Pool({ ...options, max: 4, connectionTimeoutMillis: 10_000, types });
  // an idle connection the server dropped: the pool has already let it go, so this is only worth a line in the log
  pool.on('error', (e) => console.error('database connection dropped:', e.message));

  const retry = async (fn) => {
    for (let attempt = 1; ; attempt++) {
      try { return await fn(); } catch (e) {
        if (e?.code !== '40001' || attempt === 3) throw e;
        await sleep(10 * attempt + Math.floor(Math.random() * 10));
      }
    }
  };
  const db = handle((sql, params) => retry(() => pool.query(sql, params)));
  const tx = (fn) => retry(async () => {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const value = await fn(handle(client.query.bind(client)));
      await client.query('COMMIT');
      return value;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw e;
    } finally {
      client.release(discard);
    }
  });
  try { await migrate(db, Boolean(endpoint)); } catch (e) {
    await pool.end().catch(() => {});
    throw e;
  }
  return { ...db, tx, close: () => pool.end() };
}
