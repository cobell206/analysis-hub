// The signed-in user's account, for the profile page: their record (server/me.js: the name they give themselves) and
// the organizations they are in (server/projects.js), each with their role and its token balance; and deleting it.
// Read each time the page is shown; nothing is kept on this device. A failed read or save is said in the tile it
// belongs to.
import { create } from 'zustand';
import { apiJSON as call } from '../lib/api.js';
import { signOut } from '../lib/auth.js';
import { useProjects } from './projects.js';

export const useProfile = create(() => ({
  // { id, name, created }; [{ id, name, role, tokens (null: not read) }]; the last error of each
  me: null, orgs: null, loading: false, accountError: null, orgsError: null,
  // the account's deletion: on its way; why it was refused
  deleting: false, deleteError: null,
}));
const set = useProfile.setState;
const said = (e) => (e.message === 'Failed to fetch' ? 'The server is not reachable.' : e.message);

// each organization's balance alone (entries=0: none of its ledger)
const readOrgs = async () => {
  const orgs = await call('/api/orgs');
  const balances = await Promise.all(orgs.map((o) => call(`/api/tokens?org=${encodeURIComponent(o.id)}&entries=0`).then((t) => t.tokens, () => null)));
  return orgs.map((o, i) => ({ ...o, tokens: balances[i] }));
};

// Both at once; the later of two reads that overlap is the one kept. A part a save changed while the read was out
// (saves counts them) keeps the save's answer: the read may have been answered before it.
let reads = 0;
const saves = { me: 0, orgs: 0 };
export async function loadProfile() {
  const read = ++reads, before = { ...saves };
  // (a refused deletion from an earlier visit is not said again)
  set({ loading: true, deleteError: null });
  const [me, orgs] = await Promise.allSettled([call('/api/me'), readOrgs()]);
  if (read !== reads) return;
  const fresh = (part) => saves[part] === before[part];
  set({
    loading: false,
    ...(!fresh('me') ? {} : me.status === 'fulfilled' ? { me: me.value, accountError: null } : { accountError: said(me.reason) }),
    ...(!fresh('orgs') ? {} : orgs.status === 'fulfilled' ? { orgs: orgs.value, orgsError: null } : { orgsError: said(orgs.reason) }),
  });
}

// The user's name, or null to clear it: → whether it was saved.
export async function rename(name) {
  try {
    const me = await call('/api/me', 'PATCH', { name });
    saves.me++;
    set({ me, accountError: null });
    return true;
  } catch (e) { set({ accountError: said(e) }); return false; }
}

// An organization's name (its owners and admins): → whether it was saved. The Projects page's organization picker
// takes the name too.
export async function renameOrg(id, name) {
  try {
    const o = await call(`/api/orgs/${encodeURIComponent(id)}`, 'PATCH', { name });
    saves.orgs++;
    const named = (list) => list && list.map((x) => (x.id === id ? { ...x, name: o.name } : x));
    set((s) => ({ orgs: named(s.orgs), orgsError: null }));
    useProjects.setState((s) => ({ orgs: named(s.orgs) }));
    return true;
  } catch (e) { set({ orgsError: said(e) }); return false; }
}

// What the tile says when the account is deleted but its sign-in is not: Delete account again finishes it.
export const SIGN_IN_KEPT = 'Sign-in not removed';

// Deletes the account (DELETE /api/me, confirmed), then signs out: the user forgotten on this device and the sign-in
// service's session ended, which lands on the home page. No revoke: the sign-in is gone with the account. A refusal
// (an organization that needs another owner first) is the server's message. Deleted, but with a step the server could
// not finish (its answer names it false: the sign-in), the user stays signed in here, so the same button can ask
// again. → whether it was all done.
export async function deleteAccount() {
  set({ deleting: true, deleteError: null });
  let answer;
  try {
    answer = await call('/api/me', 'DELETE', { confirm: 'delete' });
  } catch (e) { set({ deleting: false, deleteError: said(e) }); return false; }
  if (Object.values(answer).includes(false)) {
    set({ deleting: false, deleteError: answer.signIn === false ? SIGN_IN_KEPT : 'Deletion not finished' });
    return false;
  }
  await signOut({ revoke: false });
  // (in case the page stays: a sign-in service the page was never told of has no session to end)
  set({ deleting: false });
  return true;
}

// The deletion put aside: its refusal is no longer shown.
export const keepAccount = () => set({ deleteError: null });
