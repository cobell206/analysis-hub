// The design study handlers behind the MCP tools (server/mcp.js): each takes a design (the one on the user's screen,
// the default, or an object), applies changes, runs the same solver the page runs (src/engine/thermal, on the thread
// pool) and returns server/report.js's report.
import { FIN_TYPES, FIN_DEFAULTS, FLUIDS, MATERIALS, LOADS } from '../src/lib/thermal/design.js';
import { CHOICES, NUMBERS, SOURCE_NUMBERS, applyChanges, checkDesign, completeDesign } from '../src/lib/thermal/settings.js';
import { METRICS, RUN_METRICS } from './report.js';
import { poolSize, run } from './pool.js';
import express from 'express';
import { OPTIMIZE, createOptimizer, quantity } from './optimize.js';
import { STEP, rangePlan, readTweaks, tweakPlan, tweakable } from '../src/lib/thermal/sensitivity.js';
import { NO_LIBRARY } from './library.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const r5 = (v) => (Number.isFinite(v) ? +v.toPrecision(5) : v);
const METRIC_IDS = new Set(METRICS.map((m) => m[0])), RUN_IDS = new Set(RUN_METRICS.map((m) => m[0]));
// a quantity's names read from a solved design: a metric, the run's numbers or a setting
const lookIn = (d, r) => (name) => { const v = METRIC_IDS.has(name) ? r.metrics[name] : RUN_IDS.has(name) ? get(r, name) : get(d, name); return typeof v === 'number' ? v : NaN; };

