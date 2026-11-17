# Optimization: a cost, limits and a search over the solver

An MCP client states a problem (which settings may change and how far, what to minimize, which limits to keep) and
the server solves it with the page's own solver: `optimize_design` for one best design, `pareto_front` for the
trade-off between two quantities or three. The cost and the limits can read the steady metrics, the transient run
(the peak under a pulse or a cycle) and the settings. Before this an agent searched by hand with `evaluate_designs`.

On the default sink, the least thermal resistance over fin count and thickness under a 30 Pa pressure drop takes 65
solves and 4.3 s at two solves at a time, and is the design that solving all 528 lattice points finds (§7). The
answer comes with what the solver's ±5–25% does to it: which limits hold only at the solver's own value, whether the
gain is real, and which other designs are as good.

**Two tiers, one order.** Every optimization in the app comes back in one order, Deb's rules (`better` in
`server/optimizer.js`): a candidate that meets every limit ranks by its cost, one that doesn't by how far it falls
short. A heat sink takes 0.03–0.3 s a solve and has continuous settings, so it is *searched*, as this document
describes. A beam or a joint solves in microseconds over a short catalog (56 rolled sections; the single changes a
designer can make to a joint), so it is *ranked whole*: `rank` in `src/lib/optimize/rank.js` solves every candidate,
splits those that pass from those that don't and orders each side, in the browser (the Beam and Fasteners pages'
optimization, shown by `src/components/calc/Ranking.jsx`) and on the server (`optimize_beam`) alike. The best that
passes a whole catalog is the best there is, so a ranking has no budget, no convergence and no ties to report.

On the local server, the Heat sink page runs this search too. Its Optimization section poses a problem
(`src/lib/thermal/optimize.js`: a goal, the settings to change from half to double, limits on the rest) and sends it
to `POST /api/optimize` (`optimizeRouter` in `server/study.js`), which runs it on the same optimizer and in the same
queue as `optimize_design`; `GET /api/optimize/:id?wait=s` reads the job, `POST /api/optimize/:id/cancel` stops it.
Its answer (the best, its ties, the start) is shown by the same ranking component as the catalogs'.

Code: `server/optimizer.js` (the search, nothing of heat sinks in it), `server/expr.js` (expressions),
`server/optimize.js` (the problem, the jobs, the report), `lane` in `server/pool.js` (the load cap), the tools in
`server/mcp.js`, the run's quantities in `server/report.js`. Tests: `test/optimizer.test.js`,
`test/optimize.test.js`; `node validation/optimize-check.js [steady] [transient] [three]`.

## 1. The problem

Minimize (or maximize) a cost f(x) subject to limits g<sub>i</sub>(x) ≤ 0, where x is a handful of settings, each on
its own lattice inside its bounds. A candidate x is the starting design (`design` with `changes`) with the variables'
values applied as changes; f and g read the report's metrics (one steady solve, 0.03–0.1 s on the coarse grid), the
transient run's numbers when the problem names one (§3; each solve then runs the transient too) and the design's own
settings.

There are three kinds of limit, and they cost differently:

| Limit | Example | How it is checked |
|---|---|---|
| A variable's bounds and steps | fin.N 10–40, fin.t in 0.1 mm steps | By construction: only lattice points are ever tried |
| On settings alone | `fin.N * fin.t ≤ 60` | Before solving; a candidate outside it costs nothing |
| What the solver refuses (`checkDesign`) | Fins or pins closer than 0.2 mm, a strip longer than the base, a source off the base, no heat | Before solving; not a candidate (there is no measure of how far out it is) |
| On metrics, steady or of the run | `dp ≤ 30`, `margin ≥ 5`, `mass ≤ 150`, `run.peak ≤ 85` | From the solve |

So "the fins must fit the base" needs no constraint: `checkDesign` already refuses fins that touch. A constraint
between variables is only needed for something it doesn't know, such as a minimum gap a process can cut
(`base.W / fin.N - fin.t ≥ 1.5`).

## 2. Variables

Up to 8. Bounds default to the setting's own limits (`NUMBERS`); those are wide (fin.N 2–120), so a problem should
narrow them to what can be built.

| Kind | Given as | Lattice |
|---|---|---|
| Whole number (fin.N, fin.nx, fin.ny) | `{ path, min?, max?, step? }` | Ones, or `step` |
| Stepped size | `{ path, min, max, step }` | min + whole steps (max rounds down onto it) |
| Continuous | `{ path, min, max }` | A round step (1, 2 or 5 × 10ⁿ) at or under 1/200 of the range: 0.005 mm for a 0.5–2 mm fin |
| List of sizes | `{ path, values: [0.8, 1, 1.2, 1.5] }` | The list in order (it is searched as an ordered variable) |
| Choice (fin.type, material, coolant.fluid, fin.layout, …) | `{ path, values? }` | Its options, unordered; default all of them |

