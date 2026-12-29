// The Heat sink page's optimization run (features/thermal/ThermalOptimize): one at a time, on the server's optimizer
// (/api/optimize, the same queue as an agent's optimize_design). job is the server's view of it ({ id, status
// ('queued' | 'running' | 'done' | 'cancelled' | 'failed'), progress while it runs, and once it ends the result:
// best, start, limits, improvement, ties, notes, …}); ran is the problem it was asked (its design among it).
import { create } from 'zustand';
import { api } from '../lib/api.js';

async function call(url, init) {
  const res = await api(url, init), body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `The server answered ${res.status}.`);
  return body;
}
const live = (j) => j && ['starting', 'queued', 'running'].includes(j.status);

export const useThermalOptimize = /* @__PURE__ */ create((set, get) => ({
  job: null, ran: null, error: null,
  // starts a run, then waits on it five seconds at a time until it ends; a newer run stops the waiting
  run: async (request) => {
    set({ job: { status: 'starting' }, ran: request, error: null });
    try {
      let j = await call('/api/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      if (get().ran !== request) return;
      set({ job: j });
      while (live(j)) {
        j = await call(`/api/optimize/${j.id}?wait=5`);
        if (get().ran !== request) return;
        set({ job: j });
      }
    } catch (e) {
      if (get().ran === request) set({ job: null, error: e.message });
    }
  },
  // stops it, keeping the best so far (the waiting picks up the end)
  cancel: async () => {
    const id = get().job?.id;
    if (id) await call(`/api/optimize/${id}/cancel`, { method: 'POST' }).catch((e) => set({ error: e.message }));
  },
}));

export const isRunning = live;
