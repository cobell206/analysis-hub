// Optimization for the MCP tools (docs/optimization.md): an agent states the variables (setting paths with bounds), a
// cost (a metric, an expression, or a weighted sum) and limits on metrics or settings; this turns that into a search
// (server/optimizer.js) over the page's own solver and reports the best design with how far to believe it.
//   - Runs are jobs, one at a time, each with at most 2 solves in flight (4 at the most) through its own lane of the
//     pool: a search is hundreds of solves, and it shouldn't warm the laptop. Nothing here is urgent.
//   - The search runs on the coarse grid; the winner (and the start, for a like-for-like gain) is solved again on the
//     normal grid, and if a limit breaks there the search carries on from it on that grid.
//   - The solver is ±5–25% against an experiment (each result's trust block), so the report says which limits hold
//     only at the solver's own value, calls a gain inside the expected error a tie, and lists the designs the search
//     saw that tie with the winner.
//   - A cost or a limit may read the transient run (run.peak, …); every solve of that problem then runs it too, at
//     2–10× the time. No other problem does.
//   - A trade-off between two quantities, or three, is the same search run under a sweep of limits on the others
//     (the ε-constraint method), its problems sharing their solves.
import { randomUUID } from 'node:crypto';
import { FIN_DEFAULTS } from '../src/lib/thermal/design.js';
import { CHOICES, LIMITS, SOURCE_NUMBERS, applyChanges, checkDesign } from '../src/lib/thermal/settings.js';
import { METRICS, RUN_METRICS } from './report.js';
import { lane } from './pool.js';
import { compile } from './expr.js';
import { search } from './optimizer.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const r5 = (v) => (Number.isFinite(v) ? +v.toPrecision(5) : v);
const pct = (v) => +(100 * v).toFixed(1);
const METRIC_IDS = new Set(METRICS.map((m) => m[0])), RUN_IDS = new Set(RUN_METRICS.map((m) => m[0]));
// own keys only: a path is an agent's text, and "constructor" is not a setting
const choice = (path) => (Object.hasOwn(CHOICES, path) ? CHOICES[path] : null), limit = (path) => (Object.hasOwn(LIMITS, path) ? LIMITS[path] : null);
const SOURCE = /^sources\.(\d+)\.(P|x|y|l|w)$/;
// seconds: a run's time limit; with a transient in every solve (2–10× a steady one) it is longer
export const OPTIMIZE = { variables: 8, budget: 2000, concurrency: 2, maxConcurrency: 4, wait: 20, maxWait: 50, seconds: 300, secondsTransient: 600, maxSeconds: 900, kept: 20 };
const defaultBudget = (n) => 150 * n;

// 1, 2 or 5 × 10^k at or under x: a continuous setting's resolution, as a round number
const roundStep = (x) => { const p = 10 ** Math.floor(Math.log10(x)), m = x / p; return +((m >= 5 ? 5 : m >= 2 ? 2 : 1) * p).toPrecision(1); };

// A variable as the search takes it: a number on its lattice (min, max, step), a list of allowed numbers, or a choice.
function poseVariable(v, base, transient) {
  const { path } = v;
  if (path === 'solver.res') throw bad('solver.res isn\'t a design variable: the search runs on its own grid.');
  if (path?.startsWith('load.') && !transient) throw bad(`${path} only matters to the transient run: name a run.* quantity (run.peak, …) in the objective or a constraint, or leave it out.`);
  if (choice(path)) {
    const values = v.values ?? choice(path);
    for (const x of values) if (!choice(path).includes(x)) throw bad(`${path} must be one of ${choice(path).join(', ')}.`);
    if (!values.length) throw bad(`${path}: give at least one value.`);
    const now = get(base, path);
    return { path, kind: 'choice', values: [...new Set(values)], start: values.includes(now) ? now : values[0] };
  }
  const src = SOURCE.exec(path), sn = src && SOURCE_NUMBERS.find((n) => n[0] === src[2]);
  const lim = sn ? { min: sn[3], max: sn[4], int: false } : limit(path);
  if (!lim) throw bad(`No setting ${path}. describe_model lists them.`);
  if (src && !base.sources[+src[1]]) throw bad(`No source ${src[1]}; there are ${base.sources.length}.`);
  const inside = (x, what) => { if (typeof x !== 'number' || !Number.isFinite(x) || x < lim.min || x > lim.max) throw bad(`${path}: ${what} must be ${lim.min}–${lim.max}.`); if (lim.int && !Number.isInteger(x)) throw bad(`${path}: ${what} must be a whole number.`); return x; };
  const now = get(base, path);
  if (v.values) {
    const values = [...new Set(v.values.map((x) => inside(x, 'each value')))].sort((a, b) => a - b);
    if (!values.length) throw bad(`${path}: give at least one value.`);
    const start = typeof now === 'number' ? values.reduce((a, x) => (Math.abs(x - now) < Math.abs(a - now) ? x : a)) : values[Math.floor(values.length / 2)];
    return { path, kind: 'list', values, start };
  }
  const min = inside(v.min ?? lim.min, 'min'), max = inside(v.max ?? lim.max, 'max');
  if (min > max) throw bad(`${path}: min is above max.`);
  if (v.step !== undefined && (!(v.step > 0) || (lim.int && !Number.isInteger(v.step)))) throw bad(`${path}: step must be a positive ${lim.int ? 'whole ' : ''}number.`);
  const step = v.step ?? (lim.int ? 1 : max > min ? roundStep((max - min) / 200) : 1);
  const levels = Math.floor((max - min) / step + 1e-9), at = typeof now === 'number' ? now : (min + max) / 2;
  const start = +(min + Math.max(0, Math.min(levels, Math.round((at - min) / step))) * step).toPrecision(12);
  return { path, kind: lim.int ? 'integer' : v.step ? 'stepped' : 'continuous', min, max: +(min + levels * step).toPrecision(12), step, start };
}

// A quantity: a metric id, one of the transient run's numbers (run.peak, …), a number setting's path, or arithmetic
// on them (server/expr.js). solved: it needs a solve; transient: the solve needs its run.
export function quantity(text) {
  const q = compile(text);
  for (const n of q.names) if (!METRIC_IDS.has(n) && !RUN_IDS.has(n) && !limit(n) && !SOURCE.test(n)) throw bad(`"${q.text}": ${n} is neither a metric, a run.* quantity nor a number setting (describe_model lists them).`);
  const transient = q.names.some((n) => RUN_IDS.has(n));
  return { ...q, transient, solved: transient || q.names.some((n) => METRIC_IDS.has(n)) };
}