Any number setting or `sources.<i>.P/x/y/l/w` can be a variable; `solver.res` cannot (the search runs on its own
grid), and the load's settings (`load.kind`, `load.tOn`, `load.period`, `load.duty`, `load.idle`, `load.tEnd`,
`load.auto`) only when the problem names a transient quantity, since a steady solve ignores them. The search starts
from each variable's value in the starting design, moved inside its bounds.

Choices are applied before numbers, `fin.type` first, as `applyChanges` needs. A fin type other than the design's
comes at its default sizes; the number variables then set the sizes they name. A size the type doesn't have (a fin
count on pins) is left off, so those lattice points are one design, solved once, and it is left out of the reported
values; a limit that reads such a setting doesn't apply to that design and is reported so. The same goes for a load
setting its kind of load doesn't use (a period, on a pulse).

## 3. Quantities, the objective, the constraints

A **quantity** is a metric id (`Rth`, `Tpeak`, `margin`, `dp`, `mass`, … from `METRICS`), one of the transient
run's numbers (below), a number setting's path, or arithmetic on them: `+ - * / ^`, parentheses, and `min max abs
sqrt exp log log10 pow`. `server/expr.js` parses it by hand into closures (at most 200 characters; a name is only
ever looked up among the metrics and settings); nothing reaches `eval` or `Function`.

**The transient run.** The report's `run` block (what `evaluate_design` returns with `transient: true`) under the
names in `RUN_METRICS` (`server/report.js`; `describe_model` lists them as `runMetrics`):

| Quantity | |
|---|---|
| `run.peak`, `run.atTime` | The hottest the hottest source gets during the run of the design's load, from cold, and when |
| `run.end.Tpeak`, `run.end.baseMean`, `run.end.finTip`, `run.end.coolantOut` | Temperatures at the end of the run |
| `run.tau63` | Time to 63% of the steady rise (a step load only) |
| `run.length` | The run's length: six time constants for a step, the on time and five for a pulse, five and three periods for a cycle; or `load.tEnd` when `load.auto` is false |

They mix freely with the rest: `{ "minimize": "mass" }` under `[{ "quantity": "run.peak", "max": 85 }, { "quantity":
"dp", "max": 30 }]`, or `"limit - run.peak"`. Naming any of them makes every solve of the problem run the transient;
a problem that names none never does. The load is the design's: set `load.kind` (step, pulse or cycle) and its
settings in `changes`, or make them variables (the longest pulse a sink can take is `{ "maximize": "load.tOn" }`
under `run.peak ≤ 85`). A steady load, or `run.tau63` on anything but a step, is refused when the problem is posed.

**Objective**, one of:

```json
{ "minimize": "Rth" }
{ "maximize": "margin" }
{ "minimize": "Rth * mass" }
{ "minimize": [{ "quantity": "Rth", "weight": 1 }, { "quantity": "mass", "weight": 0.3 }] }
```

A weighted sum is Σ weight × quantity / scale. The scale defaults to the quantity's value at the starting design, so
every term starts at 1 and the weights say how much a 1% change in each is worth; a term can bring its own `scale`.
A negative weight rewards more of a quantity. (The starting design must then solve, or each term needs a scale.)

**Constraints**: `[{ "quantity": "dp", "max": 30 }, { "quantity": "margin", "min": 5 }]`, each with `max`, `min` or
both.

`robust: true` holds every limit at the bad end of the solver's expected error for that design instead of at its own
value (§6).

## 4. The search, and why this one

What the problem asks of a method:

- No derivatives: the cost steps where a correlation changes regime or leaves its calibrated range, and fin counts
  are whole numbers.
- Whole-number, stepped and unordered variables together with continuous ones.
- Limits known only from the solve, usually active at the optimum (the best sink sits on its pressure limit) and
  oblique to the variables; and regions that can't be solved at all.
- Few solves at a time. The run is capped at two in flight (§5), so a method that wants a population of 20–100
  evaluated together gains nothing from it.
- Repeatable.

**Chosen: a mixed-variable pattern search on the lattice** (generalized pattern search / MADS: Torczon 1997; Audet &
Dennis 2001 for categories and 2006 for MADS; Abramson et al. 2009 for the orthogonal directions), with a
space-filling sample before it, a model-guided step inside it as NOMAD has, and several starts.

1. **Small lattices are enumerated.** If the lattice has no more points than the budget, every point is solved: the
   answer is then the global optimum on the lattice, and the result says so.
2. **Sample.** The start, then a Latin hypercube on the lattice (4 per variable plus 4, at least 8, more with
   categories, at most 30% of the budget). Points the solver refuses cost nothing, so it draws again until enough
   were solved.
