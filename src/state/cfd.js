// The page's CFD check (server/cfd/jobs.js): the job it started (or, on opening, the last one the server kept), polled
// until it ends, and the design it was for (a result for another design is shown as such).
import { create } from 'zustand';
import { useThermal } from './thermal.js';

export const useCfd = create(() => ({ job: null, error: null, forDesign: null }));
let timer = null;

async function poll(id) {
  try {
    const job = await (await fetch(`/api/cfd/jobs/${id}`)).json();
    useCfd.setState({ job });
    if (job.status === 'queued' || job.status === 'running') timer = setTimeout(() => poll(id), 1500);
  } catch { timer = setTimeout(() => poll(id), 3000); }
}

// The last check that finished (kept on the server), when the page opens: shown as for an earlier design unless it
// was run on this one.
export async function restoreCfd() {
  try {
    const last = await (await fetch('/api/cfd/latest')).json();
    if (last?.job && !useCfd.getState().job) useCfd.setState({ job: last.job, forDesign: JSON.stringify(last.forDesign) });
  } catch { /* no server: a static build */ }
}

export async function startCfd(mesh = 'base') {
  clearTimeout(timer);
  const design = useThermal.getState().design;
  useCfd.setState({ job: { status: 'queued', progress: { stage: 'queued' } }, error: null, forDesign: JSON.stringify(design) });
  try {
    const res = await fetch('/api/cfd/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design, mesh }) });
    const job = await res.json();
    if (!res.ok) { useCfd.setState({ job: null, error: job.error || 'The CFD check could not start.' }); return; }
    useCfd.setState({ job });
    poll(job.id);
  } catch { useCfd.setState({ job: null, error: 'The server is not reachable.' }); }
}
