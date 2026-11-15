// Which small change helps most: each setting a designer tunes moved a step either way (10% of its value by default),
// the rest held, and both sides solved; and one setting over a wider range (rangePlan), to see where its gains fade.
// The page (workers/thermal.js) and the MCP tools (server/study.js) share the plans and how they are read; each
// solves the moved designs its own way and hands back their numbers.
import { FLUIDS, designErrors, isPin } from './design.js';
import { LIMITS, NUMBERS, SOURCE_NUMBERS, applyChanges } from './settings.js';

export const STEP = 0.1;

const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const bad = (message) => Object.assign(new Error(message), { expose: true });
const SOURCE = /^sources\.(\d+)\.(P|x|y|l|w)$/;
const FLOW_PATHS = ['coolant.U', 'coolant.Q', 'coolant.fan.Q', 'coolant.fan.dp', 'coolant.pump.Q', 'coolant.pump.dp'];
// why a moved design can't be solved, in a few words to go in a sentence: its first error up to its colon or full
// stop ("the fins touch", "Chip hangs off the base": a source keeps its name as written)
const reason = (errors) => errors[0].split(/[:.]/)[0].replace(/^(The|A|An|No) /, (w) => w.toLowerCase());

// The settings a designer tunes for this design, as the page labels them: [path, label, unit]. The conditions (power,
// inlet temperature, the limit) and the load aren't tweaks; a fin type's own sizes, the flow's own spec and an open
// duct's clearances are.
export function tweakable(d) {
  const pin = isPin(d.fin.type), liquid = FLUIDS[d.coolant.fluid].liquid, c = d.coolant;
  const flow = {
    velocity: [['coolant.U', 'Approach velocity', 'm/s']],
    flow: [['coolant.Q', 'Volume flow', liquid ? 'L/min' : 'CFM']],
    fan: [['coolant.fan.Q', 'Fan free delivery', 'CFM'], ['coolant.fan.dp', 'Fan shut-off pressure', 'Pa']],
    pump: [['coolant.pump.Q', 'Pump free delivery', 'L/min'], ['coolant.pump.dp', 'Pump shut-off pressure', 'kPa']],
  }[c.spec] || [];
  return [
    ['fin.H', pin ? 'Pin height' : 'Fin height', 'mm'],
    ...(pin
      ? [['fin.D', 'Pin diameter', 'mm'], ['fin.nx', 'Pin rows, along the flow', ''], ['fin.ny', 'Pins per row', '']]
      : [['fin.N', 'Number of fins', ''], ['fin.t', 'Fin thickness', 'mm'], ...(d.fin.type === 'strip' ? [['fin.Ls', 'Strip length', 'mm']] : [])]),
    ['base.t', 'Base thickness', 'mm'],
    ['base.L', 'Base length, along the flow', 'mm'],
    ['base.W', 'Base width, across the flow', 'mm'],
    ['tim', 'Interface resistance', 'K·cm²/W'],
    ...flow,
    ...(!liquid && c.duct === 'open' ? [['coolant.tip', 'Clearance over the fins', 'mm'], ['coolant.side', 'Clearance each side', 'mm']] : []),
  ];
}

// A path an agent names: its label, unit and limits, or why it can't be moved here.
function setting(d, path) {
  const own = tweakable(d).find((t) => t[0] === path);
  const src = SOURCE.exec(path);
  if (src) {
    const s = d.sources[+src[1]], n = SOURCE_NUMBERS.find((x) => x[0] === src[2]);
    if (!s) throw bad(`No source ${src[1]}; there are ${d.sources.length}.`);
    return { label: `${s.name}: ${n[1].toLowerCase()}`, unit: n[2], min: n[3], max: n[4], int: false };
  }
  const n = NUMBERS.find((x) => x[0] === path);
  if (!n) throw bad(`${path} isn't a number setting (describe_model lists them; a choice such as fin.type is compare_fin_types' or sweep_setting's).`);
  if (typeof get(d, path) !== 'number') throw bad(`${path} doesn't apply to this design (${d.fin.type} fins).`);
  const c = d.coolant, open = !FLUIDS[c.fluid].liquid && c.duct === 'open';
  if (!own && FLOW_PATHS.includes(path)) throw bad(`${path} doesn't change this design: its flow is set by ${c.spec} (coolant.spec).`);
  if (!open && (path === 'coolant.tip' || path === 'coolant.side')) throw bad(`${path} only matters to an open duct (air, coolant.duct "open").`);
  return { label: own?.[1] ?? n[1], unit: own?.[2] ?? n[2], ...LIMITS[path] };
}

