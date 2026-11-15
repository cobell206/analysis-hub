// The server's storage: one SQLite file (node:sqlite, built into Node; no native module, no service to run), as in the
// suspension project. It keeps what should outlive a restart: the saved designs (the library), the design on the
// user's screen (so an agent can read it with no page open), the agents' proposals and their answers, and the
// finished background jobs (CFD checks, optimizations) with their results. The CFD cases' own files stay on disk
// (cfd/runs, server/cfd/jobs.js keeps the last few).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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
];

const KEEP = { jobs: 200, proposals: 200 };
const json = (t) => (t == null ? null : JSON.parse(t));
const text = (v) => (v == null ? null : JSON.stringify(v));
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// Opens (or creates) the store at `file` (':memory:' for tests and a server without DATA_DIR's folder).
export function openStore(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const done = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = done; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try { db.exec(MIGRATIONS[i]); db.exec(`PRAGMA user_version = ${i + 1}`); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const q = {
    designs: db.prepare('SELECT * FROM designs ORDER BY updated_at DESC'),
    design: db.prepare('SELECT * FROM designs WHERE id = ?'),
    designNamed: db.prepare('SELECT * FROM designs WHERE name = ?'),
    putDesign: db.prepare(`INSERT INTO designs (id, name, design, metrics, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET design = excluded.design, metrics = excluded.metrics, note = excluded.note, updated_at = excluded.updated_at`),
    removeDesign: db.prepare('DELETE FROM designs WHERE id = ?'),
    screen: db.prepare('SELECT * FROM screen WHERE id = 1'),
    putScreen: db.prepare('INSERT INTO screen (id, design, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET design = excluded.design, updated_at = excluded.updated_at'),
    proposal: db.prepare('SELECT * FROM proposals WHERE id = ?'),
    pending: db.prepare("SELECT * FROM proposals WHERE status = 'pending' ORDER BY created_at"),
    putProposal: db.prepare('INSERT INTO proposals (id, proposal, status, created_at, answered_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, answered_at = excluded.answered_at'),
    pruneProposals: db.prepare(`DELETE FROM proposals WHERE id NOT IN (SELECT id FROM proposals ORDER BY created_at DESC LIMIT ${KEEP.proposals})`),
    job: db.prepare('SELECT * FROM jobs WHERE id = ?'),
    latestJob: db.prepare('SELECT * FROM jobs WHERE kind = ? AND status = ? ORDER BY finished_at DESC LIMIT 1'),
    recentJobs: db.prepare('SELECT * FROM jobs WHERE kind = ? AND status = ? ORDER BY finished_at DESC LIMIT ?'),
    putJob: db.prepare(`INSERT INTO jobs (id, kind, status, request, result, error, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, result = excluded.result, error = excluded.error, finished_at = excluded.finished_at`),
    pruneJobs: db.prepare(`DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY created_at DESC LIMIT ${KEEP.jobs})`),
    // jobs that were queued or running when the server stopped never finish
    interrupted: db.prepare("UPDATE jobs SET status = 'failed', error = 'The server stopped before it finished.', finished_at = ? WHERE status IN ('queued', 'running')"),
  };
  const designRow = (r) => r && { id: r.id, name: r.name, design: json(r.design), metrics: json(r.metrics), note: r.note, savedAt: iso(r.updated_at) };
  const proposalRow = (r) => r && { ...json(r.proposal), id: r.id, status: r.status, answeredAt: iso(r.answered_at) };
  const jobRow = (r) => r && { id: r.id, kind: r.kind, status: r.status, request: json(r.request), result: json(r.result), error: r.error, submitted: iso(r.created_at), finished: iso(r.finished_at) };

  return {
    // the library: { id, name, design, metrics (as solved when saved), note, savedAt }; a name is unique (any case),
    // and saving under a name already there replaces that design
    designs: () => q.designs.all().map(designRow),
    design: (id) => designRow(q.design.get(id)),
    designNamed: (name) => designRow(q.designNamed.get(name)),
    saveDesign: ({ name, design, metrics = null, note = '' }) => {
      const now = Date.now();
      q.putDesign.run(randomUUID().slice(0, 8), name, JSON.stringify(design), text(metrics), note, now, now);
      return designRow(q.designNamed.get(name));
    },
    removeDesign: (id) => q.removeDesign.run(id).changes > 0,

    // the design on screen, as the last page sent it: { design, at } or null
    screen: () => { const r = q.screen.get(); return r ? { design: json(r.design), at: iso(r.updated_at) } : null; },
    putScreen: (design, at = Date.now()) => q.putScreen.run(JSON.stringify(design), at),

    // proposals: the agent's { id, name, note, design, changes, metrics, status, at } and the user's answer
    proposal: (id) => proposalRow(q.proposal.get(id)),
    pendingProposals: () => q.pending.all().map(proposalRow),
    putProposal: (p) => {
      const { id, status, answeredAt, ...rest } = p;
      q.putProposal.run(id, JSON.stringify(rest), status, Date.parse(rest.at) || Date.now(), answeredAt ? Date.parse(answeredAt) : null);
      q.pruneProposals.run();
    },

    // background jobs: { id, kind ('cfd' | 'optimize' | 'pareto'), status, request, result, error, submitted,
    // finished }; the newest 200 are kept
    job: (id) => jobRow(q.job.get(id)),
    latestJob: (kind, status = 'done') => jobRow(q.latestJob.get(kind, status)),
    // the newest n jobs of a kind in a status, newest first
    recentJobs: (kind, n = 200, status = 'done') => q.recentJobs.all(kind, status, n).map(jobRow),
    putJob: (j) => {
      q.putJob.run(j.id, j.kind, j.status, JSON.stringify(j.request), text(j.result), j.error ?? null, Date.parse(j.submitted) || Date.now(), j.finished ? Date.parse(j.finished) : null);
      q.pruneJobs.run();
    },
    interruptJobs: () => q.interrupted.run(Date.now()).changes,
    close: () => db.close(),
  };
}
