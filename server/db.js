// Opens the old SQLite file so its saved designs and working state can be copied to Postgres once.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

// Schema migrations, in order; PRAGMA user_version records how many have run.
const MIGRATIONS = [
  `CREATE TABLE designs (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     design TEXT NOT NULL CHECK (json_valid(design)),
     metrics TEXT CHECK (metrics IS NULL OR json_valid(metrics)),
     note TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE screen (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     design TEXT NOT NULL CHECK (json_valid(design)),
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE proposals (
     id TEXT PRIMARY KEY,
     proposal TEXT NOT NULL CHECK (json_valid(proposal)),
     status TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     answered_at INTEGER
   ) STRICT;
   CREATE TABLE jobs (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     status TEXT NOT NULL,
     request TEXT NOT NULL CHECK (json_valid(request)),
     result TEXT CHECK (result IS NULL OR json_valid(result)),
     error TEXT,
     created_at INTEGER NOT NULL,
     finished_at INTEGER
   ) STRICT;
   CREATE INDEX jobs_kind ON jobs (kind, created_at)`,
  // (moved: into a project)
  'ALTER TABLE designs ADD COLUMN moved INTEGER NOT NULL DEFAULT 0',
  'CREATE TABLE working_state_moved (id INTEGER PRIMARY KEY CHECK (id = 1)) STRICT',
];

const json = (t) => (t == null ? null : JSON.parse(t));
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// The server opens this only when there is an old file to read.
export function openOldDb(file) {
  if (!fs.existsSync(file)) return null;
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    const done = db.prepare('PRAGMA user_version').get().user_version;
    for (let i = done; i < MIGRATIONS.length; i++) {
      db.exec('BEGIN');
      try { db.exec(MIGRATIONS[i]); db.exec(`PRAGMA user_version = ${i + 1}`); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  } catch (e) { db.close(); throw e; }
  const designRow = (r) => ({ id: r.id, name: r.name, design: json(r.design), metrics: json(r.metrics),
    note: r.note, savedAt: iso(r.updated_at) });
  return {
    designs: () => db.prepare('SELECT * FROM designs WHERE moved = 0 ORDER BY updated_at').all().map(designRow),
    designsMoved: () => db.prepare('UPDATE designs SET moved = 1').run().changes,
    state: (keep) => db.prepare('SELECT id FROM working_state_moved').get() ? null : {
      screen: db.prepare('SELECT * FROM screen WHERE id = 1').get(),
      proposals: db.prepare('SELECT * FROM proposals ORDER BY created_at DESC, id DESC LIMIT ?').all(keep),
      jobs: db.prepare('SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT ?').all(keep),
    },
    stateMoved: () => db.prepare('INSERT OR IGNORE INTO working_state_moved (id) VALUES (1)').run(),
    close: () => db.close(),
  };
}
