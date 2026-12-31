// The kinds of calculation a project holds (server/workspace.js KINDS), each with its page: where it is, the store
// its design is in, the design a new one starts from (blank, as text), the headline results kept with a save, and
// those results as a line of text. remote: opening one fetches its part and runs from the server. local: only the
// server on this machine has the page (lib/route.js).
import { useThermal } from './thermal.js';
import { useBeam } from './beam.js';
import { useJoint } from './joint.js';
import { attachRun, DEFAULT_SETUP, loadSetup, openRun, resetSetup, sameSetup, usePart } from './part.js';
import { attachRun as attachStudy, DEFAULT_SETUP as STUDY, loadSetup as loadStudy, resetSetup as resetStudy, resultOf, useFea } from './fea.js';
import { DEFAULT_DESIGN as SINK } from '../lib/thermal/design.js';
import { DEFAULT_DESIGN as BEAM } from '../lib/beam/design.js';
import { DEFAULT_DESIGN as JOINT } from '../lib/joint/design.js';
import { verdict } from '../lib/beam/optimize.js';
import { solveJoint } from '../engine/joint/index.js';
import { fmt } from '../lib/format.js';
import { factorText } from '../features/fea/format.js';
import { cdText, numberText, resultRun } from '../features/cfd/result/format.js';

// (JSON has no infinity: an unloaded beam's factor is kept as nothing)
const finite = (v) => (Number.isFinite(v) ? v : null);

export const KINDS = {
  heatsink: {
    label: 'Heat sink', path: '/', store: useThermal, blank: JSON.stringify(SINK),
    design: (s) => s.design,
    load: (inputs) => useThermal.getState().load(inputs),
    reset: () => useThermal.getState().reset(),
    results: () => { const { solve } = useThermal.getState(), r = solve.result, s = r?.summary; return s && solve.status === 'done' ? { Tpeak: s.Tpeak, Rth: s.Rth, dp: s.dp, mass: r.mass * 1000 } : null; },
    headline: (r) => `${fmt(r.Tpeak, 1)} °C · ${fmt(r.Rth, 3)} K/W`,
  },
  beam: {
    label: 'Beam', path: '/beam', store: useBeam, blank: JSON.stringify(BEAM),
    design: (s) => s.design,
    load: (inputs) => useBeam.getState().load(inputs),
    reset: () => useBeam.getState().reset(),
    results: () => { try { const v = verdict(useBeam.getState().design); return { safety: finite(v.safety), ratio: finite(v.ratio), mass: v.mass, ok: !v.fails.length }; } catch { return null; } },
    headline: (r) => [r.safety != null && `Factor of safety ${fmt(r.safety, 2)}`, r.ratio != null && `L/${fmt(r.ratio, 0)}`].filter(Boolean).join(' · '),
  },
  joint: {
    label: 'Fasteners', path: '/joints', store: useJoint, blank: JSON.stringify(JOINT),
    design: (s) => s.design,
    load: (inputs) => useJoint.getState().load(inputs),
    reset: () => useJoint.getState().reset(),
    results: () => { try { const r = solveJoint(useJoint.getState().design), g = r.governing; return g ? { ok: r.ok, governs: g.label, n: finite(g.n) } : null; } catch { return null; } },
    headline: (r) => (r.n != null ? `${r.governs} ${fmt(r.n, 2)}` : ''),
  },
  cfd: {
    label: 'CFD', path: '/cfd', remote: true,
    // The part store also reads the open calculation when starting a run.
    get store() { return usePart; },
    get blank() { return JSON.stringify(DEFAULT_SETUP); },
    design: (s) => s.setup,
    async load(inputs, calculation) {
      const loaded = await loadSetup(inputs);
      const newest = calculation?.runs?.[0];
      if (loaded && newest) await openRun(newest.id, calculation.id);
    },
    reset: resetSetup,
    saved: (calculation) => attachRun(calculation.id),
    results() {
      const { job, setup } = usePart.getState();
      const numbers = resultRun(job)?.numbers;
      if (!numbers || !sameSetup(job.setup, setup)) return null;
      const { physics } = setup, { cd, drag, R, Tmax } = numbers;
      return physics === 'drag' ? { physics, cd, drag } : { physics, R, Tmax };
    },
    headline: (r) => r.physics === 'drag' ? `Cd ${cdText(r.cd)} · ${numberText(r.drag, 1)} N`
      : `${numberText(r.R, 2)} K/W · ${numberText(r.Tmax, 1)} K`,
  },
  fea: {
    label: 'Stress', path: '/fea', remote: true, local: true,
    // (the store reads the open calculation when it starts a run)
    get store() { return useFea; },
    get blank() { return JSON.stringify(STUDY); },
    design: (s) => s.setup,
    load: loadStudy,
    reset: resetStudy,
    saved: (calculation) => attachStudy(calculation.id),
    // the highest stress and movement of any load case, and the lowest factor when every case has one
    results() {
      const { result, same } = resultOf(useFea.getState());
      if (!result || !same) return null;
      // (a case with no factor leaves the headline without one: it is not to read as the part's)
      const least = (values) => (values.every(Number.isFinite) ? Math.min(...values) : null);
      return { stress: Math.max(...result.cases.map((c) => c.peak.stress)),
        factor: least(result.cases.map((c) => c.factor)), movement: Math.max(...result.cases.map((c) => c.movement)) };
    },
    headline: (r) => [`Peak ${numberText(r.stress, 1)} MPa`, r.factor != null && `Factor of safety ${factorText(r.factor)}`].filter(Boolean).join(' · '),
  },
};