3. **Local search** from the best point, with a poll frame that starts at a quarter of each variable's range:
   - *Model step.* Least-squares quadratics (planes with too few points) of the cost and of each limit through the
     points already solved within three frames; the lattice points within two frames that the models rank best are
     tried first, one batch. This is what follows a curved or oblique limit cheaply.
   - *Repeat* the last successful move.
   - *Poll* one orthogonal set of directions: ± each variable, alternating with ± the columns of a random
     Householder reflection (so the directions differ from poll to poll and a limit oblique to the variables can be
     followed), each rounded onto the lattice.
   - *Categories:* every other option of each choice, the numbers held.
   - Polling is opportunistic (a batch at a time; the first batch with a better point is taken). On failure the
     frame halves. At one lattice step every adjoining lattice point is tried (all 3ⁿ − 1 up to three variables,
     every pair of variables moved together beyond); if none is better the point is a local optimum.
4. **More starts** (5 in all by default) from the best sampled points outside the basins already searched (another
   category, or a tenth of the range away). A whole-number lattice under a limit has local optima along the limit;
   on such problems three starts found the brute-force optimum 58 times in 60 and five 60 in 60.

Points are compared by Deb's rules: a point that meets the limits beats one that doesn't; two that do compare on
cost; two that don't, on the sum of squared relative excess. So a start outside the limits first walks inside. The
models only suggest where to look; what is accepted is decided by solved points alone, so a step in the function
costs a wasted guess and no more.

**"Converged" means** no adjoining lattice point is better, from every start. It is a local statement. The sample
and the starts make a better basin elsewhere unlikely and `evaluations.startsEndingAtBest` says how many starts
agree, but only the enumeration of step 1 proves a global optimum.

Why not the others:

| Method | Why not here |
|---|---|
| Nelder–Mead | No convergence guarantee even on smooth functions; no natural treatment of whole numbers, categories or limits (the simplex collapses onto a limit) |
| CMA-ES | Built for 10–100 continuous, ill-conditioned variables; needs a population each generation and hundreds to thousands of solves; integers and categories are add-ons |
| Differential evolution | Robust and simple, but 10 × variables per generation for 50+ generations: thousands of solves where this takes 60–130, with the machine capped at two at a time |
| Bayesian / surrogate optimization | For solves that take minutes. At 0.05 s a solve the model fitting would cost more than it saves; the quadratic step above is the part worth having |
| Gradient methods (SQP) | Finite differences across regime switches and whole numbers |

**Pareto fronts** use the ε-constraint method on the same search: the best of each quantity alone gives the front's
ends, then the first is optimized with the second held under each of a few values between them (evenly, or by equal
ratios when the second spans more than 4×), each starting from the last. Unlike a sweep of weights it reaches points
on a non-convex front, each point is an ordinary constrained optimum with the same checks, and the problems share
their solved designs.

**Three quantities** (`against` a list of two) use the same method on a grid, after AUGMECON (Mavrotas 2009):

1. The best of each quantity alone (three searches) gives each one's range: its best, and its worst among those
   three designs.
2. The first quantity is optimized with the second and the third each held under a level of its range: n levels
   each (`points`, default 4; evenly spaced, or by equal ratios over more than 4×), the last being no limit, so up
   to n² cells. A thousandth of the other two quantities (each over its range) is added to the cost, so a design is
   never kept when another has the same first quantity and is better on the others.
3. Cells are taken from loose to tight. A cell whose limits the looser cell's optimum already meets has the same
   optimum and is skipped; a cell with no design skips every tighter one. Of 16 cells, 5–9 were skipped in the
   checks of §7.
4. Every design any search solves goes into one pool, and the searches share their solves. Each cell's search starts
   from the best design the pool already holds for it (and takes two starts, not five), and each cell's point is
   the best in the pool for it when all are done. So a point is never a design that another cell's search had
   already beaten.
5. The points (one of each design) are solved again on the confirming grid, and the ones no other point beats on all
   three are the front.

The result is a sample of the surface, not all of it: a dozen points in order of the first quantity, the ones
another beats (`dominated`, with which), each quantity's and each variable's range across the front, and how many
of all the designs solved are beaten by no other. An evolutionary method (NSGA-II) would return the whole surface,
at a population of 50–100 for 50+ generations; at two solves at a time this is the cheaper way to a front an agent
can read out.

## 5. Budgets, stopping and load