// The problem, checked: throws (expose) with what is wrong. base is the design every candidate is a change to.
// transient: solve the run even if this problem names none of its quantities (a trade-off's other problems do).
export function pose(base, { variables, objective, constraints = [], robust = false, transient: run = false }, changes = []) {
  if (!variables?.length) throw bad('variables: at least one, e.g. { path: "fin.N", min: 10, max: 40 }.');
  if (variables.length > OPTIMIZE.variables) throw bad(`At most ${OPTIMIZE.variables} variables.`);
  const goals = ['minimize', 'maximize'].filter((g) => objective?.[g] !== undefined);
  if (goals.length !== 1) throw bad('objective: { minimize: … } or { maximize: … }: a quantity, or a list of { quantity, weight } to sum.');
  const spec = objective[goals[0]], sum = Array.isArray(spec);
  if (sum && !spec.length) throw bad('objective: a weighted sum needs at least one term.');
  const terms = (sum ? spec : [{ quantity: spec, scale: 1 }]).map((t) => {
    if (t.scale !== undefined && !(Math.abs(t.scale) > 0)) throw bad('A term\'s scale must not be zero.');
    return { q: quantity(t.quantity), weight: t.weight ?? 1, scale: t.scale };
  });
  const limits = constraints.flatMap((c) => {
    const q = quantity(c.quantity);
    if (![c.min, c.max].some(Number.isFinite)) throw bad(`Constraint on ${q.text}: give max, min or both.`);
    return ['max', 'min'].filter((k) => Number.isFinite(c[k])).map((kind) => ({ q, kind, limit: c[kind], text: `${q.text} ${kind === 'max' ? '≤' : '≥'} ${c[kind]}` }));
  });
  const reads = [...terms, ...limits].map((x) => x.q), transient = run || reads.some((q) => q.transient);
  const vars = variables.map((v) => poseVariable(v, base, transient));
  if (new Set(vars.map((v) => v.path)).size < vars.length) throw bad('A variable is named twice.');
  if (transient) {
    // the run needs a load that runs, and the 63% time a step
    const kinds = vars.find((v) => v.path === 'load.kind')?.values ?? [base.load.kind];
    if (kinds.includes('steady')) throw bad('A run.* quantity needs a load that runs: set load.kind to step, pulse or cycle in changes (or make it a variable without "steady").');
    if (reads.some((q) => q.names.includes('run.tau63')) && kinds.some((k) => k !== 'step')) throw bad('run.tau63 is the time to 63% of a step\'s rise: it needs load.kind "step".');
  }

  // Choices go on first (a fin type brings its default sizes, a coolant its flow), then the numbers; a fin size its
  // fin type doesn't have, or a load setting its kind of load doesn't use, is left off, so those candidates are one
  // design and solved once.
  const order = (p) => (p === 'fin.type' ? 0 : p === 'coolant.fluid' ? 1 : choice(p) ? 2 : 3);
  const seq = vars.map((v, i) => i).sort((a, b) => order(vars[a].path) - order(vars[b].path));
  const now = (path, values) => { const i = vars.findIndex((v) => v.path === path); return i < 0 ? get(base, path) : values[i]; };
  const idle = (path, values) => {
    if (order(path) !== 3) return false;
    if (path.startsWith('fin.')) return !(path.slice(4) in FIN_DEFAULTS[now('fin.type', values)]);
    const kind = now('load.kind', values);
    return path === 'load.tOn' ? kind !== 'pulse' : path === 'load.period' || path === 'load.duty' ? kind !== 'cycle'
      : path === 'load.idle' ? kind !== 'pulse' && kind !== 'cycle' : path === 'load.tEnd' ? now('load.auto', values) !== false : false;
  };
  const changesOf = (values) => seq.filter((i) => !idle(vars[i].path, values) && !(order(vars[i].path) < 3 && get(base, vars[i].path) === values[i])).map((i) => ({ path: vars[i].path, value: values[i] }));
  const sign = goals[0] === 'minimize' ? 1 : -1;
  const p = {
    vars, limits, robust, sign, changes, changesOf, transient,
    // a candidate as { path: value }, without the settings it doesn't use
    named: (values) => Object.fromEntries(vars.flatMap((v, i) => (idle(v.path, values) ? [] : [[v.path, values[i]]]))),
    start: vars.map((v) => v.start),
    lattice: vars.map((v) => (v.values ? { values: v.values, ordered: v.kind === 'list' } : { min: v.min, max: v.max, step: v.step })),
    build: (values) => applyChanges(base, changesOf(values)),
    cost: (look) => terms.reduce((a, t) => a + (t.weight * t.q.value(look)) / t.scale, 0),
    // a weighted sum is in units of the start's own values, unless a term brings its scale
    scale(look) {
      for (const t of terms) {
        if (t.scale !== undefined) continue;
        const ref = Math.abs(t.q.value(look));
        if (!(ref > 0)) throw bad(`The weighted sum divides each term by its value at the starting design, and ${t.q.text} is ${Number.isFinite(ref) ? 0 : 'not solvable'} there: give that term a scale, or start from a design that solves.`);
        t.scale = r5(ref);
      }
    },
    get text() { return `${goals[0]} ${sum ? terms.map((t) => `${t.weight} × ${t.q.text} / ${t.scale ?? 'its start value'}`).join(' + ') : terms[0].q.text}`; },
  };
  return p;
}

