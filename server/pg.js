// The projects' database: Postgres. On this machine it is PGlite (Postgres built to run inside this process: an npm
// package and a folder of data, no service to run); hosted it is to be Aurora DSQL, which speaks the same SQL, so the
// statements here keep to what DSQL takes: no triggers, no sequences (ids are UUIDs made here), no temporary tables,
// one schema statement to a transaction, never more than 3,000 rows changed in one (server/workspace.js's limits keep
// a project under that), JSON kept as text. What a handle gives:
//   query(sql, params) → rows      run(sql, params) → rows changed      tx(fn(handle)) → fn's value, all or nothing
//   close()
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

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
];

const handle = (pg) => ({
  query: async (sql, params = []) => (await pg.query(sql, params)).rows,
  run: async (sql, params = []) => (await pg.query(sql, params)).affectedRows || 0,
});

// Opens (or makes) the database in the folder `dir`; with no folder it is in memory, gone when closed (the tests').
export async function openDb(dir) {
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir || undefined), db = handle(pg);
  await db.run('CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY, at TIMESTAMPTZ NOT NULL)');
  const [{ done }] = await db.query('SELECT COUNT(*)::int AS done FROM schema_version');
  for (let i = done; i < MIGRATIONS.length; i++) {
    await db.run(MIGRATIONS[i]);
    await db.run('INSERT INTO schema_version (id, at) VALUES ($1, $2)', [i + 1, new Date().toISOString()]);
  }
  return { ...db, tx: (fn) => pg.transaction((t) => fn(handle(t))), close: () => pg.close() };
}
