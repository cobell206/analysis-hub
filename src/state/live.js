// The page's link to the server (server/screen.js): it sends the design whenever it changes, so an agent's
// current_design reads what the user sees, and it hears an agent's proposals (propose_design), which the user loads
// or dismisses in ProposalBanner, and pointers (show_user), which the user follows or dismisses in PointerCard.
// Without a server (a static build) both quietly do nothing. The hosted server keeps each user's design but has no
// event stream yet (server/hosted.js), so there the page sends and does not listen.
import { create } from 'zustand';
import { api } from '../lib/api.js';
import { useAuth } from './auth.js';
import { useThermal } from './thermal.js';

export const useLive = create(() => ({ proposal: null, pointer: null }));

export function startLive() {
  let timer = null;
  const send = () => api('/api/screen', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: useThermal.getState().design }) }).catch(() => {});
  send();
  useThermal.subscribe((s, prev) => { if (s.design !== prev.design) { clearTimeout(timer); timer = setTimeout(send, 300); } });
  if (typeof EventSource === 'undefined' || useAuth.getState().mode === 'hosted') return;
  const es = new EventSource('/api/events');
  es.addEventListener('proposal', (e) => { try { useLive.setState({ proposal: JSON.parse(e.data) }); } catch { /* not ours */ } });
  es.addEventListener('focus', (e) => { try { useLive.setState({ pointer: JSON.parse(e.data) }); } catch { /* not ours */ } });
}

// A calculator page's half of the link: its design (the Beam page's beam, the Fasteners page's joint), whenever it
// changes, so an agent's evaluate_beam or evaluate_joint reads what the user sees. page: 'beam' | 'joint'. (store: the
// page's own, passed in so this file doesn't load it for the heat sink page.)
export function startPageLive(store, page) {
  let timer = null;
  const send = () => api(`/api/screen/${page}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: store.getState().design }) }).catch(() => {});
  send();
  store.subscribe((s, prev) => { if (s.design !== prev.design) { clearTimeout(timer); timer = setTimeout(send, 300); } });
}

// The user's answer to a proposal: load it (their design becomes it) or dismiss it.
export function answerProposal(status) {
  const p = useLive.getState().proposal;
  if (!p) return;
  api(`/api/proposals/${p.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) }).catch(() => {});
  if (status === 'loaded') useThermal.getState().load(p.design);
  useLive.setState({ proposal: null });
}