// The solver's expected error as fractions, from the trust block's "±15–25%": the wide end.
const wide = (s) => Math.max(0, ...(String(s).match(/[\d.]+/g) || []).map(Number)) / 100;
// The metrics at the solver's own value, then at the four ends of its expected error: thermal resistance (and with it
// the rise of the hottest source over the inlet) and pressure drop (and pumping power) each low and high. The run's
// temperatures take the same band on their rise over the inlet and its 63% time that band plus 5% (TRANSIENT, below).
function ends(r) {
  const m = r.metrics, er = wide(r.trust.expected?.rth), ed = wide(r.trust.expected?.dp), Tin = r.design.coolant.Tin, t = r.run;
  return [[1, 1], [1 - er, 1 - ed], [1 - er, 1 + ed], [1 + er, 1 - ed], [1 + er, 1 + ed]].map(([a, b]) => {
    const rise = (T) => Tin + (T - Tin) * a, Tpeak = rise(m.Tpeak);
    const run = t && { ...t, peak: rise(t.peak), tau63: t.tau63 == null ? null : t.tau63 * (a + Math.sign(a - 1) * 0.05), end: { ...t.end, Tpeak: rise(t.end.Tpeak), baseMean: rise(t.end.baseMean), finTip: rise(t.end.finTip) } };
    return { ...m, Rth: m.Rth * a, Rsink: m.Rsink * a, Tpeak, margin: r.design.limit - Tpeak, dp: m.dp * b, pumping: m.pumping * b, run };
  });
}
// How far to believe a transient quantity: the solver's own statements (docs/thermal-solver.md §5.4, §10), no more.
const TRANSIENT = 'The run starts cold (everything at the coolant inlet temperature) under the design\'s load, with the flow and the heat transfer coefficients held at their steady values; run.peak is the highest the hottest source gets within that run (a cycle runs five time constants and three periods, so its last peaks are within about 1% of the settled ones). '
  + 'Error: the solver states its thermal masses to a few percent and its time constants to the steady thermal resistance\'s error plus about 5%. The ranges here put the whole steady band (trust.expected.rth) on each run temperature\'s rise over the inlet, which is the most it can be (a peak reached well inside the time constant is set by the thermal mass, nearer a few percent), and that band plus 5% on run.tau63. '
  + 'A response quicker than the base\'s own diffusion time (a fraction of a second) depends on the interface and the package more than on the sink.';
const excess = (l, v) => (l.kind === 'max' ? v - l.limit : l.limit - v) / (Math.abs(l.limit) || 1);

// A candidate's score from its design d and (when solved) report r: the cost, each limit's value with its range over
// the expected error, and each limit as the search wants it (≤ 0 when met; at the range's bad end when robust). A
// limit on a setting this design's fin type doesn't have (a fin count, on pins) doesn't apply to it, and counts as met.
function score(p, d, r) {
  const look = (m) => (name) => { const v = METRIC_IDS.has(name) ? m?.[name] : RUN_IDS.has(name) ? get(m, name) : get(d, name); return typeof v === 'number' ? v : NaN; };
  const all = r ? ends(r).map(look) : [look()], range = (fn) => { const vs = all.map(fn); return [Math.min(...vs), Math.max(...vs)]; };
  const limits = p.limits.map((l) => {
    if (!r && l.q.solved) return null;
    if (l.q.names.some((n) => !METRIC_IDS.has(n) && !RUN_IDS.has(n) && get(d, n) === undefined)) return { g: 0, na: true };
    const value = l.q.value(all[0]), [lo, hi] = range((g) => l.q.value(g));
    return { value, lo, hi, g: excess(l, p.robust ? (l.kind === 'max' ? hi : lo) : value) };
  });
  if (!r) return { limits };
  const value = p.cost(all[0]);
  return { f: p.sign * value, value, band: range(p.cost), c: limits.map((l) => l.g), limits };
}

// values → { d, r }, the candidate solved on a grid (once per design: a repeat is free), or { why } when it can't be.
// shared: { run, cache }, a job's lane of the pool and its solved designs; count tallies solves, repeats and refusals.
const counter = () => ({ solves: 0, repeats: 0, refused: 0 });
const solverFor = (p, grid, count, { run, cache }) => async (values) => {
  let d, pre;
  try { d = p.build(values); pre = score(p, d).limits.filter(Boolean); checkDesign(d); }
  catch (e) { if (!e.expose) throw e; count.refused++; return { why: e.message, free: true }; }
  if (pre.some((l) => !(l.g <= 0))) { count.refused++; return { why: 'outside a limit on the settings', free: true, h: pre.reduce((a, l) => a + Math.max(0, l.g) ** 2, 0) }; }
  const key = grid + (p.transient ? ' run ' : ' ') + JSON.stringify(d), free = cache.has(key);
  if (free) count.repeats++;
  else { count.solves++; cache.set(key, run({ design: { ...d, solver: { res: grid } }, transient: p.transient }).then((r) => ({ r }), (e) => ({ why: e.message }))); }
  return { d, free, ...(await cache.get(key)) };
};

// One problem, searched and confirmed. o: { grid, confirm, budget, starts, seed, concurrency }; live: { cancel,
// deadline, progress, stage } (the job's); shared as above (a trade-off's problems share it). Returns the pieces the
// report is made of.
async function solveProblem(p, o, live, shared) {
  const solver = (grid, count) => solverFor(p, grid, count, shared);
  const rate = (s) => (s.r ? { ...score(p, s.d, s.r), r: s.r, free: s.free } : { h: s.h ?? Infinity, why: s.why, free: s.free });
  const stopped = () => !!live.cancel || performance.now() > (live.deadline ?? Infinity);
  const view = (rec) => rec && ({ objective: r5(rec.value), feasible: rec.h === 0, values: p.named(rec.values) });

  const counts = counter(), solve = solver(o.grid, counts);
  const first = await solve(p.start);
  p.scale((name) => { const v = METRIC_IDS.has(name) ? first.r?.metrics[name] : RUN_IDS.has(name) ? get(first.r ?? {}, name) : get(first.d ?? {}, name); return typeof v === 'number' ? v : NaN; });
  const found = await search({
    vars: p.lattice, start: p.start, evaluate: async (values) => rate(await solve(values)),
    budget: o.budget - counts.solves, batch: o.concurrency, seed: o.seed, starts: o.starts, cancelled: stopped,
    onProgress: ({ phase, best }) => { live.progress = { phase: (live.stage ?? '') + phase, solves: counts.solves, budget: o.budget, best: view(best) }; },
  });
  counts[first.free ? 'refused' : 'repeats']--; // the search asking for the start again
  if (!found.best) throw bad(`No design in these bounds could be solved${found.start?.why ? ` (the start: ${found.start.why})` : ''}: narrow the bounds to sinks that can be built.`);

  // On the confirming grid: the winner and the start together (a cancelled run's too: two solves); if the winner
  // breaks a limit there that it met on the search grid, a short search on that grid from it.
  let best = found.best, start = found.start, confirm = null;
  if (o.confirm && o.confirm !== o.grid) {
    const c2 = counter(), again = solver(o.confirm, c2), at = async (values) => ({ values, ...rate(await again(values)) });
    live.progress = { ...live.progress, phase: `${live.stage ?? ''}confirming on ${o.confirm}` };
    const [b2, s2] = await Promise.all([at(found.best.values), found.start?.r ? at(found.start.values) : null]);
    for (const rec of [b2, s2]) if (rec && rec.h === undefined) rec.h = rec.c.reduce((a, g) => a + Math.max(0, g) ** 2, 0);
    // (a design the confirming grid can't solve keeps its search-grid answer, and the report says which grid it is)
    if (b2.r) {
      confirm = { grid: o.confirm, searched: r5(found.best.value), moved: false };
      best = b2; start = s2?.r ? s2 : null;
      if (found.best.h === 0 && b2.h > 0) {
        const near = await search({ vars: p.lattice, start: found.best.values, evaluate: async (values) => rate(await again(values)), budget: 8 + 6 * p.vars.length, batch: o.concurrency, seed: o.seed, starts: 1, sample: 0, delta: 0.01, cancelled: stopped });
        if (near.best?.h === 0) { best = near.best; confirm.moved = true; }
      }
      confirm.solves = c2.solves;
    }
  }
  return { found, best, start, confirm, counts, stop: found.stop === 'cancelled' && !live.cancel ? 'time' : found.stop };
}