export function studyHandlers(screen, cfd, { hosted = false } = {}) {
  const store = screen.store, library = screen.library || NO_LIBRARY;
  const noScreen = hosted ? 'No Thermal page has sent its design yet.' :
    'No Thermal page has sent its design yet: open http://localhost:3100.';
  // 'current' (the user's screen), 'default' or a design object (missing fields from the defaults). "saved:<name>"
  // (one of the user's projects' heat sinks: server/library.js) has become its design object by the time a handler
  // runs: settle, below.
  const resolve = async (spec = 'current') => {
    if (spec === 'default') return completeDesign();
    if (typeof spec === 'string' && spec.startsWith('saved:')) throw bad(`No one saved design is named "${spec.slice(6).trim()}": list_designs has their names.`);
    if (spec === 'current') {
      const c = await screen.current();
      if (!c) throw bad(hosted ? `${noScreen} Pass design "default" or a design object.` :
        'No Thermal page has sent its design yet: open http://localhost:3100, or pass design "default" or a design object.');
      return completeDesign(c.design);
    }
    if (typeof spec === 'object') return completeDesign(spec);
    throw bad('design: "current", "default", "saved:<name>" or a design object.');
  };
  const prepare = async ({ design, changes, grid }) => {
    let d = applyChanges(await resolve(design), changes || []);
    if (grid) d = { ...d, solver: { res: grid } };
    return checkDesign(d);
  };
  const optimizer = hosted ? null : createOptimizer(resolve, store);

  const handlers = {
    describe: () => ({
      units: 'Lengths mm, temperatures °C, power W, pressure Pa (pump kPa), air flow CFM, liquid flow L/min.',
      coordinates: 'x along the flow from the inlet edge, y across it, z up from the base underside (the sources sit at z = 0). The base fills z 0 to base.t, the fins base.t to base.t + fin.H. evaluate_design\'s extremes and probes give points in these, mm, at the centre of the solver\'s cell.',
      settings: NUMBERS.map(([path, label, unit, min, max, int]) => ({ path, label, unit, min, max, ...(int ? { integer: true } : {}) })),
      sourceSettings: SOURCE_NUMBERS.map(([key, label, unit, min, max]) => ({ path: `sources.<i>.${key}`, label, unit, min, max })),
      choices: CHOICES,
      finTypes: FIN_TYPES.map((t) => ({ value: t.value, label: t.label, about: t.hint, defaults: FIN_DEFAULTS[t.value] })),
      materials: Object.entries(MATERIALS).map(([value, m]) => ({ value, ...m })),
      fluids: Object.entries(FLUIDS).map(([value, f]) => ({ value, ...f })),
      loads: LOADS.map((l) => l.value),
      metrics: METRICS.map(([id, unit, better, meaning]) => ({ id, unit, better, meaning })),
      // the transient run's numbers: evaluate_design's run block (with transient: true), and quantities to optimize
      runMetrics: RUN_METRICS.map(([id, unit, better, meaning]) => ({ id, unit, better, meaning })),
      solver: 'Reduced-order conjugate heat transfer (docs/thermal-solver.md): 3D conduction in the base and fins, the coolant marched along the flow, h and pressure drop from published correlations. Steady solves take 0.05–0.3 s; grid "coarse" is about 3× faster than "normal" and within ~1%.',
      accuracy: 'Against a careful experiment: ±10% on thermal resistance for a ducted laminar plate sink, ±15–25% for pins, strips and open (bypassed) sinks, ±25% in transitional flow. Each result carries its own trust block: expected error, the spread between the model\'s alternatives, the closed-form check where it applies, and flags for any correlation out of range. Calibrated against OpenFOAM and checked on held-out cases (docs/calibration.md): laminar ducted plate fins within −3.3% to +1.2% of 35 conjugate CFD channels (air to a Pr 50 glycol), every independent reference within 1.7%.',
      parallel: `Batches and sweeps run on ${poolSize()} solver threads.`,
      // how to pose a problem to optimize_design and pareto_front (docs/optimization.md)
      ...(!hosted ? { optimization: {
        variables: `Up to ${OPTIMIZE.variables}, each { path, min?, max?, step? } for a number setting (bounds default to its limits above: narrow them to what can be built; a whole-number setting moves in ones; step puts a size on stock steps, without it the resolution is about 1/200 of the range), { path, values: [numbers] } for a list of allowed sizes, or { path, values? } for a choice (fin.type, material, coolant.fluid, …). A fin type other than the design's comes at its default sizes; the variables then set the sizes they name.`,
        quantity: 'A metric id, a runMetrics id, a number setting\'s path, or arithmetic on them: + - * / ^, parentheses, min max abs sqrt exp log log10 pow. E.g. "Rth", "Rth * mass", "limit - run.peak", "fin.N * fin.t / base.W".',
        transient: 'Naming a runMetrics id (run.peak, run.atTime, run.end.Tpeak, run.tau63, …) anywhere makes every solve also run the design\'s load from cold: a step (run.tau63 needs one), a pulse (load.tOn, load.idle) or a cycle (load.period, load.duty, load.idle); set load.kind and the rest in changes, or make them variables. A solve with its run takes 2–10× a steady one (0.1–0.6 s on the coarse grid, 0.4–3 s on normal), so the default time limit is 600 s and most runs return an id to poll. The result\'s transient field says how far to believe a transient temperature: the steady thermal-resistance band on its rise over the inlet at the most, a few percent when the peak comes well inside the time constant.',
        paretoFront: 'pareto_front takes objective and against, each { minimize | maximize: quantity }: one against for a curve (points along it, default 5), a list of two for three objectives (points is then the levels of each of the second and third, default 4, up to 3 + levels² searches sharing their solves). Three objectives return front, dominated (with dominatedBy), ranges and a count of every solved design on the front.',
        objective: '{ minimize: quantity } or { maximize: quantity }; or a weighted sum, { minimize: [{ quantity, weight, scale? }, …] }, each term divided by its value at the starting design (or its scale) so the weights compare like with like.',
        constraints: '[{ quantity, max?, min? }, …]: limits on metrics (dp ≤ 30, margin ≥ 5, mass ≤ 150) or on settings alone (fin.N * fin.t ≤ 60), which are checked without a solve. A design the solver refuses (the fins touch, a source off the base) is simply not a candidate.',
        robust: 'false (the default) holds each limit at the solver\'s own value and reports whether it also holds at the bad end of the expected error; true makes the search hold it there.',
        run: `Searches on grid "coarse" and confirms the winner on "normal". budget is the most solves (default 150 per variable, at most ${OPTIMIZE.budget}); the time limit seconds defaults to ${OPTIMIZE.seconds} (${OPTIMIZE.secondsTransient} with a transient); ${OPTIMIZE.concurrency} solves at a time (concurrency, at most ${OPTIMIZE.maxConcurrency}), one run at a time, so a search leaves the machine cool: a two-variable problem takes a few seconds. The call waits up to wait seconds (default ${OPTIMIZE.wait}) and otherwise returns an id for check_optimization; cancel_optimization keeps the best so far.`,
        method: 'A mixed-variable pattern search on the variables\' lattice: a space-filling sample, then polls around the best point guided by quadratics fitted through the points already solved, the frame halving to one lattice step, from up to 5 starts. It converges to a design no adjoining design beats; it does not prove a global optimum (a lattice smaller than the budget is solved at every point, which does).',
        reading: 'best (values, changes to pass to evaluate_design or propose_design with the same design, metrics, trust), limits (value, slack, active, and whether each holds across the expected error), improvement (a gain inside the expected error is a tie), ties (other designs solved that are as good within the expected error), history and evaluations.',
      } } : {}),
    }),

    evaluate: async ({ design, changes, transient, grid, probes }) => run({ design: await prepare({ design, changes, grid }), transient: !!transient, detail: true, probes }),

    evaluateMany: async ({ designs, grid }) => {
      if (!designs?.length) throw bad('designs: at least one.');
      if (designs.length > 64) throw bad('At most 64 designs per call.');
      const jobs = designs.map(async (x, i) => {
        try { return { i, label: x.label, ...await run({ design: await prepare({ design: x.design, changes: x.changes, grid: grid || x.grid }) }) }; }
        catch (e) { return { i, label: x.label, error: e.message }; }
      });
      return Promise.all(jobs);
    },

    sweep: async ({ design, changes, path, values, from, to, steps, grid }) => {
      const base = applyChanges(await resolve(design), changes || []);
      let vals = values;
      // neither: half to double the design's value, as the page's sensitivity curve
      if (!vals && from === undefined && to === undefined) vals = rangePlan(base, path).points.map((p) => p.value);
      if (!vals) {
        if (![from, to].every(Number.isFinite)) throw bad('Give values, or from and to (and steps).');
        const n = Math.max(2, Math.min(41, steps || 9));
        vals = Array.from({ length: n }, (_, i) => +(from + ((to - from) * i) / (n - 1)).toPrecision(6));
        if (NUMBERS.find((x) => x[0] === path)?.[5]) vals = [...new Set(vals.map(Math.round))];
      }
      if (vals.length > 41) throw bad('At most 41 values.');
      const rows = await Promise.all(vals.map(async (value) => {
        try { const r = await run({ design: checkDesign({ ...applyChanges(base, [{ path, value }]), ...(grid ? { solver: { res: grid } } : {}) }) }); return { value, metrics: r.metrics, status: r.status, flags: r.trust.flags.length }; }
        catch (e) { return { value, error: e.message }; }
      }));
      return { path, rows };
    },

    compareFinTypes: async ({ design, changes }) => {
      const d = await prepare({ design, changes });
      const rows = await run({ kind: 'compare', design: d });
      return rows.map((r) => ({ type: r.type, ...(r.current ? { current: true } : {}),
        ...(r.ok ? { Tpeak: +r.Tpeak.toPrecision(4), Rth: +r.Rth.toPrecision(4), dp: +r.dp.toPrecision(4), mass: Math.round(r.mass * 1000) } : { error: r.error }) }));
    },

    // Which small change helps most (lib/thermal/sensitivity): each setting moved step either way, the rest held,
    // every side solved on the pool; ranked by the objective's gain on the better side.
    sensitivity: async ({ design, changes, variables, objective, quantities, step = STEP, grid = 'coarse' }) => {
      const d = await prepare({ design, changes, grid });
      const goals = objective ? ['minimize', 'maximize'].filter((g) => objective[g] !== undefined) : ['minimize'];
      if (goals.length !== 1) throw bad('objective: { minimize: quantity } or { maximize: quantity }.');
      const qs = [objective ? objective[goals[0]] : 'Tpeak', ...(quantities ?? ['dp', 'mass'])].map(quantity)
        .filter((q, i, all) => all.findIndex((x) => x.text === q.text) === i);
      const transient = qs.some((q) => q.transient);
      if (transient && d.load.kind === 'steady') throw bad('A run.* quantity needs a load that runs: set load.kind to step, pulse or cycle in changes.');
      if (transient && qs.some((q) => q.names.includes('run.tau63')) && d.load.kind !== 'step') throw bad('run.tau63 is the time to 63% of a step\'s rise: it needs load.kind "step".');
      const plan = tweakPlan(d, { step, paths: variables });
      const solve = (dd) => run({ design: dd, transient });
      const values = (dd, r) => Object.fromEntries(qs.map((q) => [q.text, q.value(lookIn(dd, r))]));
      const r0 = await solve(d), at = values(d, r0);
      await Promise.all(plan.flatMap((row) => row.sides.filter((s) => s.design).map(async (s) => {
        try {
          const r = await solve(s.design);
          s.q = values(s.design, r);
          if (r.metrics.regime !== r0.metrics.regime) s.note = `the flow turns ${r.metrics.regime.toLowerCase()} (${r0.metrics.regime.toLowerCase()} at the design)`;
        } catch (e) { s.why = e.message; }
      })));
      const key = qs[0].text, rows = readTweaks(plan, at, key, goals[0] === 'minimize' ? 1 : -1);
      const side = (x) => (x.delta
        ? { value: x.value, change: Object.fromEntries(Object.entries(x.delta).map(([k, v]) => [k, r5(v)])), ...(x.note ? { note: x.note } : {}) }
        : { ...(x.value !== undefined ? { value: x.value } : {}), unavailable: x.why });
      return {
        rankedBy: `${goals[0]} ${key}`, step, grid: d.solver.res, ...(transient ? { load: d.load.kind } : {}),
        at: Object.fromEntries(Object.entries(at).map(([k, v]) => [k, r5(v)])),
        settings: rows.map((r) => ({
          path: r.path, label: r.label, unit: r.unit, value: r.value, verdict: r.verdict,
          ...(r.verdict === 'better' ? { better: r.better > 0 ? 'higher' : 'lower', gain: r5(r.gain) } : {}),
          lower: side(r.sides[0]), higher: side(r.sides[1]),
          perUnit: Object.fromEntries(Object.entries(r.perUnit).map(([k, v]) => [k, r5(v)])),
        })),
        notes: [
          `Each setting moved ${r5(step * 100)}% of its value (whole numbers at least 1), so the gains compare like with like; whether that much of each is as easy to get (a taller fin, a faster fan, a bigger base) is the designer's call.`,
          'Both sides solve on the same correlations as the design, so most of the solver\'s error in level (evaluate_design\'s trust.expected) is common to the design and its neighbours; the error in slope is not, so treat close gains as a tie. A side with a note changes flow regime: less sure.',
          'One setting at a time: the best combination is optimize_design\'s; a wide range of one setting, sweep_setting\'s.',
        ],
      };
    },

    ...(optimizer ? {
      optimize: (a) => optimizer.start(a),
      paretoFront: (a) => optimizer.tradeOff(a),
      optimizationStatus: (a) => optimizer.check(a),
      cancelOptimization: (a) => optimizer.cancel(a),
    } : {}),

    // the heat sinks saved in the user's projects: name, project, when saved, the metrics as solved then, and what
    // to pass a tool as its design
    designs: () => library.list(),

    current: async () => {
      const c = await screen.current();
      if (!c) throw bad(noScreen);
      return { design: completeDesign(c.design), sentAt: c.at, pagesOpen: screen.pagesOpen?.() ?? 0 };
    },

    propose: async ({ name, note, design, changes }) => {
      const d = await prepare({ design, changes });
      const r = await run({ design: d });
      if (!screen.pagesOpen()) throw bad('No Thermal page is open to show it on: ask the user to open http://localhost:3100.');
      const p = await screen.propose({ name, note, design: d, changes: changes || [], metrics: r.metrics, verdict: r.status });
      return { id: p.id, status: p.status, metrics: r.metrics, shownOn: `${screen.pagesOpen()} open page(s)` };
    },

    cfdCheck: async ({ design, changes, mesh }) => {
      if (!cfd) throw bad('CFD is not available on this server.');
      return cfd.submit(applyChanges(await resolve(design), changes || []), mesh);
    },
    cfdStatus: async ({ id }) => {
      if (!cfd) throw bad('CFD is not available on this server.');
      const j = await cfd.get(id);
      const r = j.result, c = r?.cfd, num = (v, n) => (Number.isFinite(v) ? +v.toFixed(n) : null);
      // the channel check's (temperatures, laminar CHT) or an open sink's (the flow in its duct, k-ω SST)
      return { ...j, design: undefined, result: r && {
        kind: r.kind || 'channel',
        rows: r.rows.map((x) => ({ label: x.label, unit: x.unit, tier1: num(x.tier1, 4), cfd: num(x.cfd, 4), diffPct: num(x.diff * 100, 1) })),
        ...(r.effect ? { effect: { TpeakC: { solver: num(r.effect.Tpeak.solver, 2), cfd: num(r.effect.Tpeak.cfd, 2) }, dpPa: { solver: num(r.effect.dp.solver, 3), cfd: num(r.effect.dp.cfd, 3) } } } : {}),
        cfd: r.kind === 'duct'
          ? { cells: c.cells, minutes: num(c.minutes, 2), iterations: c.iterations, converged: c.converged, continuity: num(c.continuity, 5), drift: num(c.drift, 5) }
          : { cells: c.cells, minutes: num(c.minutes, 2), energyBalance: num(c.balance, 4), drift: c.drift },
        tier1: r.kind === 'duct' ? { ms: r.tier1.ms } : { ms: r.tier1.ms, Re: r.tier1.Re, regime: r.tier1.regime },
      } };
    },

    // A part of the user's page to look at (show_user), checked against the design on screen and sent to the open
    // pages; a page goes there when the user clicks. The section, if not given, is the one the rest implies.
    showUser: async ({ note, section, setting, slice, show, probes, time }) => {
      if (!screen.pagesOpen()) throw bad('No Thermal page is open to point at: ask the user to open http://localhost:3100.');
      const d = await resolve('current'), L = d.base.L, W = d.base.W, Z = +(d.base.t + d.fin.H).toFixed(3);
      if (setting !== undefined) {
        const rows = tweakable(d).map((t) => t[0]);
        if (!rows.includes(setting)) throw bad(`setting: ${setting} isn't a row of the sensitivity table for the design on screen; its rows are ${rows.join(', ')}.`);
      }
      const span = slice && { x: L, y: W, z: Z }[slice.axis];
      if (slice?.at !== undefined && !(slice.at >= 0 && slice.at <= span)) throw bad(`slice.at: 0–${span} mm along ${slice.axis}.`);
      (probes || []).forEach(([x, y, z], n) => {
        if (!(x >= 0 && x <= L && y >= 0 && y <= W && z >= 0 && z <= Z)) throw bad(`probes[${n}]: [${x}, ${y}, ${z}] is outside the sink (x 0–${L}, y 0–${W}, z 0–${Z} mm).`);
      });
      const fieldView = slice !== undefined || show !== undefined || probes?.length > 0;
      const at = section ?? (setting !== undefined ? 'sensitivity' : fieldView ? 'temperature' : time !== undefined ? 'warm-up' : null);
      if (!at) throw bad('Say what to show: a section, a setting, a slice, probes or a time.');
      if ((at === 'warm-up' || time !== undefined) && d.load.kind === 'steady') throw bad('The design on screen has no transient run: its load is steady.');
      const p = screen.point({ note, section: at, setting, slice, show, probes, time });
      return { id: p.id, section: at, shownOn: `${screen.pagesOpen()} open page(s)` };
    },

    checkProposal: async ({ id }) => {
      const p = await screen.proposal(id);
      if (!p) throw bad('No such proposal.');
      return { id: p.id, name: p.name, status: p.status, answeredAt: p.answeredAt || null };
    },
  };

  // Every handler, with a "saved:<name>" design in its arguments read from the library first. In a list of designs
  // one that can't be read is left as it is, so the list's other designs
  // still solve and that one reports its own error.
  const saved = (x) => typeof x?.design === 'string' && x.design.startsWith('saved:');
  const settle = async (a) => {
    if (!a || typeof a !== 'object') return a;
    const out = saved(a) ? { ...a, design: await library.named(a.design.slice(6).trim()) } : a;
    if (!Array.isArray(out.designs)) return out;
    return { ...out, designs: await Promise.all(out.designs.map(async (x) => { try { return saved(x) ? { ...x, design: await library.named(x.design.slice(6).trim()) } : x; } catch { return x; } })) };
  };
  return Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, async (a) => fn(await settle(a))]));
}

// The Heat sink page's optimization (features/thermal/ThermalOptimize): the same optimizer and queue as the MCP tools'
// optimize_design, over HTTP. POST / starts one (optimize_design's arguments, design a design object) and answers at
// once with its id; GET /:id?wait=s waits up to s seconds (at most 10) for it to finish; POST /:id/cancel stops it,
// keeping the best so far. A mistake in the problem is a 400 with what is wrong.
export function optimizeRouter(h) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));
  const answer = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) {
      if (!e.expose) console.error(e);
      res.status(e.expose ? 400 : 500).json({ error: e.expose ? e.message : `Server error: ${e.message}` });
    }
  };
  r.post('/', answer((req) => h.optimize({ ...req.body, wait: 0 })));
  r.get('/:id', answer((req) => h.optimizationStatus({ id: req.params.id, wait: Math.max(0, Math.min(10, Number(req.query.wait) || 0)) })));
  r.post('/:id/cancel', answer((req) => h.cancelOptimization({ id: req.params.id })));
  return r;
}
