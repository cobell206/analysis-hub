// What users keep (in server/pg.js's database): organizations, their members, projects, the calculations in them and
// the runs made from a calculation.
//   an organization (a company's account, or one person's: everyone has one)  →  projects
//   a project  →  calculations: a heat sink, a beam, a joint or a CFD set-up, each its inputs and the headline
//                 results as solved when saved
//   a calculation  →  runs: its CFD checks, each the request, the result and where its files are (kept LIMITS.days)
// A deleted project or calculation is hidden and its name is free. It can be restored for LIMITS.days, then it
// and everything it holds can be removed for good. A deleted account (hosted: server/me.js) marks the user and each
// organization no one else is in, kept LIMITS.days for support to restore by hand, then removed the same way but for
// the user's row, kept with only its id and dates so the account is refused for good.
// Every operation names the user it is for and reaches only what that user's organizations hold; to anyone else a
// thing is not there (404, never 403: its existence isn't theirs to know). Roles: a member reads and writes projects;
// an admin also manages members; an owner also makes owners. An organization always has an owner.
// Errors meant for the caller carry expose and an HTTP status.
import { randomUUID } from 'node:crypto';

export const KINDS = ['heatsink', 'beam', 'joint', 'cfd'];
export const ROLES = ['owner', 'admin', 'member'];
// how much one organization, project and calculation may hold live
export const LIMITS = { name: 48, note: 1000, bytes: 200_000, projects: 100, calculations: 100, runs: 20, days: 30 };