| | Default | Limit |
|---|---|---|
| `budget`: solves in the search (repeats and refused candidates don't count) | 150 per variable | 2000 |
| `starts` | 5 | 8 |
| `concurrency`: solves in flight | **2** | **4** |
| `seconds`: time limit for the run | 300; 600 when it solves transients | 900 |
| `grid` / `confirm` | coarse / normal | fine; `confirm: "none"` |
| `seed` | 1 (the same seed repeats the run exactly) | |

A run stops when every start has converged, at the budget, at the time limit, or when cancelled; the last three
return the best found and say it is not converged.

**What a transient costs.** Measured on the default 100 × 100 mm sink, one solve at a time:

| | Coarse grid | Normal grid |
|---|---|---|
| Steady only | 0.035–0.10 s | 0.11–0.25 s |
| With a step's run | 0.23 s (×2.2) | 1.1 s (×4.5) |
| With a pulse's run | 0.11–0.26 s (×2.2–4.4) | 0.42–1.3 s (×2.2–5.5) |
| With a cycle's run (400–900 steps) | 0.39–0.58 s (×7–10) | 2.2–3.2 s (×9–13) |

So a problem that names a `run.*` quantity keeps the same budget in solves (the search needs as many) but takes
2–10× the time: 8–16 s for the two-variable pulse problems of §7 where the steady ones took 2–4 s. Its time limit
defaults to 600 s instead of 300, the call's `wait` stays at 20 s (so it usually returns an id to poll), and the
confirming solves on the normal grid cost 1–3 s each. Transients are solved only when asked for.

**Load.** A search is hundreds of solves and none of it is urgent, so it must not warm the laptop. The solver pool
keeps its 8 threads for the other tools; the optimizer takes a *lane* through it (`lane(n)` in `server/pool.js`): at
most `concurrency` of its solves in flight, the rest waiting. Runs are queued one at a time, so two agents can't add
up. Measured: a run holds the server process at 190–215% CPU (two of ten cores). Raising `concurrency` to 4 roughly
halves the wall time and doubles the load; the tool tells agents not to unless the user asks.

**A call or a job.** Every run is a job. `optimize_design` and `pareto_front` wait up to `wait` seconds (default 20,
at most 50) and return the result if it is done, which a problem of two or three variables is (2–5 s); otherwise
`{ id, status: "running", progress }`. `check_optimization { id, wait? }` reads it (phase, solves so far, the best
so far) and can wait; `cancel_optimization { id }` stops it and returns the best found, confirmed. Every job, its
request and its result are kept in Postgres (`server/store.js`, the newest 200 jobs per user). A finished run can
be read after a restart. Local startup marks unfinished jobs as failed.

## 6. What the solver's error does to the answer

The solver is ±5% on thermal resistance inside its calibrated range, ±10–25% outside it, and ±15–30% on pressure
drop (each result's `trust.expected`). An optimizer pushes the design against its limits and reports a best to five
digits; neither means anything finer than that error. The report therefore says:

- **The range of every quantity.** Each solved design is also read at the four ends of its own expected error:
  thermal resistance low and high (with it Rsink, and Tpeak and margin through the rise over the inlet), pressure
  drop low and high (with it pumping power). Mass, area and settings carry no error. A quantity's range is its
  least and greatest over those ends, which is exact for anything monotonic in them.
- **Limits.** For each: its value, `slack` (and `slackPct`), `active` (within 2% of the limit, or an adjoining design
  with a better cost was turned away by it), `betterDesignsItTurnedAway`, `withExpectedError` (the range) and
  `holdsWithExpectedError`. A limit that holds only at the solver's own value gets a note. With `robust: true` the
  search holds each limit at the bad end of the range instead; on the example of §7 that moves the optimum from 36
  fins of 0.6 mm (29.7 Pa, up to 34.1 Pa at +15%) to 36 of 0.5 mm (25.9 Pa, up to 29.8) for 4% more resistance.
- **The gain.** `improvement` compares the winner with the starting design, both on the confirming grid. If the
  change is inside the objective's expected error at the winner (at least 1%, the grids' own difference), `tie` is
  true, the verdict says so and a note tells the agent not to report a gain.
- **Ties.** Every design the search solved that meets the limits and costs within that error of the winner:
  how many, the range of each variable across them, and up to five that differ most. The winner is one of these in
  any honest reading; the others may be lighter, quieter or easier to make. (Only designs the search visited: the
  flat region is at least this wide.)
- **The winner's trust block** in full, and a note when it carries flags.
- **Transient quantities** (`transient` in the result, and `best.run`). What the run is: from cold (everything at the
  coolant inlet temperature) under the design's load, with the flow and the heat transfer coefficients held at their
  steady values; BDF2 on at least 400 steps, ten or more to each on or off phase; a cycle runs five time constants
  and three periods, so its last peaks are within about 1% of the settled ones. How accurate, in the solver's own
  words and no others (docs/thermal-solver.md §5.4): thermal masses are known to a few percent, time constants
  carry the steady thermal resistance's error plus about 5%, and a response quicker than the base's own diffusion
  time (a fraction of a second) depends on the interface and the package more than on the sink. From those: the
  ranges put the whole steady thermal-resistance band on each run temperature's rise over the inlet (`run.peak`,
  `run.end.Tpeak`, the base and the fin tips), and that band plus 5% on `run.tau63`. For a peak that is the settled
  temperature (a step, a long pulse) that is its error. For a peak reached well inside the time constant it is an
  upper bound: such a peak is set mostly by the thermal mass and is nearer the few percent. No narrower band is
  claimed because the solver states none. `best.metrics` and `best.status` stay the steady state at full power, which
  a pulsed design may well exceed: in §7's example the steady state is 132 °C and the pulse peaks at 70 °C.

The rule is deliberately blunt. The solver's error is largely shared between similar designs (two plate sinks a fin
apart are ranked better than ±5% suggests) and largely independent between fin types; the report doesn't try to
tell these apart and treats every difference inside the error as a tie.

