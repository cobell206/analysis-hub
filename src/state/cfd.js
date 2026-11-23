// The page's CFD check (server/cfd/jobs.js): the job it started, polled until it ends, or the newest the server kept
// for the design on screen (looked up whenever the design changes), and the design it was for.
import { create } from 'zustand';
import { useThermal } from './thermal.js';
import { useProjects } from './projects.js';
import { api } from '../lib/api.js';
import { useAuth } from './auth.js';

export const useCfd = create(() => ({ job: null, error: null, forDesign: null }));
let timer = null;

async function poll(id) {
  try {
    const job = await (await api(`/api/cfd/jobs/${id}`)).json();
    useCfd.setState({ job });
    if (job.status === 'queued' || job.status === 'running') timer = setTimeout(() => poll(id), 1500);
  } catch { timer = setTimeout(() => poll(id), 3000); }
}

// The newest check the server kept for this design (or, an open sink's, for its flow), while no check is running
let asked = 0, findTimer = null;
async function find(design) {
  const me = ++asked, st = useCfd.getState();
  if (st.job && (st.job.status === 'queued' || st.job.status === 'running')) return;
  try {
    const res = await api('/api/cfd/find', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design }) });
    const hit = res.ok ? await res.json() : null, now = useCfd.getState();
    if (me !== asked || (now.job && (now.job.status === 'queued' || now.job.status === 'running'))) return;
    if (hit?.job) useCfd.setState({ job: hit.job, forDesign: JSON.stringify(hit.forDesign), error: null });
  } catch { /* no server: a static build */ }
}

// When the page opens, and after every change of design (a burst of edits once, as it settles). The hosted server
// has no CFD yet (server/hosted.js), so there it is not asked.
export function restoreCfd() {
  if (useAuth.getState().mode === 'hosted') return;
  find(useThermal.getState().design);
  useThermal.subscribe((s, prev) => {
    if (s.design === prev.design) return;
    clearTimeout(findTimer);
    findTimer = setTimeout(() => find(useThermal.getState().design), 150);
  });
}

export async function startCfd(mesh = 'base') {
  clearTimeout(timer);
  const design = useThermal.getState().design;
  useCfd.setState({ job: { status: 'queued', progress: { stage: 'queued' } }, error: null, forDesign: JSON.stringify(design) });
  try {
    // (a run of the saved calculation on the page, if it is one: the server records it under it)
    const res = await api('/api/cfd/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design, mesh, calculation: useProjects.getState().open.heatsink?.id }) });
    const job = await res.json();
    if (!res.ok) { useCfd.setState({ job: null, error: job.error || 'The CFD check could not start.' }); return; }
    useCfd.setState({ job });
    poll(job.id);
  } catch { useCfd.setState({ job: null, error: 'The server is not reachable.' }); }
}
