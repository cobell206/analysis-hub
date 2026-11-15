// The saved designs (server/designs.js): the library the page lists in Settings, Designs, and agents read as
// "saved:<name>". Saved on the server, not this device, so they outlive a cleared browser and reach the agents.
import { create } from 'zustand';
import { useThermal } from './thermal.js';

export const useDesigns = create(() => ({ list: null, error: null }));

const call = async (url, init) => {
  const res = await fetch(url, init), body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'The server could not do that.');
  return body;
};
const guard = async (fn) => {
  try { await fn(); useDesigns.setState({ error: null }); return true; } catch (e) { useDesigns.setState({ error: e.message === 'Failed to fetch' ? 'The server is not reachable.' : e.message }); return false; }
};

export const loadDesigns = () => guard(async () => useDesigns.setState({ list: await call('/api/designs') }));

// Saves the design on screen under name, with its headline numbers as solved now (a name already there is replaced)
export const saveDesign = (name) => guard(async () => {
  const { design, solve } = useThermal.getState(), r = solve.result, s = r?.summary;
  const metrics = s && solve.status === 'done' ? { Tpeak: s.Tpeak, Rth: s.Rth, dp: s.dp, mass: r.mass * 1000 } : null;
  await call('/api/designs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, design, metrics }) });
  useDesigns.setState({ list: await call('/api/designs') });
});

export const removeDesign = (id) => guard(async () => {
  await call(`/api/designs/${id}`, { method: 'DELETE' });
  useDesigns.setState((st) => ({ list: st.list.filter((d) => d.id !== id) }));
});