// The plan: for each setting, its value and the two moved designs (or why a side can't be: a limit, or a design that
// can't be solved). A step is a fraction of the value (whole-number settings at least 1; a setting at zero moves a
// tenth of the step's share of its range); a side past a limit stops at it.
export function tweakPlan(d, { step = STEP, paths } = {}) {
  const list = paths ? [...new Set(paths)].map((p) => { const s = setting(d, p); return [p, s.label, s.unit, s]; }) : tweakable(d).map((t) => [...t, LIMITS[t[0]]]);
  return list.map(([path, label, unit, lim]) => {
    const v = get(d, path);
    const h = lim.int ? Math.max(1, Math.round(step * Math.abs(v))) : v !== 0 ? step * Math.abs(v) : (step / 10) * (lim.max - lim.min);
    const sides = [-1, 1].map((dir) => {
      const x = +Math.min(lim.max, Math.max(lim.min, v + dir * h)).toPrecision(6);
      if (x === v) return { dir, why: `at its ${dir < 0 ? 'lowest' : 'highest'}` };
      const moved = applyChanges(d, [{ path, value: x }]), e = designErrors(moved);
      return e.length ? { dir, value: x, why: reason(e) } : { dir, value: x, design: moved };
    });
    return { path, label, unit, value: v, sides };
  });
}

// One setting from half to double its value (a setting at zero: over the first tenth of its range), within its
// limits: about 16 values evenly spaced with its own among them (a whole-number setting in whole steps). Each point
// is { value, design } or { value, why } as a plan's side; the design's own value is { value, design: d, own: true }.
export const RANGE = [0.5, 2];
export function rangePlan(d, path, { points = 16 } = {}) {
  const s = setting(d, path), v = get(d, path);
  let lo = v > 0 ? v * RANGE[0] : s.min, hi = v > 0 ? v * RANGE[1] : s.min + (s.max - s.min) / 10;
  // whole steps for a whole number; at zero a round one (1, 2 or 5 times a power of ten), as there's no value to scale
  const raw = (hi - lo) / (points - 1), p10 = 10 ** Math.floor(Math.log10(raw));
  const step = s.int ? Math.max(1, Math.round(raw)) : v > 0 ? raw : p10 * ([1, 2, 5].find((m) => m * p10 >= raw) ?? 10);
  lo = Math.max(s.min, s.int ? Math.ceil(lo) : lo); hi = Math.min(s.max, s.int ? Math.floor(hi) : hi);
  const values = [];
  for (let k = Math.ceil((lo - v) / step - 1e-9); v + k * step <= hi + 1e-9 * step; k++) values.push(k === 0 ? v : +(v + k * step).toPrecision(6));
  // a limit between two steps is a point of its own
  if (values[0] - lo > step / 3) values.unshift(lo);
  if (hi - values[values.length - 1] > step / 3) values.push(hi);
  return {
    path, label: s.label, unit: s.unit, value: v,
    points: values.map((x) => {
      if (x === v) return { value: x, design: d, own: true };
      const moved = applyChanges(d, [{ path, value: x }]), e = designErrors(moved);
      return e.length ? { value: x, why: reason(e) } : { value: x, design: moved };
    }),
  };
}

// The plan read, once each side has q ({ quantity: value }, from its solve) and the design's own values are at:
// each side's change in every quantity, the slope per unit of the setting (across both sides, or the one there is),
// and the better side for key (sense 1: lower is better, -1: higher) with its gain (> 0 helps). Rows in order of gain.
// verdict: 'better' (a side helps), 'best' (both sides solved and neither helps) or 'blocked' (no side that helps
// could be solved).
export function readTweaks(plan, at, key = 'Tpeak', sense = 1) {
  const names = Object.keys(at), tiny = 1e-4 * (Math.abs(at[key]) || 1);
  const rows = plan.map((r) => {
    const sides = r.sides.map((s) => (s.q
      ? { dir: s.dir, value: s.value, delta: Object.fromEntries(names.map((k) => [k, s.q[k] - at[k]])), ...(s.note ? { note: s.note } : {}) }
      : { dir: s.dir, ...(s.value !== undefined ? { value: s.value } : {}), why: s.why }));
    const [lo, hi] = sides;
    const slope = (k) => (lo.delta && hi.delta ? (hi.delta[k] - lo.delta[k]) / (hi.value - lo.value)
      : lo.delta ? lo.delta[k] / (lo.value - r.value) : hi.delta ? hi.delta[k] / (hi.value - r.value) : null);
    const solved = sides.filter((s) => s.delta), best = solved.reduce((a, s) => (!a || -sense * s.delta[key] > -sense * a.delta[key] ? s : a), null);
    const gain = best ? -sense * best.delta[key] : null, helps = gain > tiny;
    return {
      path: r.path, label: r.label, unit: r.unit, value: r.value, sides,
      perUnit: Object.fromEntries(names.map((k) => [k, slope(k)])),
      verdict: helps ? 'better' : solved.length === 2 ? 'best' : 'blocked', better: helps ? best.dir : 0, gain,
    };
  });
  return rows.sort((a, b) => (b.gain ?? -Infinity) - (a.gain ?? -Infinity));
}