const STOPS = {
  exhaustive: 'every point of the lattice was solved: the best on it, exactly',
  converged: 'converged: no adjoining lattice point is better, from every start',
  budget: 'the budget ran out before the search converged: the best found so far',
  time: 'the time limit ran out before the search converged: the best found so far',
  cancelled: 'cancelled: the best found so far',
};

// What an agent reads: the best design, what holds it, how the search went and how far to believe the gain.
function summarize(p, o, { found, best, start, confirm, counts, stop }, seconds) {
  const values = (rec) => p.named(rec.values);
  const f0 = found.best, feasible = best.h === 0, notes = [];
  // the objective's expected error at the winner; under 1% the grids themselves differ by as much
  const half = Math.abs(best.value) > 1e-12 ? Math.max(best.band[1] - best.value, best.value - best.band[0]) / Math.abs(best.value) : 0, tol = Math.max(half, 0.01);
  const within = half >= 0.01 ? `±${Math.round(100 * half)}%, the solver's expected error on the objective here` : '±1%, the grids\' own difference (the objective carries no stated solver error)';

  const limits = p.limits.map((l, j) => {
    const s = best.limits[j];
    if (s.na) return { limit: l.text, applies: false, met: true, active: false };
    const slack = l.kind === 'max' ? l.limit - s.value : s.value - l.limit, worst = l.kind === 'max' ? s.hi : s.lo;
    // active: at the limit, or an adjoining lattice point with a better cost was turned away by it
    const blocked = found.archive.filter((r) => r.c && r.f < f0.f && r.c[j] > 0), near = (k, i) => (p.vars[i].kind === 'choice' ? k === f0.x[i] : Math.abs(k - f0.x[i]) <= 1);
    const next = blocked.some((r) => r.x.every(near));
    const uncertain = l.q.solved && s.hi > s.lo, holds = (l.kind === 'max' ? worst <= l.limit : worst >= l.limit);
    if (feasible && uncertain && !holds) notes.push(`${l.text} is met at the solver's own value (${r5(s.value)}) but not at the bad end of its expected error (${r5(worst)}): if it must hold, set robust: true or tighten the limit.`);
    return {
      limit: l.text, value: r5(s.value), slack: r5(slack), slackPct: l.limit ? pct(slack / Math.abs(l.limit)) : null,
      met: slack >= 0, active: slack >= 0 && (Math.abs(slack) <= 0.02 * (Math.abs(l.limit) || 1) || next), betterDesignsItTurnedAway: blocked.length,
      ...(uncertain ? { withExpectedError: [r5(s.lo), r5(s.hi)], holdsWithExpectedError: holds } : {}),
    };
  });
  const atBounds = p.vars.flatMap((v, i) => (v.values || v.min === v.max || !(v.path in values(best)) ? [] : best.values[i] <= v.min ? [{ path: v.path, bound: 'min', value: v.min }] : best.values[i] >= v.max ? [{ path: v.path, bound: 'max', value: v.max }] : []));

  // Ties: the designs the search solved that meet the limits and cost within the expected error of the winner.
  const design = (r) => JSON.stringify(p.changesOf(r.values)), distinct = new Set([design(f0)]);
  const tied = found.archive.filter((r) => r.h === 0 && Math.abs(r.f - f0.f) <= tol * Math.abs(f0.f) && !distinct.has(design(r)) && distinct.add(design(r)));
  const apart = (a, b) => Math.max(...p.vars.map((v, i) => (v.values ? (a.x[i] === b.x[i] ? 0 : 1) : Math.abs(a.values[i] - b.values[i]) / ((v.max - v.min) || 1))));
  const shown = [];
  // the most different first, so the examples span the flat region
  for (let n = 0, pool = [...tied]; n < 5 && pool.length; n++) {
    const far = pool.reduce((a, r) => (Math.min(...[f0, ...shown].map((s) => apart(r, s))) > Math.min(...[f0, ...shown].map((s) => apart(a, s))) ? r : a));
    shown.push(far); pool.splice(pool.indexOf(far), 1);
  }
  const brief = (r) => ({ values: values(r), objective: r5(r.value), Tpeak: r.r.metrics.Tpeak, Rth: r.r.metrics.Rth, dp: r.r.metrics.dp, mass: r.r.metrics.mass, ...(r.r.run ? { runPeak: r.r.run.peak } : {}) });
  const ties = {
    within, count: tied.length,
    ranges: Object.fromEntries(p.vars.flatMap((v) => { const xs = [f0, ...tied].map((r) => values(r)[v.path]).filter((x) => x !== undefined); return !xs.length ? [] : [[v.path, v.kind === 'choice' ? [...new Set(xs)] : [Math.min(...xs), Math.max(...xs)]]]; })),
    examples: shown.map(brief),
  };

  let improvement = null;
  if (start?.r) {
    const change = (best.value - start.value) / (Math.abs(start.value) || 1), startOk = start.h === 0;
    const tie = startOk && feasible && Math.abs(change) <= tol;
    improvement = {
      from: r5(start.value), to: r5(best.value), changePct: pct(change), startMetLimits: startOk, tie,
      verdict: !feasible ? 'No design met every limit.'
        : !startOk ? 'The start broke a limit; this design meets them all.'
          : tie ? `A tie with the start: the change is inside ${within}.`
            : `Beyond ${within}.`,
    };
    if (tie) notes.push('The best design is a tie with the starting design: don\'t report it as a gain.');
  }
  if (!feasible) notes.push(`No design met every limit: this is the closest (${limits.filter((l) => !l.met).map((l) => `${l.limit} is at ${l.value}`).join('; ')}). Loosen a limit or widen the bounds.`);
  if (confirm?.moved) notes.push(`On the ${confirm.grid} grid the ${o.grid} grid's winner broke a limit, so the search carried on from it on ${confirm.grid}.`);
  else if (confirm && f0.h === 0 && !feasible) notes.push(`The ${o.grid} grid's winner breaks a limit on the ${confirm.grid} grid by a hair, and no adjoining design mends it.`);
  if (stop === 'budget' || stop === 'time' || stop === 'cancelled') notes.push('The search did not converge: a larger budget may find better.');
  if (tied.length) notes.push(`${tied.length} other design${tied.length > 1 ? 's' : ''} solved in the search tie${tied.length > 1 ? '' : 's'} with the winner (${within}): choose among them on something else (mass, pressure drop, what can be made).`);
  if (p.transient) notes.push('best.metrics and best.status are the steady state at full power; best.run is the run under the load.');
  if (best.r.trust.flags.length) notes.push(`The winner's trust block has ${best.r.trust.flags.length} flag${best.r.trust.flags.length > 1 ? 's' : ''}: read them before relying on it.`);

  const steps = found.history.map((h) => ({ solve: h.solve + 1, objective: r5(p.sign * h.f), meetsLimits: h.h === 0 }));
  return {
    stopped: STOPS[stop],
    problem: {
      objective: p.text, limits: p.limits.map((l) => l.text), robust: p.robust,
      variables: variablesOf(p),
    },
    best: {
      values: values(best), changes: [...p.changes, ...p.changesOf(best.values)], objective: r5(best.value), meetsLimits: feasible,
      grid: confirm?.grid ?? o.grid, ...(confirm ? { onSearchGrid: confirm.searched } : {}), atBounds,
      metrics: best.r.metrics, ...(best.r.run ? { run: best.r.run } : {}), status: best.r.status, trust: best.r.trust,
    },
    ...(p.transient ? { transient: TRANSIENT } : {}),
    limits, improvement, ties,
    start: { values: p.named(p.start), ...(start?.r ? { objective: r5(start.value), meetsLimits: start.h === 0 } : { unsolvable: found.start?.why ?? 'not solved' }) },
    // each time the best improved (thinned to 40): the solve it came at
    history: steps.length > 40 ? steps.filter((_, i) => i === steps.length - 1 || i % Math.ceil(steps.length / 39) === 0) : steps,
    evaluations: {
      solves: counts.solves, budget: o.budget, repeatsNotSolvedAgain: counts.repeats, refusedBeforeSolving: counts.refused, confirming: confirm?.solves ?? 0, grid: o.grid,
      // how many local searches ran, and how many ended at the winner: agreement is the evidence against a better basin
      ...(found.optima.length ? { starts: found.optima.length, startsEndingAtBest: found.optima.filter((x) => x.rec === f0).length } : {}),
    },
    seconds: +seconds.toFixed(1), concurrency: o.concurrency, notes,
  };
}