const bad = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });
const gone = (what) => bad(`No such ${what}.`, 404);
const now = () => new Date().toISOString();
const iso = (d) => (d ? new Date(d).toISOString() : null);
const days = () => LIMITS.days * 864e5;
const expiresAt = (at) => new Date(new Date(at).getTime() + days()).toISOString();
const past = (at) => at && expiresAt(at) < now();
const deletedMark = '\x01', deletedKey = (id) => `${deletedMark}${id}`;
const purging = '\x02';
// rows removed per statement where a table can hold more than one transaction may write (DSQL's 3,000)
const BATCH = 1000;
const deletion = (row) => ({ deletedAt: iso(row.deleted_at), expiresAt: expiresAt(row.deleted_at) });
const json = (t) => (t == null ? null : JSON.parse(t));
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function named(v, what = 'name') {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > LIMITS.name) throw bad(`${what}: 1–${LIMITS.name} characters.`);
  if (/\p{Cc}/u.test(v)) throw bad(`${what}: no control characters.`);
  return s;
}
// a person's own name (server/me.js): a name, as above, or none (null, or nothing but spaces) to clear it
export const personName = (v) => (v === null || (typeof v === 'string' && !v.trim()) ? null : named(v));
function restoreName(name, rows) {
  const taken = new Set(rows.map((row) => row.name_key));
  let nm = name;
  for (let i = 2; taken.has(nm.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    nm = name.slice(0, LIMITS.name - suffix.length).replace(/[\uD800-\uDBFF]$/u, '') + suffix;
  }
  return nm;
}
const noted = (v) => (typeof v === 'string' ? v.slice(0, LIMITS.note) : '');
// an object as the text kept, within the size one may be
function kept(v, what) {
  if (!plain(v)) throw bad(`${what}: an object.`);
  const t = JSON.stringify(v);
  if (t.length > LIMITS.bytes) throw bad(`${what}: at most ${LIMITS.bytes / 1000} kB.`);
  return t;
}
// a name already taken (the database's unique rule) as the caller's error
const unique = async (fn, message) => { try { return await fn(); } catch (e) { if (e.code === '23505') throw bad(message, 409); throw e; } };

const projectView = (p) => ({ id: p.id, org: p.org_id, name: p.name, note: p.note, updatedAt: iso(p.updated_at) });
const summary = (c) => ({ id: c.id, kind: c.kind, name: c.name, results: json(c.results), updatedAt: iso(c.updated_at) });
const withProject = (c) => ({ ...summary(c), project: { id: c.project_id, name: c.project_name } });
const runView = (r) => ({ id: r.id, kind: r.kind, status: r.status, request: json(r.request), result: json(r.result), error: r.error, files: r.files, bytes: Number(r.bytes), expiresAt: iso(r.expires_at), submitted: iso(r.created_at), finished: iso(r.finished_at) });

export function createWorkspace(db) {
  const role = async (q, user, org) => (await q.query('SELECT role FROM members WHERE org_id = $1 AND user_id = $2', [org, user]))[0]?.role || null;
  const inOrg = async (q, user, org) => { const r = typeof org === 'string' ? await role(q, user, org) : null; if (!r) throw gone('organization'); return r; };
  const manages = async (q, user, org) => { const r = await inOrg(q, user, org); if (r === 'member') throw bad('Only an owner or an admin manages members.', 403); return r; };
  const owners = async (q, org) => (await q.query("SELECT COUNT(*)::int AS n FROM members WHERE org_id = $1 AND role = 'owner'", [org]))[0].n;
  // a live project or calculation in the user's organizations, or its row for checking a restore
  const projectRow = async (q, user, id, restoring = false) => {
    const [p] = await q.query(`SELECT p.* FROM projects p JOIN members m ON m.org_id = p.org_id AND m.user_id = $2
      WHERE p.id = $1${restoring ? '' : ' AND p.deleted_at IS NULL'}`, [id, user]);
    if (!p) throw gone('project');
    return p;
  };
  const calcRow = async (q, user, id, restoring = false) => {
    const [c] = await q.query(`SELECT c.*, p.name AS project_name, p.deleted_at AS project_deleted_at,
      p.name_key AS project_key FROM calculations c JOIN projects p ON p.id = c.project_id
      JOIN members m ON m.org_id = p.org_id AND m.user_id = $2
      WHERE c.id = $1${restoring ? '' : ' AND c.deleted_at IS NULL AND p.deleted_at IS NULL'}`, [id, user]);
    if (!c) throw gone('calculation');
    return c;
  };
  // Serialize changes to a project's contents with each other and with deletion. Recheck the row after the write
  // for Postgres, where a transaction can see changes made while it waited; DSQL retries a conflicting write.
  const lockProject = (q, id) => q.run('UPDATE projects SET updated_at = updated_at WHERE id = $1', [id]);
  const changeProject = async (q, user, id) => {
    await projectRow(q, user, id);
    await lockProject(q, id);
    return projectRow(q, user, id);
  };
  const changeCalculation = async (q, user, id, restoring) => {
    const c = await calcRow(q, user, id, restoring);
    await lockProject(q, c.project_id);
    return calcRow(q, user, id, restoring);
  };
  // Creating and restoring a project share the organization's live limit and name space.
  const lockOrg = (q, org) => q.run('UPDATE orgs SET name = name WHERE id = $1', [org]);
  const projectNames = (q, org) => q.query('SELECT name_key FROM projects WHERE org_id = $1 AND deleted_at IS NULL', [org]);
  const calculationNames = (q, project) => q.query('SELECT kind, name_key FROM calculations WHERE project_id = $1 AND deleted_at IS NULL', [project]);
  const projectLimit = (rows, status) => { if (rows.length >= LIMITS.projects) throw bad(`An organization holds ${LIMITS.projects} projects.`, status); };
  const calculationLimit = (rows, status) => { if (rows.length >= LIMITS.calculations) throw bad(`A project holds ${LIMITS.calculations} calculations.`, status); };
  const touch = (q, project, at) => q.run('UPDATE projects SET updated_at = $2 WHERE id = $1', [project, at]);
  const calcView = async (q, c) => ({
    ...withProject(c), inputs: json(c.inputs), version: c.version,
    runs: (await q.query('SELECT * FROM runs WHERE calculation_id = $1 ORDER BY created_at DESC', [c.id])).map(runView),
  });

  const orgs = (user) => db.query('SELECT o.id, o.name, m.role FROM orgs o JOIN members m ON m.org_id = o.id WHERE m.user_id = $1 ORDER BY o.created_at, o.id', [user]);
  const createOrg = async (user, name) => {
    const id = randomUUID(), at = now(), nm = named(name);
    await db.tx(async (q) => {
      await q.run('INSERT INTO orgs (id, name, created_at) VALUES ($1, $2, $3)', [id, nm, at]);
      await q.run("INSERT INTO members (org_id, user_id, role, joined_at) VALUES ($1, $2, 'owner', $3)", [id, user, at]);
    });
    return { id, name: nm, role: 'owner' };
  };

  const purge = async (at, org = null) => {
    const cutoff = new Date(new Date(at).getTime() - days()).toISOString(), files = [];
    const projects = await db.query(`SELECT id FROM projects WHERE deleted_at IS NOT NULL
      AND (deleted_at < $1 OR name_key = $3 || id) AND ($2::text IS NULL OR org_id = $2)`, [cutoff, org, purging]);
    for (const { id } of projects) {
      // Deleted calculations don't count toward the live limit. Remove at most 100 × (1 calculation + 20 runs)
      // per transaction, keeping the project closed to restores if a later batch still needs to finish.
      let more;
      do {
        more = await db.tx(async (q) => {
          if (!await lockProject(q, id)) return null;
          const [p] = await q.query('SELECT name_key, deleted_at FROM projects WHERE id = $1', [id]);
          if (!p.deleted_at || (p.name_key !== purging + id && iso(p.deleted_at) >= cutoff)) return null;
          const batch = 'SELECT id FROM calculations WHERE project_id = $1 ORDER BY id LIMIT $2';
          const params = [id, LIMITS.calculations];
          const rows = await q.query(`SELECT files FROM runs WHERE calculation_id IN (${batch}) AND files IS NOT NULL`, params);
          await q.run(`DELETE FROM runs WHERE calculation_id IN (${batch})`, params);
          await q.run(`DELETE FROM calculations WHERE id IN (${batch})`, params);
          const remaining = await q.query('SELECT 1 FROM calculations WHERE project_id = $1 LIMIT 1', [id]);
          if (remaining.length) {
            if (p.name_key !== purging + id) await q.run('UPDATE projects SET name_key = $2 WHERE id = $1', [id, purging + id]);
          } else await q.run('DELETE FROM projects WHERE id = $1', [id]);
          return { rows, again: remaining.length > 0 };
        });
        if (more) for (const row of more.rows) files.push(row.files);
      } while (more?.again);
    }
    const calculations = await db.query(`SELECT c.id, c.project_id FROM calculations c JOIN projects p ON p.id = c.project_id
      WHERE c.deleted_at < $1 AND ($2::text IS NULL OR p.org_id = $2)`, [cutoff, org]);
    for (const { id, project_id } of calculations) {
      const rows = await db.tx(async (q) => {
        if (!await lockProject(q, project_id)) return [];
        if (!(await q.query('SELECT 1 FROM calculations WHERE id = $1 AND deleted_at < $2', [id, cutoff])).length) return [];
        const rows = await q.query('SELECT files FROM runs WHERE calculation_id = $1 AND files IS NOT NULL', [id]);
        await q.run('DELETE FROM runs WHERE calculation_id = $1', [id]);
        await q.run('DELETE FROM calculations WHERE id = $1', [id]);
        return rows;
      });
      for (const row of rows) files.push(row.files);
    }
    return files;
  };

  // Deletes the rows `where` picks from a table, BATCH at a time, each batch its own statement.
  const drain = async (table, where, params) => {
    let n;
    do {
      n = await db.run(`DELETE FROM ${table} WHERE ${where} AND id IN (SELECT id FROM ${table} WHERE ${where} LIMIT ${BATCH})`, params);
    } while (n === BATCH);
  };

  // Accounts deleted LIMITS.days before `at`, removed for good: each organization marked with the account (what its
  // projects hold, by purge; then its tokens, its member and itself), then the user's own rows (screens, proposals,
  // jobs) and all that is personal on the user's row (its name). The row itself stays, as a tombstone of its id (a
  // random sub, not personal) and its dates, so that sub is refused for good (server/hosted.js), even if its sign-in
  // outlived the deletion. Nothing of anyone else's: an organization is marked only when no one else is in it, and
  // the account left every other one. One that holds a project or another member again (restored by hand) is kept,
  // with its user, for the next run; a tombstone with nothing left is not looked at again. → the run files to delete,
  // as purge's.
  const purgeAccounts = async (at) => {
    const cutoff = new Date(new Date(at).getTime() - days()).toISOString(), files = [];
    // (a column added to users that holds anything personal is cleared below and looked for here)
    const left = await db.query(`SELECT u.id FROM users u WHERE u.deleted_at < $1 AND (u.name IS NOT NULL
      OR EXISTS (SELECT 1 FROM members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = u.id AND o.deleted_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM screens s WHERE s.user_id = u.id) OR EXISTS (SELECT 1 FROM proposals p WHERE p.user_id = u.id)
      OR EXISTS (SELECT 1 FROM jobs j WHERE j.user_id = u.id))`, [cutoff]);
    for (const { id: user } of left) {
      let kept = false;
      const marked = await db.query(`SELECT o.id FROM orgs o JOIN members m ON m.org_id = o.id AND m.user_id = $1
        WHERE o.deleted_at IS NOT NULL`, [user]);
      for (const { id: org } of marked) {
        files.push(...await purge(at, org));
        if ((await db.query(`SELECT 1 FROM projects WHERE org_id = $1
          UNION ALL SELECT 1 FROM members WHERE org_id = $1 AND user_id <> $2 LIMIT 1`, [org, user])).length) {
          kept = true;
          continue;
        }
        await drain('token_ledger', 'org_id = $1', [org]);
        await db.tx(async (q) => {
          await q.run('DELETE FROM token_balances WHERE org_id = $1', [org]);
          await q.run('DELETE FROM members WHERE org_id = $1', [org]);
          await q.run('DELETE FROM orgs WHERE id = $1', [org]);
        });
      }
      if (kept) continue;
      await drain('proposals', 'user_id = $1', [user]);
      await drain('jobs', 'user_id = $1', [user]);
      await db.tx(async (q) => {
        await q.run('DELETE FROM screens WHERE user_id = $1', [user]);
        await q.run('UPDATE users SET name = NULL WHERE id = $1', [user]);
      });
    }
    return files;
  };

  return {
    // The user's organizations: [{ id, name, role }], the first they joined first. Someone with none gets their own,
    // named `name`, with a first project in it, so everyone has somewhere to save.
    enter: async (user, name = 'Personal') => {
      const mine = await orgs(user);
      if (mine.length) return mine;
      const o = await createOrg(user, name), at = now();
      await db.run('INSERT INTO projects (id, org_id, name, name_key, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [randomUUID(), o.id, 'First project', 'first project', user, at]);
      return [o];
    },
    orgs,
    createOrg,
    // an owner or an admin renames the organization: { id, name, role (the user's) }
    renameOrg: (user, org, name) => db.tx(async (q) => {
      const mine = await inOrg(q, user, org);
      if (mine === 'member') throw bad('Only an owner or an admin renames an organization.', 403);
      const nm = named(name);
      await q.run('UPDATE orgs SET name = $2 WHERE id = $1', [org, nm]);
      return { id: org, name: nm, role: mine };
    }),

    // members: [{ user, role, joinedAt }]
    members: async (user, org) => {
      await inOrg(db, user, org);
      return (await db.query('SELECT user_id, role, joined_at FROM members WHERE org_id = $1 ORDER BY joined_at, user_id', [org])).map((m) => ({ user: m.user_id, role: m.role, joinedAt: iso(m.joined_at) }));
    },
    // adds target to the organization, or changes their role
    setMember: (user, org, target, as) => db.tx(async (q) => {
      if (!ROLES.includes(as)) throw bad(`role: ${ROLES.join(', ')}.`);
      if (typeof target !== 'string' || !target) throw bad('user: who to add.');
      const mine = await manages(q, user, org), theirs = await role(q, target, org);
      if ((as === 'owner' || theirs === 'owner') && mine !== 'owner') throw bad('Only an owner makes or changes an owner.', 403);
      if (theirs === 'owner' && as !== 'owner' && await owners(q, org) === 1) throw bad('An organization keeps an owner: make another first.');
      await q.run('INSERT INTO members (org_id, user_id, role, joined_at) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role', [org, target, as, now()]);
    }),
    // takes target out (anyone may leave; an admin or owner removes others)
    removeMember: (user, org, target) => db.tx(async (q) => {
      const mine = user === target ? await inOrg(q, user, org) : await manages(q, user, org), theirs = await role(q, target, org);
      if (!theirs) throw gone('member');
      if (theirs === 'owner' && mine !== 'owner') throw bad('Only an owner removes an owner.', 403);
      if (theirs === 'owner' && await owners(q, org) === 1) throw bad('An organization keeps an owner: make another first.');
      await q.run('DELETE FROM members WHERE org_id = $1 AND user_id = $2', [org, target]);
    }),

    // an organization's projects, the last changed first: [{ id, org, name, note, updatedAt, calculations (how many) }]
    projects: async (user, org) => {
      await inOrg(db, user, org);
      const rows = await db.query(`SELECT p.*, (SELECT COUNT(*) FROM calculations c
        WHERE c.project_id = p.id AND c.deleted_at IS NULL)::int AS calculations FROM projects p
        WHERE p.org_id = $1 AND p.deleted_at IS NULL ORDER BY p.updated_at DESC, p.name_key`, [org]);
      return rows.map((p) => ({ ...projectView(p), calculations: p.calculations }));
    },
    createProject: async (user, org, { name, note } = {}) => {
      await inOrg(db, user, org);
      const nm = named(name), id = randomUUID(), nt = noted(note);
      return unique(() => db.tx(async (q) => {
        await lockOrg(q, org);
        await inOrg(q, user, org);
        projectLimit(await projectNames(q, org));
        const at = now();
        await q.run('INSERT INTO projects (id, org_id, name, name_key, note, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)', [id, org, nm, nm.toLowerCase(), nt, user, at]);
        return { id, org, name: nm, note: nt, updatedAt: at, calculations: 0 };
      }), `There is already a project named “${nm}”.`);
    },
    // a project with its calculations, the last changed first: each { id, kind, name, results, updatedAt, runs (how many) }
    project: async (user, id) => {
      const p = await projectRow(db, user, id);
      const rows = await db.query(`SELECT c.*, (SELECT COUNT(*) FROM runs r WHERE r.calculation_id = c.id)::int AS runs
        FROM calculations c JOIN projects p ON p.id = c.project_id
        WHERE c.project_id = $1 AND c.deleted_at IS NULL AND p.deleted_at IS NULL
        ORDER BY c.updated_at DESC, c.name_key`, [id]);
      return { ...projectView(p), calculations: rows.map((c) => ({ ...summary(c), runs: c.runs })) };
    },
    updateProject: (user, id, { name, note } = {}) => db.tx(async (q) => {
      const { org_id } = await projectRow(q, user, id);
      await lockOrg(q, org_id);
      await lockProject(q, id);
      const p = await projectRow(q, user, id);
      const nm = name === undefined ? p.name : named(name), nt = note === undefined ? p.note : noted(note), at = now();
      await unique(() => q.run('UPDATE projects SET name = $2, name_key = $3, note = $4, updated_at = $5 WHERE id = $1', [id, nm, nm.toLowerCase(), nt, at]), `There is already a project named “${nm}”.`);
      return { ...projectView(p), name: nm, note: nt, updatedAt: at };
    }),
    // A project hides all it holds. Its calculations keep their own deletion dates, if they have any.
    removeProject: (user, id) => db.tx(async (q) => {
      await changeProject(q, user, id);
      await q.run('UPDATE projects SET deleted_at = $2, deleted_by = $3, name_key = $4 WHERE id = $1',
        [id, now(), user, deletedKey(id)]);
    }),
    restoreProject: (user, id) => db.tx(async (q) => {
      const { org_id } = await projectRow(q, user, id, true);
      await lockOrg(q, org_id);
      await lockProject(q, id);
      const p = await projectRow(q, user, id, true);
      if (!p.deleted_at || p.name_key === purging + id || past(p.deleted_at)) throw gone('project');
      const names = await projectNames(q, p.org_id);
      projectLimit(names, 409);
      const nm = restoreName(p.name, names), at = now();
      await q.run(`UPDATE projects SET name = $2, name_key = $3, updated_at = $4, deleted_at = NULL, deleted_by = NULL
        WHERE id = $1`, [id, nm, nm.toLowerCase(), at]);
      const calculations = await calculationNames(q, id);
      return { ...projectView(p), name: nm, updatedAt: at, calculations: calculations.length };
    }),

    // A calculation: { id, project { id, name }, kind, name, inputs, results, version (counts its saves), updatedAt,
    // runs (the newest first) }. A name is unique among a project's calculations of one kind.
    createCalculation: (user, project, { kind, name, inputs, results = null } = {}) => db.tx(async (q) => {
      const p = await changeProject(q, user, project);
      if (!KINDS.includes(kind)) throw bad(`kind: ${KINDS.join(', ')}.`);
      const nm = named(name), at = now(), id = randomUUID(), i = kept(inputs, 'inputs'), r = results == null ? null : kept(results, 'results');
      calculationLimit(await calculationNames(q, project));
      await unique(() => q.run('INSERT INTO calculations (id, project_id, kind, name, name_key, inputs, results, created_by, updated_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $9)', [id, project, kind, nm, nm.toLowerCase(), i, r, user, at]), `“${p.name}” already has one named “${nm}”.`);
      await touch(q, project, at);
      return { id, kind, name: nm, results: json(r), updatedAt: at, project: { id: project, name: p.name }, inputs: json(i), version: 1, runs: [] };
    }),
    calculation: async (user, id) => calcView(db, await calcRow(db, user, id)),
    // saves over it: any of name, inputs, results. With version (the one it was opened at), a save by someone else
    // since is not written over: 409.
    saveCalculation: (user, id, { name, inputs, results, version } = {}) => db.tx(async (q) => {
      const c = await changeCalculation(q, user, id);
      if (version !== undefined && version !== c.version) throw bad('It was saved by someone else since you opened it.', 409);
      const nm = name === undefined ? c.name : named(name), at = now();
      const i = inputs === undefined ? c.inputs : kept(inputs, 'inputs'), r = results === undefined ? c.results : results === null ? null : kept(results, 'results');
      await unique(() => q.run('UPDATE calculations SET name = $2, name_key = $3, inputs = $4, results = $5, version = version + 1, updated_by = $6, updated_at = $7 WHERE id = $1', [id, nm, nm.toLowerCase(), i, r, user, at]), `“${c.project_name}” already has one named “${nm}”.`);
      await touch(q, c.project_id, at);
      return calcView(q, { ...c, name: nm, inputs: i, results: r, version: c.version + 1, updated_at: at });
    }),
    removeCalculation: (user, id) => db.tx(async (q) => {
      const c = await changeCalculation(q, user, id), at = now();
      await q.run('UPDATE calculations SET deleted_at = $2, deleted_by = $3, name_key = $4 WHERE id = $1',
        [id, at, user, deletedKey(id)]);
      await touch(q, c.project_id, at);
    }),
    restoreCalculation: (user, id) => db.tx(async (q) => {
      const c = await changeCalculation(q, user, id, true);
      if (past(c.deleted_at)) throw gone('calculation');
      if (c.project_deleted_at) {
        if (past(c.project_deleted_at) || c.project_key === purging + c.project_id) throw gone('calculation');
        throw bad('Restore the project first.', 409);
      }
      if (!c.deleted_at) throw gone('calculation');
      const names = await calculationNames(q, c.project_id);
      calculationLimit(names, 409);
      const nm = restoreName(c.name, names.filter((row) => row.kind === c.kind)), at = now();
      await q.run(`UPDATE calculations SET name = $2, name_key = $3, updated_at = $4, deleted_at = NULL, deleted_by = NULL
        WHERE id = $1`, [id, nm, nm.toLowerCase(), at]);
      await touch(q, c.project_id, at);
      return withProject({ ...c, name: nm, updated_at: at });
    }),
    // every calculation of a kind the user can reach, the last changed first (an agent's list):
    // [{ id, kind, name, results, updatedAt, project { id, name } }]
    calculations: async (user, kind) => {
      const rows = await db.query(`SELECT c.*, p.name AS project_name FROM calculations c JOIN projects p ON p.id = c.project_id
        JOIN members m ON m.org_id = p.org_id AND m.user_id = $1
        WHERE c.kind = $2 AND c.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY c.updated_at DESC, c.name_key`, [user, kind]);
      return rows.map(withProject);
    },
    // those named `name` (any case), in the project named `project` if one is given
    named: async (user, kind, name, project = null) => {
      const rows = await db.query(`SELECT c.*, p.name AS project_name FROM calculations c JOIN projects p ON p.id = c.project_id JOIN members m ON m.org_id = p.org_id AND m.user_id = $1
        WHERE c.kind = $2 AND c.deleted_at IS NULL AND p.deleted_at IS NULL AND c.name_key = $3
        AND ($4::text IS NULL OR p.name_key = $4) ORDER BY c.updated_at DESC`, [user, kind, String(name).trim().toLowerCase(), project == null ? null : String(project).trim().toLowerCase()]);
      return rows.map((c) => ({ ...withProject(c), inputs: json(c.inputs) }));
    },
    deleted: async (user, org, drop = () => {}) => {
      await inOrg(db, user, org);
      await drop(await purge(now(), org));
      const rows = await db.query(`SELECT p.id, p.name, p.deleted_at, (SELECT COUNT(*) FROM calculations c
        WHERE c.project_id = p.id AND c.deleted_at IS NULL)::int AS calculations,
        NULL::text AS kind, NULL::text AS project_id, NULL::text AS project_name
        FROM projects p WHERE p.org_id = $1 AND p.deleted_at IS NOT NULL
        UNION ALL
        SELECT c.id, c.name, c.deleted_at, NULL::int, c.kind, c.project_id, p.name
        FROM calculations c JOIN projects p ON p.id = c.project_id
        WHERE p.org_id = $1 AND p.deleted_at IS NULL AND c.deleted_at IS NOT NULL
        ORDER BY deleted_at DESC, id`, [org]);
      return {
        projects: rows.filter((p) => p.project_id === null)
          .map((p) => ({ id: p.id, name: p.name, calculations: p.calculations, ...deletion(p) })),
        calculations: rows.filter((c) => c.project_id !== null).map((c) => ({ id: c.id, kind: c.kind, name: c.name,
          project: { id: c.project_id, name: c.project_name }, ...deletion(c) })),
      };
    },
    // Everything deleted LIMITS.days before `at`: projects, calculations, then accounts. → the run files to delete.
    purgeDeleted: async (at = now()) => [...await purge(at), ...await purgeAccounts(at)],

    // Deletes the user's account, all at once. Refused (409, naming them, with orgs: [{ id, name }]) while they are
    // the only owner of an organization others are in: they make another owner first. Otherwise each organization no
    // one else is in is marked deleted with its live projects, which hide their calculations as removeProject's do
    // (at most LIMITS.projects rows each, well inside DSQL's per-transaction limit); the user leaves every other one;
    // and the user is marked, for good. They stay a member of their own organizations, so clearing the marks restores
    // it all until purgeAccounts. → { orgs: the ids marked, left: the ids left }, or null for an account already deleted.
    removeAccount: (user) => db.tx(async (q) => {
      const at = now();
      // (first: of two deletions at once, the second finds it done)
      if (!await q.run('UPDATE users SET deleted_at = $2 WHERE id = $1 AND deleted_at IS NULL', [user, at])) return null;
      const mine = await q.query(`SELECT o.id, o.name, m.role,
          (SELECT COUNT(*) FROM members x WHERE x.org_id = o.id)::int AS members,
          (SELECT COUNT(*) FROM members x WHERE x.org_id = o.id AND x.role = 'owner')::int AS owners
        FROM members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 ORDER BY o.created_at, o.id`, [user]);
      const held = mine.filter((o) => o.members > 1 && o.role === 'owner' && o.owners === 1);
      if (held.length) {
        throw Object.assign(bad(`Make another owner first: ${held.map((o) => o.name).join(', ')}.`, 409),
          { orgs: held.map(({ id, name }) => ({ id, name })) });
      }
      const own = mine.filter((o) => o.members === 1), left = mine.filter((o) => o.members > 1);
      for (const { id } of own) {
        await q.run('UPDATE orgs SET deleted_at = $2 WHERE id = $1', [id, at]);
        await q.run(`UPDATE projects SET deleted_at = $2, deleted_by = $3, name_key = $4 || id
          WHERE org_id = $1 AND deleted_at IS NULL`, [id, at, user, deletedMark]);
      }
      for (const { id } of left) await q.run('DELETE FROM members WHERE org_id = $1 AND user_id = $2', [id, user]);
      return { orgs: own.map((o) => o.id), left: left.map((o) => o.id) };
    }),

    // A run of a calculation, written as it is submitted and again as it finishes (by its id):
    // { id, kind ('cfd'), status, request, result, error, files (where its files are, if kept), bytes (their size),
    // submitted, finished }. Its files may go LIMITS.days after it finishes (expiresAt); a calculation keeps its
    // newest LIMITS.runs runs.
    putRun: (user, calculation, run) => db.tx(async (q) => {
      const c = await changeCalculation(q, user, calculation), finished = run.finished || null, files = run.files || null;
      const expires = files && finished ? expiresAt(finished) : null;
      const written = await q.run(`INSERT INTO runs (id, calculation_id, kind, status, request, result, error, files, bytes, expires_at, created_by, created_at, finished_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, result = EXCLUDED.result, error = EXCLUDED.error, files = EXCLUDED.files, bytes = EXCLUDED.bytes, expires_at = EXCLUDED.expires_at, finished_at = EXCLUDED.finished_at
        WHERE runs.calculation_id = EXCLUDED.calculation_id`,
      [run.id, c.id, run.kind, run.status, JSON.stringify(run.request ?? {}), run.result == null ? null : JSON.stringify(run.result), run.error ?? null, files, files ? Math.round(run.bytes || 0) : 0, expires, user, run.submitted || now(), finished]);
      // (a run id is one calculation's: the write above leaves another calculation's run alone)
      if (!written) throw bad('That run belongs to another calculation.', 409);
      await q.run('DELETE FROM runs WHERE calculation_id = $1 AND id NOT IN (SELECT id FROM runs WHERE calculation_id = $1 ORDER BY created_at DESC LIMIT $2)', [c.id, LIMITS.runs]);
    }),
    // The uploaded CAD parts that CFD calculations and their runs name, deleted ones included while they can be
    // restored: the local server keeps these when it clears old uploads.
    cfdParts: async () => {
      const rows = await db.query(`SELECT inputs AS setup FROM calculations WHERE kind = 'cfd'
        UNION ALL SELECT r.request FROM runs r JOIN calculations c ON c.id = r.calculation_id WHERE c.kind = 'cfd'`);
      return [...new Set(rows.map((r) => json(r.setup)?.part).filter((id) => typeof id === 'string'))];
    },
    // what an organization's runs keep in files now: { bytes, runs }
    storage: async (user, org) => {
      await inOrg(db, user, org);
      const [s] = await db.query(`SELECT COALESCE(SUM(r.bytes), 0)::float8 AS bytes, COUNT(*)::int AS runs FROM runs r JOIN calculations c ON c.id = r.calculation_id JOIN projects p ON p.id = c.project_id
        WHERE p.org_id = $1 AND r.files IS NOT NULL`, [org]);
      return s;
    },
    // Runs of live calculations whose files are past their time (as of `at`): their records stop naming files, and
    // the locations come back for the caller to delete. Deleted calculations keep their files for restoration.
    expireFiles: async (at = now()) => {
      const live = `SELECT c.id FROM calculations c JOIN projects p ON p.id = c.project_id
        WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL`;
      const rows = await db.query(`SELECT id, files FROM runs WHERE files IS NOT NULL AND expires_at <= $1
        AND calculation_id IN (${live})`, [at]);
      const files = [];
      for (const r of rows) {
        if (await db.run(`UPDATE runs SET files = NULL, bytes = 0 WHERE id = $1 AND files = $2
          AND expires_at <= $3 AND calculation_id IN (${live})`, [r.id, r.files, at])) files.push(r.files);
      }
      return files;
    },
    // files deleted elsewhere (this machine keeps only its last few CFD cases): the runs that named them stop
    dropFiles: async (locations) => { for (const f of locations) await db.run('UPDATE runs SET files = NULL, bytes = 0 WHERE files = $1', [f]); },
    close: () => db.close(),
  };
}
