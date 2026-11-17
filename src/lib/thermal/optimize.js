// The Heat sink page's optimization, posed as optimize_design's problem: the same optimizer runs it (server/optimize.js,
// a search over the solver on the coarse grid, the winner confirmed on the normal grid; no CFD), reached over HTTP
// (server/study.js optimizeRouter). The page offers three goals, the settings the sensitivity moves, and limits on
// the other two quantities; this turns those into the optimizer's variables, objective and constraints.
//   goals    Tpeak (the coolest), mass (the lightest), dp (the least pressure drop)
//   ranges   each setting from half to double its value, within its limits: the range the sensitivity's curves
//            cover, so a result stays near a design that can be built from this one
//   limits   by default the source under its temperature limit, and no more pressure drop or mass than now: the
//            best design that costs nothing the current one doesn't. The pressure drop's has 2 % to spare: the
//            search's grid reads the current design that much apart from the page's, and the design must meet it
//   robust   each limit held at the bad end of the solver's expected error, not at its own value
import { LIMITS } from './settings.js';
import { RANGE, tweakable } from './sensitivity.js';

const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const bad = (message) => Object.assign(new Error(message), { expose: true });

export const GOALS = {
  Tpeak: { label: 'Coolest', title: 'Coolest design', what: 'peak source temperature' },
  mass: { label: 'Lightest', title: 'Lightest design', what: 'mass' },
  dp: { label: 'Least pressure drop', title: 'Least pressure drop', what: 'pressure drop' },
};
// the quantities a limit can be on (the goal's own is not one): [id, label, unit]
export const LIMITED = [['Tpeak', 'Peak source', '°C'], ['dp', 'Pressure drop', 'Pa'], ['mass', 'Mass', 'g']];
// the settings ticked to start with: the fins' and the base's thickness (the base's footprint, the flow and the
// interface are usually given)
const SIZES = ['fin.H', 'fin.N', 'fin.t', 'fin.Ls', 'fin.D', 'fin.nx', 'fin.ny', 'base.t'];

// The settings the optimization may change on this design: { path, label, unit, sized (ticked to start with) }.
// The interface resistance is left out: lower is always better, so the search would only take it to zero.
export function candidates(d) {
  return tweakable(d).filter(([path]) => path !== 'tim' && typeof get(d, path) === 'number' && LIMITS[path])
    .map(([path, label, unit]) => ({ path, label, unit, sized: SIZES.includes(path) }));
}

// A setting's range: half to double its value (a setting at zero, the first tenth of its range), within its limits
// and in whole numbers for a count.
export function rangeOf(d, path) {
  const v = get(d, path), lim = LIMITS[path];
  let min = v > 0 ? v * RANGE[0] : lim.min, max = v > 0 ? v * RANGE[1] : lim.min + (lim.max - lim.min) / 10;
  min = Math.max(lim.min, lim.int ? Math.ceil(min) : min); max = Math.min(lim.max, lim.int ? Math.floor(max) : max);
  return { min: +min.toPrecision(6), max: +max.toPrecision(6) };
}

// The limits a goal starts with, from the design and its solved numbers (now: { Tpeak, dp (Pa), mass (g) }): the
// source's limit, and the pressure drop (2 % more) and mass it has now, rounded up to 3 significant figures. null:
// none. (The mass is the geometry's, the same on every grid.)
export const DP_SPARE = 1.02;
export function defaultLimits(goal, d, now) {
  const up = (v) => (Number.isFinite(v) && v > 0 ? +(Math.ceil(v / 10 ** (Math.floor(Math.log10(v)) - 2)) * 10 ** (Math.floor(Math.log10(v)) - 2)).toPrecision(3) : null);
  return { Tpeak: goal === 'Tpeak' ? null : d.limit, dp: goal === 'dp' ? null : up(now.dp * DP_SPARE), mass: goal === 'mass' ? null : up(now.mass) };
}

// optimize_design's arguments: paths (the settings to change), limits ({ Tpeak, dp, mass }: a most, or null), robust
export function problem(d, { goal, paths, limits, robust = false }) {
  if (!GOALS[goal]) throw bad(`goal: one of ${Object.keys(GOALS).join(', ')}.`);
  if (!paths.length) throw bad('Pick at least one setting to change.');
  return {
    design: d,
    objective: { minimize: goal },
    variables: paths.map((path) => ({ path, ...rangeOf(d, path) })),
    constraints: LIMITED.filter(([q]) => q !== goal && Number.isFinite(limits[q])).map(([quantity]) => ({ quantity, max: limits[quantity] })),
    ...(robust ? { robust: true } : {}),
  };
}