const TIES = 'Where tieWithPrevious is true, the step along the front buys less than the solver\'s expected error: report those points as equals on the first quantity.';
const variablesOf = (p) => p.vars.map((v) => (v.values ? { path: v.path, kind: v.kind, values: v.values } : { path: v.path, kind: v.kind, min: v.min, max: v.max, step: v.step }));

// A trade-off between two quantities (a Pareto front) by the ε-constraint method: the best of each alone gives the
// front's two ends, then the first is optimized again with the second held under each of a few values between them.
// Unlike a weighted sum it finds the points on a front that isn't convex, and each point is an ordinary constrained
// optimum with the same confirmation. The problems share their solved designs, so the later ones cost less.
async function tradeOff(base, spec, changes, o, live, t0) {
  const shared = { run: lane(o.concurrency), cache: new Map() }, total = { solves: 0, confirming: 0 }, n = o.points;
  const goal = (obj) => (obj?.minimize !== undefined ? 'minimize' : 'maximize'), g2 = goal(spec.against), q2 = spec.against[g2];
  const A = pose(base, spec, changes), B = pose(base, { ...spec, objective: spec.against }, changes), points = [];
  const done = () => live.cancel || performance.now() > live.deadline;
  const one = async (p, label, from) => {
    if (done()) return null;
    live.stage = `${label}: `;
    if (from) p.start = from;
    const out = await solveProblem(p, o, live, shared);
    total.solves += out.counts.solves; total.confirming += out.confirm?.solves ?? 0;
    const d = p.build(out.best.values), a = score(A, d, out.best.r), b = score(B, d, out.best.r);
    points.push({ rec: out.best, first: a.value, band: a.band, second: b.value, meets: out.best.h === 0, converged: !['budget', 'time', 'cancelled'].includes(out.stop) });
    return out.best;
  };
  const endB = await one(B, `1 of ${n}, the best ${B.text.slice(9)}`), endA = await one(A, `2 of ${n}, the best ${A.text.slice(9)}`);
  if (endA && endB) {
    const [lo, hi] = [points[0].second, points[1].second], even = !(lo > 0 && hi > 0 && Math.max(lo, hi) / Math.min(lo, hi) > 4);
    // between the ends: evenly, or by equal ratios when the second quantity spans more than 4×
    let from = endB.values;
    for (let k = 1; k < n - 1; k++) {
      const at = r5(even ? lo + ((hi - lo) * k) / (n - 1) : lo * (hi / lo) ** (k / (n - 1)));
      const p = pose(base, { ...spec, constraints: [...(spec.constraints || []), { quantity: q2, [g2 === 'minimize' ? 'max' : 'min']: at }] }, changes);
      const got = await one(p, `${k + 2} of ${n}, ${p.limits.at(-1).text}`, from);
      if (got?.h === 0) from = got.values;
    }
  }
  // the front: the points that meet the limits and that no other point beats on both
  const s1 = A.sign, s2 = B.sign, key = (pt) => JSON.stringify(A.changesOf(pt.rec.values));
  const front = points.filter((a, i) => a.meets && points.findIndex((b) => key(b) === key(a)) === i
    && !points.some((b) => b.meets && s1 * b.first <= s1 * a.first && s2 * b.second <= s2 * a.second && (b.first !== a.first || b.second !== a.second)))
    .sort((a, b) => s2 * (a.second - b.second));
  const notes = [];
  if (done()) notes.push(`Stopped early (${live.cancel ? 'cancelled' : 'the time limit'}): ${points.length} of ${n} points were searched.`);
  if (points.some((pt) => !pt.converged)) notes.push('Some points stopped at the budget before converging: a larger budget may move them.');
  if (front.length < points.length) notes.push(`${points.length - front.length} searched point${points.length - front.length > 1 ? 's were' : ' was'} left off: the same design as another, beaten on both quantities, or outside a limit.`);
  const rows = front.map((pt, i) => {
    const prev = front[i - 1], half = Math.abs(pt.first) > 1e-12 ? Math.max(pt.band[1] - pt.first, pt.first - pt.band[0]) / Math.abs(pt.first) : 0;
    const change = prev ? (pt.first - prev.first) / (Math.abs(prev.first) || 1) : null, m = pt.rec.r.metrics;
    return {
      values: A.named(pt.rec.values), changes: [...changes, ...A.changesOf(pt.rec.values)],
      [A.text.slice(9)]: r5(pt.first), [B.text.slice(9)]: r5(pt.second),
      ...(prev ? { changeFromPreviousPct: pct(change), tieWithPrevious: Math.abs(change) <= Math.max(half, 0.01) } : {}),
      Tpeak: m.Tpeak, Rth: m.Rth, dp: m.dp, mass: m.mass, ...(pt.rec.r.run ? { runPeak: pt.rec.r.run.peak } : {}), expected: pt.rec.r.trust.expected, flags: pt.rec.r.trust.flags.length,
    };
  });
  if (rows.some((r) => r.tieWithPrevious)) notes.push(TIES);
  return {
    problem: { first: A.text, second: B.text, limits: A.limits.map((l) => l.text), robust: A.robust, variables: variablesOf(A) },
    front: rows,
    ...(A.transient ? { transient: TRANSIENT } : {}),
    evaluations: { solves: total.solves, budgetPerPoint: o.budget, confirming: total.confirming, grid: o.grid, confirmedOn: o.confirm ?? o.grid },
    seconds: +((performance.now() - t0) / 1000).toFixed(1), concurrency: o.concurrency, notes,
  };
}

