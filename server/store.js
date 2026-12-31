// Each user's working state in Postgres: the designs their pages last sent, proposals and answers, and jobs.
const KEEP = 200;
const now = () => new Date().toISOString();
const iso = (value) => (value == null ? null : new Date(value).toISOString());
const json = (value) => (value == null ? null : JSON.parse(value));
const text = (value) => (value == null ? null : JSON.stringify(value));

const screenRow = (r) => r ? { design: json(r.design), at: iso(r.updated_at) } : null;
const proposalRow = (r) => r && { ...json(r.proposal), id: r.id, status: r.status, answeredAt: iso(r.answered_at) };
const jobRow = (r) => r && { id: r.id, org: r.org_id, kind: r.kind, status: r.status, request: json(r.request), result: json(r.result),
  error: r.error, submitted: iso(r.created_at), finished: iso(r.finished_at) };

const SCREEN = 'INSERT INTO screens (user_id, page, design, updated_at) VALUES ($1, $2, $3, $4)';
const PROPOSAL = `INSERT INTO proposals (user_id, id, proposal, status, created_at, answered_at)
  VALUES ($1, $2, $3, $4, $5, $6)`;
const JOB = `INSERT INTO jobs (user_id, id, kind, status, request, result, error, created_at, finished_at, org_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;
const ACTIVE = "status IN ('queued', 'running')";

// Prune after the upsert commits so concurrent writers' pruning can see their rows.
async function prune(db, table, user) {
  // Active jobs can outlive the newest 200. Check their status again when deleting.
  const eligible = table === 'jobs' ? `NOT (${ACTIVE})` : 'true';
  let n;
  do {
    n = await db.run(`DELETE FROM ${table} WHERE user_id = $1 AND ${eligible} AND id IN
      (SELECT id FROM (SELECT id, status FROM ${table} WHERE user_id = $1
        ORDER BY created_at DESC, id DESC OFFSET ${KEEP}) AS older WHERE ${eligible} LIMIT ${KEEP})`, [user]);
  } while (n === KEEP);
}

// db can be a handle or the promise of an in-memory database. A user's org is the default for new jobs.
export function createStore(db) {
  const query = async (sql, params) => (await db).query(sql, params);
  return {
    of: (user, org = null) => ({
      screen: async (page = 'heatsink') => screenRow((await query(
        'SELECT design, updated_at FROM screens WHERE user_id = $1 AND page = $2', [user, page]))[0]),
      putScreen: async (design, page = 'heatsink') => {
        // (only over an older one: a write the database made the server repeat must not replace a newer design)
        await (await db).run(`${SCREEN} ON CONFLICT (user_id, page) DO UPDATE SET design = excluded.design,
          updated_at = excluded.updated_at WHERE screens.updated_at <= excluded.updated_at`, [user, page, JSON.stringify(design), now()]);
      },
      proposal: async (id) => proposalRow((await query(
        'SELECT * FROM proposals WHERE user_id = $1 AND id = $2', [user, id]))[0]),
      pendingProposals: async () => (await query(
        "SELECT * FROM proposals WHERE user_id = $1 AND status = 'pending' ORDER BY created_at, id", [user])).map(proposalRow),
      putProposal: async ({ id, status, answeredAt, ...p }) => {
        const q = await db;
        await q.run(`${PROPOSAL} ON CONFLICT (user_id, id) DO UPDATE SET status = excluded.status,
          answered_at = excluded.answered_at`, [user, id, JSON.stringify(p), status, iso(Date.parse(p.at) || Date.now()), iso(answeredAt)]);
        await prune(q, 'proposals', user);
      },
      job: async (id) => jobRow((await query('SELECT * FROM jobs WHERE user_id = $1 AND id = $2', [user, id]))[0]),
      latestJob: async (kind, status = 'done') => jobRow((await query(`SELECT * FROM jobs
        WHERE user_id = $1 AND kind = $2 AND status = $3
        ORDER BY finished_at DESC NULLS LAST, id DESC LIMIT 1`, [user, kind, status]))[0]),
      recentJobs: async (kind, n = KEEP, status = 'done') => (await query(`SELECT * FROM jobs
        WHERE user_id = $1 AND kind = $2 AND status = $3
        ORDER BY finished_at DESC NULLS LAST, id DESC LIMIT $4`, [user, kind, status, n < 0 ? KEEP : n])).map(jobRow),
      putJob: async (j) => {
        const q = await db;
        await q.run(`${JOB} ON CONFLICT (user_id, id) DO UPDATE SET status = excluded.status, request = excluded.request,
          result = excluded.result, error = excluded.error, finished_at = excluded.finished_at`, [user, j.id, j.kind, j.status, JSON.stringify(j.request),
          text(j.result), j.error ?? null, iso(Date.parse(j.submitted) || Date.now()), iso(j.finished), j.org ?? org]);
        await prune(q, 'jobs', user);
      },
    }),
    // At startup, the last local server's unfinished jobs can no longer complete. Update one user's batch at a time.
    interruptJobs: async () => {
      const q = await db, at = now();
      let cut = 0;
      for (const { user_id: user } of await q.query(`SELECT DISTINCT user_id FROM jobs WHERE ${ACTIVE}`)) {
        let n;
        do {
          n = await q.run(`UPDATE jobs SET status = 'failed', error = 'The server stopped before it finished.',
            finished_at = $2 WHERE user_id = $1 AND ${ACTIVE} AND id IN
            (SELECT id FROM jobs WHERE user_id = $1 AND ${ACTIVE} LIMIT ${KEEP})`, [user, at]);
          cut += n;
        } while (n === KEEP);
      }
      return cut;
    },
  };
}

// Copy the old rows with their original timestamps. If SQLite has yet to record a successful copy, the Postgres
// keys let startup retry without writing over a design, answer or job that is already there.
export async function moveOldState(old, db, user) {
  const state = old.state(KEEP);
  if (!state) return;
  await db.tx(async (q) => {
    const { screen, proposals, jobs } = state;
    if (screen) await q.run(`${SCREEN} ON CONFLICT (user_id, page) DO NOTHING`, [user, 'heatsink', screen.design, iso(screen.updated_at)]);
    for (const r of proposals) await q.run(`${PROPOSAL} ON CONFLICT (user_id, id) DO NOTHING`,
      [user, r.id, r.proposal, r.status, iso(r.created_at), iso(r.answered_at)]);
    for (const r of jobs) await q.run(`${JOB} ON CONFLICT (user_id, id) DO NOTHING`,
      [user, r.id, r.kind, r.status, r.request, r.result, r.error, iso(r.created_at), iso(r.finished_at), null]);
    await prune(q, 'proposals', user);
    await prune(q, 'jobs', user);
  });
  old.stateMoved();
}