**Coarse, then normal.** The search runs on the coarse grid (about 3× faster, within ~1% on Rth; pressure drop
doesn't depend on the grid). The winner and the start are then solved on the normal grid (two solves), and those
numbers are the ones reported (`best.grid`, with `best.onSearchGrid` for the coarse cost). If the winner breaks a
limit on the normal grid that it met on the coarse one (a temperature limit it sat on), a short search on the normal
grid carries on from it (at most 8 + 6 per variable solves) and the result notes it.

## 7. Checks

**Analytic (`test/optimizer.test.js`, no solver).**

| Problem | Known optimum | Result |
|---|---|---|
| Rosenbrock, 2 variables on a 0.001 lattice, from (−1.2, 1) | (1, 1) | Exact from 10 of 10 seeds; first within 10⁻⁴ after 107–357 evaluations |
| (x − 2)² + (y − 2)², x + y ≤ 2, from outside the limit | (1, 1), cost 2 | Within 0.001; reached in 30–55 evaluations |
| −x − 2y on the unit disc | (1, 2)/√5 | Within 0.02 in x and y; 44–63 evaluations |
| Continuous + whole number + list + category | by construction | Exact |
| Whole-number lattice (56 × 26) under a saw-toothed limit, with local optima | brute force | Exact from 40 of 40 seeds, 125 evaluations on average against 1456 points |
| The same in three variables, two limits (56 × 26 × 21) | brute force | Exact from 40 of 40 seeds, 220 evaluations against 30 576 points |

(The seed counts are from one-off runs of 10 and 40 seeds; the tests keep the first few.) Also tested: the budget
and the batch size are never exceeded, no point is evaluated twice, a seed repeats, a cancel stops within a batch,
and the expression parser refuses everything that isn't arithmetic.

**The solver, against brute force** (`node validation/optimize-check.js`; every lattice point solved on the coarse
grid, then the optimizer from seeds 1–6; two solves at a time):

| Problem | Lattice | Brute-force optimum | Optimizer |
|---|---|---|---|
| Plate fins, least Rth over fin.N 8–40, fin.t 0.5–2 by 0.1; dp ≤ 15 Pa | 528 points, 18 s | N 26, t 0.5: 0.3622 K/W at 14.6 Pa | The same, 6 of 6 seeds, 76–89 solves, 2.9–3.3 s |
| … dp ≤ 30 Pa | | N 36, t 0.6: 0.2749 K/W at 29.7 Pa | The same, 6 of 6, 64–83 solves, 3.4–4.4 s |
| … dp ≤ 60 Pa | | N 39, t 0.9: 0.2373 K/W at 57.1 Pa | The same, 6 of 6, 61–74 solves, 3.7–4.1 s |
| Staggered pins, least mass over fin.D 2–6 by 0.5, fin.nx 6–16, fin.ny 6–16; Tpeak ≤ 42 °C | 1089 points, 18 s | D 2.5, 16 × 16: 277.0 g | The same, 6 of 6, 88–104 solves, 2.5–3.2 s |
| … Tpeak ≤ 46 °C | | D 2, 12 × 16: 217.2 g | The same, 6 of 6, 90–128 solves, 2.4–3.2 s |
| … Tpeak ≤ 50 °C | | D 2, 7 × 16: 194.4 g | The same, 6 of 6, 73–95 solves, 1.5–2.0 s |

36 runs, 36 the brute-force optimum, in 7–17% of its solves. At dp ≤ 30 the runner-up (38 fins of 0.5 mm) is 0.2%
behind the winner: the report lists it among nine ties within ±5%.

`pareto_front` for Rth against dp (dp ≤ 100 Pa, 7 points) took 330 solves and 15.9 s; all 7 points are on the
lattice's own front (74 non-dominated points of 528), from 8 fins of 0.5 mm (0.910 K/W, 3.6 Pa) to 39 of 1.2 mm
(0.220 K/W, 99.8 Pa), and the last step (−7.5% for 75% more pressure drop) is marked a tie with the one before.

**The transient, against brute force** (`node validation/optimize-check.js transient`). The default sink with 150 W
for 60 s (a pulse; the designs it picks would be over 110 °C at steady state), over fin count 8–36 and base thickness 3–14 mm:
348 lattice points, each solved with its run, 53 s (0.27 s a solve). Seeds 1–3:

| Problem | Brute-force optimum | Optimizer |
|---|---|---|
| Least mass, run.peak ≤ 60 °C | N 15, base 10 mm: 440.1 g, peak 59.8 °C | The same, 3 of 3 seeds, 68–83 solves, 10.6–13.2 s |
| … run.peak ≤ 70 °C | N 9, base 8 mm: 318.1 g, peak 69.9 °C (132 °C at steady state) | The same, 3 of 3, 59–68 solves, 8.2–10.3 s |
| … run.peak ≤ 80 °C | N 11, base 5 mm: 259.7 g, peak 79.9 °C | The same, 3 of 3, 56–61 solves, 8.1–9.2 s |
| Least run.peak, mass ≤ 350 g | N 9, base 9 mm: 66.8 °C | The same, 3 of 3, 64–71 solves, 9.0–10.8 s |
| … mass ≤ 450 g | N 11, base 12 mm: 59.0 °C | The same from 2 of 3; the third ended at the runner-up (N 13, base 11 mm: 59.3 °C, 0.5% higher), 68–87 solves, 9.7–16.1 s |

14 of 15, in 16–25% of the solves. The miss is a neighbouring local optimum along the mass limit, 0.3 °C behind.

**How often it misses.** The lattices above are kept as tables, so the search can be replayed on them without the
solver, from many seeds: 13 problems (six on the pulse lattice, four on the plate lattice, three on the pins), 40
seeds each. With the default five starts, 513 of 520 runs ended at the brute-force optimum; all seven misses were on
the pulse lattice (fin count against base thickness under a mass or a peak limit, which has local optima along the
limit), the worst 2.2% off in mass. With `starts: 8`, 519 of 520, for about 30% more solves.

**Three objectives, against brute force** (`node validation/optimize-check.js three`). Rth, dp and mass over fin
count 10–40, thickness 0.5–1.5 mm by 0.1 and height 20–50 mm by 10, with dp ≤ 100 Pa: 1364 lattice points, 50 s by
brute force; 258 of the 1297 that meet the limit are on the lattice's own front.

| Levels | Searches (cells skipped) | Solves | Time | Points | On the lattice's front | Dominated | Best of each alone |
|---|---|---|---|---|---|---|---|
| 3 | 10 (2 of 9) | 406 | 19.3 s | 9 | 9 | 0 | all three found |
| 4 | 14 (5 of 16) | 463 | 23.3 s | 13 | 13 | 0 | all three found |

Both span the lattice front's whole range in dp (4.25–99.0 Pa) and mass (189–794 g against 189–811) and from the
best Rth (0.194 K/W) to the lightest sink's 1.03. A third of the lattice's solves gives a sample of its front, every
point of it exact. With the confirming solves on the normal grid the 3-level run is 406 + 9 solves and 21 s.

A four-variable problem with continuous variables (least mass over fin.N, fin.t, fin.H, base.t with Tpeak ≤ 50,
dp ≤ 25 and fin.N × fin.t ≤ 40) reaches the same design from three seeds (172.9 g: 37 fins of 0.4 × 24 mm on a
2.85 mm base, at the temperature limit and 2% under the pressure limit) and converges in 330–407 solves, 24–29 s.

## 8. The MCP tools

These heat sink optimization tools are available on the local server.

| Tool | Arguments | Returns |
|---|---|---|
| `optimize_design` | `design?`, `changes?`, `variables`, `objective`, `constraints?`, `robust?`, `budget?`, `starts?`, `seed?`, `concurrency?`, `grid?`, `confirm?`, `seconds?`, `wait?` | The result below, or `{ id, status, progress }` |
| `pareto_front`, two objectives | The same, with `objective` and `against` each `{ minimize \| maximize: quantity }` and `points?` (3–9, default 5) | `{ problem, front: [{ values, changes, <first>, <second>, changeFromPreviousPct, tieWithPrevious, Tpeak, Rth, dp, mass, expected, flags }], evaluations, seconds, notes }` |
| `pareto_front`, three | `against` a list of two; `points?` is then the levels of each (2–6, default 4) | `{ problem, front: [{ values, changes, <first>, <second>, <third>, bestFor?, changeFromPreviousPct, tieWithPrevious, … }], dominated: [{ values, <the three>, dominatedBy }], ranges, evaluations, seconds, notes }` |
| `check_optimization` | `id`, `wait?` | The job: `queued` (with `ahead`), `running` (with `progress`), `done`, `cancelled`, `failed` (with `error`) |
| `cancel_optimization` | `id` | The job, stopped, with the best it had found |

`describe_model` carries the same syntax in its `optimization` block and the run's quantities as `runMetrics`, and
the server's instructions tell an agent
when to use these and how to report the result. A winner is shown to the user with the existing `propose_design`:
the same `design` and `best.changes`. No page work.

Request:

```json
{
  "design": "default",
  "variables": [{ "path": "fin.N", "min": 8, "max": 40 }, { "path": "fin.t", "min": 0.5, "max": 2, "step": 0.1 }],
  "objective": { "minimize": "Rth" },
  "constraints": [{ "quantity": "dp", "max": 30 }]
}
```

Response (the metrics, the trust block and the ties' examples shortened):

```json
{
  "id": "c5746194", "status": "done",
  "stopped": "converged: no adjoining lattice point is better, from every start",
  "problem": {
    "objective": "minimize Rth", "limits": ["dp ≤ 30"], "robust": false,
    "variables": [{ "path": "fin.N", "kind": "integer", "min": 8, "max": 40, "step": 1 },
                  { "path": "fin.t", "kind": "stepped", "min": 0.5, "max": 2, "step": 0.1 }]
  },
  "best": {
    "values": { "fin.N": 36, "fin.t": 0.6 },
    "changes": [{ "path": "fin.N", "value": 36 }, { "path": "fin.t", "value": 0.6 }],
    "objective": 0.27193, "meetsLimits": true, "grid": "normal", "onSearchGrid": 0.27494, "atBounds": [],
    "metrics": { "Tpeak": 41.316, "margin": 43.684, "Rth": 0.27193, "dp": 29.652, "mass": 366.12, "…": "…" },
    "status": "within the limit",
    "trust": { "expected": { "rth": "±5%", "dp": "±15%" }, "spread": { "RthLow": 0.27015, "RthHigh": 0.2738 },
               "closedForm": { "Rth": 0.28089, "inRange": true }, "flags": [], "…": "…" }
  },
  "limits": [{
    "limit": "dp ≤ 30", "value": 29.652, "slack": 0.348, "slackPct": 1.2, "met": true, "active": true,
    "betterDesignsItTurnedAway": 24, "withExpectedError": [25.204, 34.1], "holdsWithExpectedError": false
  }],
  "improvement": {
    "from": 0.3745, "to": 0.27193, "changePct": -27.4, "startMetLimits": true, "tie": false,
    "verdict": "Beyond ±5%, the solver's expected error on the objective here."
  },
  "ties": {
    "within": "±5%, the solver's expected error on the objective here", "count": 9,
    "ranges": { "fin.N": [30, 38], "fin.t": [0.5, 0.9] },
    "examples": [{ "values": { "fin.N": 30, "fin.t": 0.9 }, "objective": 0.28731, "Tpeak": 42.239, "Rth": 0.28731, "dp": 29.275, "mass": 417.15 }]
  },
  "start": { "values": { "fin.N": 20, "fin.t": 1.2 }, "objective": 0.3745, "meetsLimits": true },
  "history": [{ "solve": 1, "objective": 0.37777, "meetsLimits": true }, { "solve": 2, "objective": 0.3426, "meetsLimits": true },
              { "solve": 10, "objective": 0.28942, "meetsLimits": true }, { "solve": 15, "objective": 0.28269, "meetsLimits": true },
              { "solve": 16, "objective": 0.27494, "meetsLimits": true }],
  "evaluations": { "solves": 65, "budget": 300, "repeatsNotSolvedAgain": 0, "refusedBeforeSolving": 0, "confirming": 2,
                   "grid": "coarse", "starts": 5, "startsEndingAtBest": 3 },
  "seconds": 4.3, "concurrency": 2,
  "notes": [
    "dp ≤ 30 is met at the solver's own value (29.652) but not at the bad end of its expected error (34.1): if it must hold, set robust: true or tighten the limit.",
    "9 other designs solved in the search tie with the winner (±5%, the solver's expected error on the objective here): choose among them on something else (mass, pressure drop, what can be made)."
  ]
}
```

`history` lists each time the best improved, by the solve it came at (on the search grid; at most 40 entries).

A problem that names a `run.*` quantity also returns `best.run` (the report's run block: `load`, `length`, `steps`,
`peak`, `atTime`, `tau63`, `end`), a `runPeak` in each of the ties' examples, and `transient`, the paragraph of §6
on what the run is and how far to believe it. For example, the least mass that keeps a 150 W, 60 s pulse under 70 °C:

```json
{
  "design": "default",
  "changes": [{ "path": "load.kind", "value": "pulse" }, { "path": "load.tOn", "value": 60 }, { "path": "sources.0.P", "value": 150 }],
  "variables": [{ "path": "fin.N", "min": 8, "max": 40 }, { "path": "base.t", "min": 3, "max": 15, "step": 1 }],
  "objective": { "minimize": "mass" },
  "constraints": [{ "quantity": "run.peak", "max": 70 }, { "quantity": "dp", "max": 30 }]
}
```

gives (76 solves and 2 confirming, 13.5 s) 9 fins on an 8 mm base, 318 g, with

```json
"run": { "load": "pulse", "length": 900, "steps": 400, "peak": 69.604, "atTime": 58.5, "tau63": null,
         "end": { "Tpeak": 25.164, "baseMean": 25.161, "finTip": 25.158, "coolantOut": 25.023 } },
"limits": [{ "limit": "run.peak ≤ 70", "value": 69.604, "slack": 0.396, "slackPct": 0.6, "met": true, "active": true,
             "betterDesignsItTurnedAway": 14, "withExpectedError": [62.913, 76.295], "holdsWithExpectedError": false }, "…"]
```

**Three objectives.** Request:

```json
{
  "design": "default",
  "variables": [{ "path": "fin.N", "min": 10, "max": 40 }, { "path": "fin.t", "min": 0.5, "max": 1.5, "step": 0.1 },
                { "path": "fin.H", "min": 20, "max": 50, "step": 10 }],
  "objective": { "minimize": "Rth" },
  "against": [{ "minimize": "dp" }, { "minimize": "mass" }],
  "constraints": [{ "quantity": "dp", "max": 100 }],
  "points": 3
}
```

Response (five of the nine points left out):

```json
{
  "id": "d85fa8e2", "status": "done",
  "problem": { "objectives": ["minimize Rth", "minimize dp", "minimize mass"], "limits": ["dp ≤ 100"], "robust": false, "variables": ["…"] },
  "front": [
    { "values": { "fin.N": 39, "fin.t": 1.2, "fin.H": 50 }, "changes": ["…"], "Rth": 0.19235, "dp": 99.002, "mass": 793.8,
      "bestFor": ["Rth"], "Tpeak": 36.541, "expected": { "rth": "±10%", "dp": "±15%" }, "flags": 1 },
    { "values": { "fin.N": 40, "fin.t": 0.6, "fin.H": 50 }, "changes": ["…"], "Rth": 0.22875, "dp": 36.952, "mass": 486,
      "changeFromPreviousPct": 18.9, "tieWithPrevious": false, "Tpeak": 38.725, "expected": { "rth": "±10%", "dp": "±15%" }, "flags": 1 },
    { "values": { "fin.N": 36, "fin.t": 0.7, "fin.H": 50 }, "changes": ["…"], "Rth": 0.23485, "dp": 33.637, "mass": 502.2,
      "changeFromPreviousPct": 2.7, "tieWithPrevious": true, "Tpeak": 39.091, "expected": { "rth": "±10%", "dp": "±15%" }, "flags": 1 },
    "…",
    { "values": { "fin.N": 10, "fin.t": 0.5, "fin.H": 20 }, "changes": ["…"], "Rth": 1.0271, "dp": 5.1281, "mass": 189,
      "bestFor": ["mass"], "changeFromPreviousPct": 57.5, "tieWithPrevious": false, "Tpeak": 86.625, "expected": { "rth": "±15%", "dp": "±20%" }, "flags": 1 }
  ],
  "dominated": [],
  "ranges": { "Rth": [0.19235, 1.0271], "dp": [4.2508, 99.002], "mass": [189, 793.8],
              "variables": { "fin.N": [10, 40], "fin.t": [0.5, 1.2], "fin.H": [20, 50] } },
  "evaluations": { "solves": 406, "searches": 10, "cellsSkipped": 2, "budgetPerSearch": 450, "confirming": 9, "grid": "coarse", "confirmedOn": "normal" },
  "seconds": 21.2, "concurrency": 2,
  "notes": [
    "Where tieWithPrevious is true, the step along the front buys less than the solver's expected error: report those points as equals on the first quantity.",
    "The front is a sample of 9 points, in order of Rth; the searches solved 380 designs that meet the limits, and 177 of those are beaten by no other (on the coarse grid)."
  ]
}
```

The front is in order of the first quantity, best first. `bestFor` marks the best of each quantity alone;
`changeFromPreviousPct` and `tieWithPrevious` are on the first quantity, as with two objectives; an entry of
`dominated` is a point some search returned that `front[dominatedBy]` beats on all three (after confirming on the
normal grid, where the order of two close designs can change).

## 9. Limits

- **Local, not global**, unless the lattice was enumerated (§4). On the lattices checked by brute force it found
  the global optimum in 513 of 520 replayed runs and 50 of 51 live ones, the misses a neighbouring local optimum at
  most 2.2% off (§7); `starts: 8` closes most of that gap. A miss is inside every error band here, but it is a miss.
- **The transient is the page's run**: from cold, the flow and the heat transfer coefficients fixed at their steady
  values, a cycle's peak from a run of five time constants and three periods and not the settled periodic state.
  Its stated error is an upper bound (§6); the solver has no transient measurement to check it against. A limit on
  `run.peak` is usually active, so when the normal grid runs hotter than the coarse one the search carries on
  there, at 1–3 s a solve.
- **The error ranges are the stated bands, applied as two independent factors** (thermal resistance, pressure
  drop). With a fan or pump curve an error in pressure drop also moves the flow and so the temperatures; that
  coupling is not propagated. The bands are expected errors, not bounds.
- **Narrow curved valleys in four or more continuous variables are slow**: the four-variable Rosenbrock function
  gets within 0.06 of its optimum in every variable but takes 1900–2000 evaluations. Heat sink problems haven't
  looked like that (the four-variable sink of §7 took 330–407).
- **A fin type as a variable** brings that type's default sizes for whatever the other variables don't set, so a
  comparison across types is only as fair as the variables are complete; `compare_fin_types` has the same caveat.
- **Three objectives at most**, and with three the front is a sample (up to 3 + n² points), not the whole surface;
  the ranges of the second and third quantities come from the three single-quantity optima, so a part of the
  surface beyond those (worse on one than any of the three is) is cut off. More levels cost more searches: on a
  large lattice of four or more variables expect minutes.
- **No CFD in the loop.** `run_cfd_check` remains the way to confirm a finalist.
- **One run at a time.** A restart ends a running job; it then reads as failed (finished ones are kept).