// Three quantities. The ε-constraint method again, on a grid: the best of each alone gives each quantity's range; then
// the first is optimized with the second and the third each held under a level of its range (n levels each, the last
// being no limit), with a thousandth of the other two added to the cost so that a design is never kept when another
// costs the same and is better on those (AUGMECON: Mavrotas 2009). A cell whose limits the next looser cell's optimum
// already meets has the same optimum and is skipped; a cell with no design skips every tighter one.
// Every design solved along the way goes into one pool, and each cell's point is the best in the pool for it, so a
// point is never one that another search had already beaten. The points are solved again on the confirming grid.
async function tradeOff3(base, spec, changes, o, live, t0) {
  const shared = { run: lane(o.concurrency), cache: new Map() }, total = { solves: 0, problems: 0, skipped: 0 }, n = o.points, AUG = 1e-3;
  const objs = [spec.objective, ...spec.against].map((obj) => { const goal = obj.minimize !== undefined ? 'minimize' : 'maximize'; return { goal, q: obj[goal], sign: goal === 'minimize' ? 1 : -1 }; });
  const P = objs.map((ob) => pose(base, { ...spec, objective: { [ob.goal]: ob.q } }, changes)), names = P.map((p) => p.text.slice(9));
  const done = () => live.cancel || performance.now() > live.deadline, key = (values) => JSON.stringify(P[0].changesOf(values));
  // a solved design as the front sees it: the three quantities as costs (lower is better), and whether it meets the limits
  const entry = (values, d, r) => { const s = P.map((p) => score(p, d, r)); return { values, r, g: s.map((x, k) => P[k].sign * x.value), band: s[0].band, ok: s[0].c.every((c) => c <= 0) }; };
  const pool = new Map();
  // (a cell's search starts from the best design the pool already holds for it, and takes two starts, not five)
  const searched = async (p, label, from) => {
    live.stage = `${label}: `;
    if (from) p.start = from;
    const out = await solveProblem(p, { ...o, confirm: null, starts: from ? Math.min(2, o.starts) : o.starts }, live, shared);
    total.solves += out.counts.solves; total.problems++;
    for (const rec of out.found.archive) if (rec.r && !pool.has(key(rec.values))) { const e = entry(rec.values, p.build(rec.values), rec.r); if (e.g.every(Number.isFinite)) pool.set(key(rec.values), e); }
    return !['budget', 'time', 'cancelled'].includes(out.stop);
  };
  let converged = true;
  for (const [k, p] of P.entries()) if (!done()) converged = (await searched(p, `the best ${names[k]} alone`)) && converged;
  const ok = () => [...pool.values()].filter((e) => e.ok), least = (list, cost) => list.reduce((a, e) => (!a || cost(e) < cost(a) ? e : a), null);
  // each quantity's best, and its worst among the three designs that are best at one of them
  const ends3 = P.map((_, k) => least(ok(), (e) => e.g[k])), picks = [];
  if (ends3[0]) {
    const lo = ends3.map((e, k) => e.g[k]), hi = P.map((_, k) => Math.max(...ends3.map((e) => e.g[k]))), span = lo.map((v, k) => hi[k] - v || 1);
    const cost = (e) => e.g[0] / span[0] + AUG * (e.g[1] / span[1] + e.g[2] / span[2]);
    // the best at each alone and, among those as good at it, the best on the other two
    for (const k of [0, 1, 2]) picks.push({ ...least(ok().filter((e) => e.g[k] <= lo[k] + 1e-9 * Math.abs(lo[k])), (e) => e.g.reduce((a, v, j) => a + (j === k ? 0 : v / span[j]), 0)), best: names[k] });
    // levels of the second and third, as the numbers their limits carry: evenly, or by equal ratios over more than 4×
    const levels = [1, 2].map((k) => Array.from({ length: n }, (_, i) => {
      if (i === n - 1) return { e: Infinity };
      const f = (i + 1) / n, v = r5(objs[k].sign * (objs[k].sign > 0 && lo[k] > 0 && hi[k] / lo[k] > 4 ? lo[k] * (hi[k] / lo[k]) ** f : lo[k] + (hi[k] - lo[k]) * f));
      return { e: objs[k].sign * v, limit: { quantity: objs[k].q, [objs[k].sign > 0 ? 'max' : 'min']: v } };
    }));
    const objective = { minimize: objs.map((ob, k) => ({ quantity: ob.q, weight: ob.sign * (k ? AUG : 1), scale: span[k] })) };
    const skip = levels[0].map(() => levels[1].map(() => false));
    for (let j = n - 1; j >= 0 && !done(); j--) for (let i = n - 1; i >= 0 && !done(); i--) {
      if (skip[i][j]) { total.skipped++; continue; }
      const e2 = levels[0][i], e3 = levels[1][j], inside = (e) => e.g[1] <= e2.e && e.g[2] <= e3.e;
      const p = pose(base, { ...spec, objective, constraints: [...(spec.constraints || []), ...[e2, e3].flatMap((l) => (l.limit ? [l.limit] : []))] }, changes);
      const label = [e2, e3].flatMap((l, k) => (l.limit ? [`${names[k + 1]} ${l.limit.max !== undefined ? '≤' : '≥'} ${l.limit.max ?? l.limit.min}`] : [])).join(', ') || 'no limit on the other two';
      converged = (await searched(p, `${total.problems + 1} of up to ${3 + n * n}, ${label}`, least(ok().filter(inside), cost)?.values)) && converged;
      const pick = least(ok().filter(inside), cost);
      if (pick) picks.push({ cell: [i, j], inside, cost });
      for (let a = 0; a <= i; a++) for (let b = 0; b <= j; b++) if ((a < i || b < j) && (!pick || (pick.g[1] <= levels[0][a].e && pick.g[2] <= levels[1][b].e))) skip[a][b] = true;
    }
    // each cell's point from the pool as it ended, so a design a later search found counts for the earlier cells too
    for (const c of picks) if (c.cell) Object.assign(c, least(ok().filter(c.inside), c.cost));
  }
  // one of each design, solved again on the confirming grid
  const chosen = [...new Map(picks.filter((c) => c.values).map((c) => [key(c.values), c])).values()], count = counter();
  for (const c of picks) if (c.best && c.values) { const first = chosen.find((x) => key(x.values) === key(c.values)); first.bestFor = [...(first.bestFor || []), c.best]; }
  if (o.confirm && o.confirm !== o.grid) {
    live.progress = { ...live.progress, phase: `confirming ${chosen.length} points on ${o.confirm}` };
    const again = solverFor(P[0], o.confirm, count, shared);
    await Promise.all(chosen.map(async (c) => { const { d, r } = await again(c.values); if (r) Object.assign(c, entry(c.values, d, r), { confirmed: true }); else c.ok = false; }));
  }
  const beats = (a, b) => a.g.every((v, k) => v <= b.g[k]) && a.g.some((v, k) => v < b.g[k]);
  const met = chosen.filter((c) => c.ok), front = met.filter((c) => !met.some((x) => beats(x, c))).sort((a, b) => a.g[0] - b.g[0]);
  const value = (c) => Object.fromEntries(names.map((nm, k) => [nm, r5(P[k].sign * c.g[k])]));
  const rows = front.map((c, i) => {
    const prev = front[i - 1], first = P[0].sign * c.g[0], half = Math.abs(first) > 1e-12 ? Math.max(c.band[1] - first, first - c.band[0]) / Math.abs(first) : 0;
    const change = prev ? (c.g[0] - prev.g[0]) / (Math.abs(prev.g[0]) || 1) : null, m = c.r.metrics;
    return {
      values: P[0].named(c.values), changes: [...changes, ...P[0].changesOf(c.values)], ...value(c), ...(c.bestFor ? { bestFor: c.bestFor } : {}),
      ...(prev ? { changeFromPreviousPct: pct(P[0].sign * change), tieWithPrevious: Math.abs(change) <= Math.max(half, 0.01) } : {}),
      Tpeak: m.Tpeak, Rth: m.Rth, dp: m.dp, mass: m.mass, ...(c.r.run ? { runPeak: c.r.run.peak } : {}), expected: c.r.trust.expected, flags: c.r.trust.flags.length,
    };
  });
  const all = ok(), notes = [];
  if (done()) notes.push(`Stopped early (${live.cancel ? 'cancelled' : 'the time limit'}) after ${total.problems} searches: the front is what they found.`);
  if (!converged) notes.push('Some searches stopped at the budget before converging: a larger budget may move their points.');
  if (!front.length) notes.push('No design met every limit.');
  if (chosen.length > met.length) notes.push(`${chosen.length - met.length} point${chosen.length - met.length > 1 ? 's' : ''} met the limits on the ${o.grid} grid but not on ${o.confirm}, and ${chosen.length - met.length > 1 ? 'were' : 'was'} left off.`);
  if (rows.some((r) => r.tieWithPrevious)) notes.push(TIES);
  notes.push(`The front is a sample of ${front.length} points, in order of ${names[0]}; the searches solved ${all.length} designs that meet the limits, and ${all.filter((e) => !all.some((x) => beats(x, e))).length} of those are beaten by no other (on the ${o.grid} grid).`);
  const spread = (xs) => (xs.every((x) => typeof x === 'number') ? [Math.min(...xs), Math.max(...xs)] : [...new Set(xs)]);
  return {
    problem: { objectives: P.map((p) => p.text), limits: P[0].limits.map((l) => l.text), robust: P[0].robust, variables: variablesOf(P[0]) },
    front: rows,
    // points a search returned that another point of the front beats on all three (index into front)
    dominated: met.filter((c) => !front.includes(c)).map((c) => ({ values: P[0].named(c.values), ...value(c), dominatedBy: front.findIndex((x) => beats(x, c)) })),
    ranges: front.length ? {
      ...Object.fromEntries(names.map((nm, k) => [nm, spread(front.map((c) => r5(P[k].sign * c.g[k])))])),
      variables: Object.fromEntries(P[0].vars.flatMap((v) => { const xs = front.map((c) => P[0].named(c.values)[v.path]).filter((x) => x !== undefined); return xs.length ? [[v.path, spread(xs)]] : []; })),
    } : null,
    ...(P[0].transient ? { transient: TRANSIENT } : {}),
    evaluations: { solves: total.solves, searches: total.problems, cellsSkipped: total.skipped, budgetPerSearch: o.budget, confirming: count.solves, grid: o.grid, confirmedOn: o.confirm ?? o.grid },
    seconds: +((performance.now() - t0) / 1000).toFixed(1), concurrency: o.concurrency, notes,
  };
}

