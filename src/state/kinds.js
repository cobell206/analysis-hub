// The kinds of calculation a project holds (server/workspace.js KINDS), each with its page: where it is, the store
// its design is in, the design a new one starts from (blank, as text), the headline results kept with a save, and
// those results as a line of text.
import { useThermal } from './thermal.js';
import { useBeam } from './beam.js';
import { useJoint } from './joint.js';
import { DEFAULT_DESIGN as SINK } from '../lib/thermal/design.js';
import { DEFAULT_DESIGN as BEAM } from '../lib/beam/design.js';
import { DEFAULT_DESIGN as JOINT } from '../lib/joint/design.js';
import { verdict } from '../lib/beam/optimize.js';
import { solveJoint } from '../engine/joint/index.js';
import { fmt } from '../lib/format.js';

// (JSON has no infinity: an unloaded beam's factor is kept as nothing)
const finite = (v) => (Number.isFinite(v) ? v : null);

export const KINDS = {
  heatsink: {
    label: 'Heat sink', path: '/', store: useThermal, blank: JSON.stringify(SINK),
    results: () => { const { solve } = useThermal.getState(), r = solve.result, s = r?.summary; return s && solve.status === 'done' ? { Tpeak: s.Tpeak, Rth: s.Rth, dp: s.dp, mass: r.mass * 1000 } : null; },
    headline: (r) => `${fmt(r.Tpeak, 1)} °C · ${fmt(r.Rth, 3)} K/W`,
  },
  beam: {
    label: 'Beam', path: '/beam', store: useBeam, blank: JSON.stringify(BEAM),
    results: () => { try { const v = verdict(useBeam.getState().design); return { safety: finite(v.safety), ratio: finite(v.ratio), mass: v.mass, ok: !v.fails.length }; } catch { return null; } },
    headline: (r) => [r.safety != null && `Factor of safety ${fmt(r.safety, 2)}`, r.ratio != null && `L/${fmt(r.ratio, 0)}`].filter(Boolean).join(' · '),
  },
  joint: {
    label: 'Fasteners', path: '/joints', store: useJoint, blank: JSON.stringify(JOINT),
    results: () => { try { const r = solveJoint(useJoint.getState().design), g = r.governing; return g ? { ok: r.ok, governs: g.label, n: finite(g.n) } : null; } catch { return null; } },
    headline: (r) => (r.n != null ? `${r.governs} ${fmt(r.n, 2)}` : ''),
  },
};