// The jobs. resolve: study.js's ('current' | 'default' | a design object → a design). store (server/store.js): each
// job, its request and its result, so a finished run can be read after a restart.
export function createOptimizer(resolve, store) {
  const jobs = new Map(), queue = [];
  let running = null;

  const view = (j) => ({
    id: j.id, status: j.status,
    ...(j.status === 'queued' && !j.finishing ? { ahead: queue.indexOf(j) + Number(running?.status === 'running') } : {}),
    ...(j.status === 'running' ? { progress: { ...j.live.progress, seconds: +((performance.now() - j.t0) / 1000).toFixed(1) } } : {}),
    ...(j.finished ? {} : { next: 'check_optimization with this id (it can wait); cancel_optimization stops it and keeps the best so far' }),
    ...(j.error ? { error: j.error } : {}), ...(j.result || {}),
  });
  const save = async (j) => store?.putJob({ id: j.id, kind: j.kind, status: j.status, request: j.request,
    result: j.result || null, error: j.error || null, submitted: j.submitted, finished: j.finished || null });
  const finish = async (j, status, result, error) => {
    j.finishing = true;
    try {
      if (j.status === 'queued') await j.saved; // a queued cancellation must follow the job's first write
      await save({ ...j, status, result, error, finished: new Date().toISOString() });
      Object.assign(j, { status, result, error });
    } catch (e) { console.error('saving the optimization', e); j.writeError = e; }
    finally { j.finish(); }
  };
  async function pump() {
    if (running || !queue.length) return;
    // Keep the head in the queue where cancel can find it while its first write is pending.
    const j = (running = queue[0]);
    try { await j.saved; } catch { jobs.delete(j.id); }
    const atHead = queue[0] === j;
    if (atHead) queue.shift();
    if (!atHead || !jobs.has(j.id)) { running = null; pump(); return; }
    j.status = 'running'; j.t0 = performance.now(); j.live.deadline = j.t0 + j.seconds * 1000;
    let result, error, status;
    try {
      result = await j.work(j.live, j.t0);
      status = j.live.cancel ? 'cancelled' : 'done';
    } catch (e) {
      if (!e.expose) console.error(e);
      status = 'failed'; error = e.expose ? e.message : `Server error: ${e.message}`;
    }
    await finish(j, status, result, error);
    running = null; pump();
  }
  // a run in memory, or a finished one from the store (one a restart cut short reads as failed)
  const find = async (id) => {
    const j = jobs.get(id);
    if (j) { await j.saved; return j; }
    const r = await store?.job(id);
    if (r?.kind !== 'optimize' && r?.kind !== 'pareto') throw bad('No such optimization.');
    return { id: r.id, status: r.status, result: r.result, error: r.error, finished: true, done: Promise.resolve() };
  };
  const waited = async (j, wait = OPTIMIZE.wait) => {
    let timer;
    if (wait > 0 && !j.finished) await Promise.race([j.done, new Promise((r) => { timer = setTimeout(r, Math.min(wait, OPTIMIZE.maxWait) * 1000); })]);
    clearTimeout(timer);
    if (j.writeError) throw j.writeError;
    return view(j);
  };
  // One run at a time: queues the work and waits up to `wait` seconds for it. kind 'optimize' | 'pareto', request:
  // the call's arguments, for the store.
  const submit = async (kind, request, work, seconds, wait) => {
    const { wait: _w, ...asked } = request;
    const j = { id: randomUUID().slice(0, 8), kind, request: asked, submitted: new Date().toISOString(), status: 'queued', work, seconds, live: { cancel: false, progress: { phase: 'queued' } }, finished: false };
    j.done = new Promise((r) => { j.finish = () => { j.finished = true; r(); }; });
    j.saved = save(j);
    jobs.set(j.id, j); queue.push(j);
    // the store keeps the job history; memory keeps the last few
    for (const [id, old] of jobs) { if (jobs.size <= OPTIMIZE.kept) break; if (old.finished) jobs.delete(id); }
    pump();
    await j.saved;
    return waited(j, wait);
  };
  const options = ({ budget, starts = 5, seed = 1, concurrency = OPTIMIZE.concurrency, grid = 'coarse', confirm = 'normal', seconds }, p) => ({
    grid, confirm: confirm === 'none' ? null : confirm, seed, starts: Math.max(1, Math.min(8, starts)),
    budget: Math.max(8, Math.min(OPTIMIZE.budget, budget ?? defaultBudget(p.vars.length))),
    concurrency: Math.max(1, Math.min(OPTIMIZE.maxConcurrency, Math.round(concurrency))),
    seconds: Math.max(5, Math.min(OPTIMIZE.maxSeconds, seconds ?? (p.transient ? OPTIMIZE.secondsTransient : OPTIMIZE.seconds))),
  });

  return {
    // The problem is checked here, before it is queued, so a mistake comes back at once.
    async start(a) {
      const changes = a.changes || [], base = applyChanges(await resolve(a.design), changes), p = pose(base, a, changes), o = options(a, p);
      return submit('optimize', a, async (live, t0) => summarize(p, o, await solveProblem(p, o, live, { run: lane(o.concurrency), cache: new Map() }), (performance.now() - t0) / 1000), o.seconds, a.wait);
    },
    // against: one quantity (a curve) or two (a surface)
    async tradeOff(a) {
      const changes = a.changes || [], base = applyChanges(await resolve(a.design), changes), three = Array.isArray(a.against), objs = [a.objective, ...(three ? a.against : [a.against])];
      if (three && a.against.length !== 2) throw bad('against: one quantity, or a list of two for three objectives.');
      for (const obj of objs) if (typeof (obj?.minimize ?? obj?.maximize) !== 'string' || (obj.minimize !== undefined && obj.maximize !== undefined)) throw bad('objective and against: each { minimize: "a quantity" } or { maximize: "a quantity" } (no weighted sums in a trade-off).');
      // if any of them reads the run, every problem solves it, so they share their solves
      const spec = { ...a, transient: [...objs.map((obj) => obj.minimize ?? obj.maximize), ...(a.constraints || []).map((c) => c.quantity)].some((text) => quantity(text).transient) };
      const [p] = objs.map((obj) => pose(base, { ...spec, objective: obj }, changes));
      const o = { ...options(a, p), points: three ? Math.max(2, Math.min(6, a.points ?? 4)) : Math.max(3, Math.min(9, a.points ?? 5)) };
      return submit('pareto', a, (live, t0) => (three ? tradeOff3 : tradeOff)(base, spec, changes, o, live, t0), o.seconds, a.wait);
    },
    check: async ({ id, wait = 0 }) => waited(await find(id), wait),
    async cancel({ id }) {
      const j = jobs.get(id) ?? await find(id), index = queue.indexOf(j);
      if (j.finishing) await j.done;
      else if (index >= 0) { queue.splice(index, 1); await finish(j, 'cancelled'); }
      else if (j.status === 'running' && !j.finished) j.live.cancel = true;
      return waited(j, j.finished ? 0 : 10);
    },
  };
}
