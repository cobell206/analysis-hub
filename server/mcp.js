// /mcp: the heat sink design tools for agents (Claude Code, any MCP client) over MCP's Streamable HTTP transport, as
// in the suspension project. Thin wrappers on server/study.js, so an agent gets the page's own solver and numbers;
// also the beam calculator's four (server/beam.js), the joint calculator's three (server/joint.js) and, locally, the
// five for stress in a STEP part (server/fea/tools.js).
// Stateless: each POST is one JSON-RPC exchange with a fresh server. Every tool reads, except propose_design, which
// puts a design in front of the user to load or dismiss (only their click changes their design), and show_user, which
// points them at a part of their page (it goes there when they click). Long work is a job
// with an id to poll: a CFD check, an FEA study, an optimization (server/optimize.js).
// Local calls use the loopback Host and Origin checks. Hosted calls use a token and the caller's own state.
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { studyHandlers } from './study.js';
import { beamHandlers } from './beam.js';
import { OBJECTIVES, SERIES } from '../src/lib/beam/optimize.js';
import { jointHandlers } from './joint.js';
import { localOnly } from './local.js';
import { FEA_INSTRUCTIONS, feaTools } from './fea/tools.js';

export const INSTRUCTIONS = `Heat sink design tools: a plate, offset strip or pin fin heat sink cooled by forced air or a liquid, solved by the same conjugate heat transfer model the Thermal page runs (0.05–0.3 s a design).

How to work:
- Start with describe_model: every setting (path, unit, limits), the choices, the metrics (unit, which way is better) and how accurate the solver is. Use its paths; don't invent settings.
- A design is "current" (what the user's Thermal page shows, or showed last), "default", "saved:<name>" (a heat sink saved in one of the user's projects: list_designs), or a design object (missing fields filled from the defaults). changes edit it in order: { path, value } or { path, by }. Setting fin.type gives that type's default sizes: set fin sizes after it. Sources are sources.<i>.P / x / y / l / w.
- evaluate_design for one design; evaluate_designs to try up to 64 at once in parallel (your search step); sweep_setting to see how every metric moves with one setting; compare_fin_types for every fin type on the same base and flow.
- sensitivity says which small change helps most: every setting the user tunes moved 10% either way, ranked by the gain in the hottest source (or any quantity), with what each costs in pressure drop and mass. Use it to tell the user where the leverage is, and to pick optimize_design's variables.
- evaluate_design also says where the field is hottest and coolest (extremes: the solid, the fins, the coolant, each point's part and position) and reads probes at points you give (x, y, z mm, describe_model's coordinates): steady, and through the run with transient.
- Read each result's trust block before claiming anything: expected error for that kind of sink, the spread between the model's alternatives, the closed-form check, and flags. Report a difference smaller than the expected error as a tie.
- Use grid "coarse" while searching (about 3× faster, within ~1%), then confirm the winner on "normal".
- For the best design under limits, pose it to optimize_design instead of searching by hand: variables (setting paths with bounds: narrow them to what can be built), an objective ({ minimize: "Rth" }, an expression, or a weighted sum) and constraints ([{ quantity: "dp", max: 30 }, { quantity: "margin", min: 5 }]); describe_model's optimization block has the syntax. It searches on coarse two solves at a time (slow on purpose: it leaves the user's machine cool; don't raise concurrency unless they ask), confirms on normal and returns the best design, the limits that are active, and its trust block. pareto_front gives the trade-off between two quantities (Rth against dp, or mass) or three (against: a list of two). A run that outlasts the call returns an id: check_optimization, cancel_optimization.
- The transient can be a goal or a limit: name run.peak (the hottest the source gets under the design's step, pulse or cycle load, from cold), run.atTime, run.end.Tpeak or run.tau63 in the objective or a constraint, alone or with steady metrics, and set the load in changes (load.kind, load.tOn, load.period, load.duty, load.idle) or vary it. Every solve then runs the transient (2–10× the time, so expect an id to poll), and the result's transient field says how far to believe a transient peak: quote it.
- Report an optimum as the result says: a gain inside the expected error is a tie (improvement.tie), the designs in ties are as good as the winner, a limit with holdsWithExpectedError false is met only at the solver's own value, and "converged" means no adjoining design is better, not a proven global best. best.changes with the same design goes to evaluate_design or propose_design.
- run_cfd_check sends a design to OpenFOAM (plate or strip fins, ducted or open; pins ducted; a ducted channel seconds to a minute, an open sink in its duct one to five minutes) and compares it with the solver; check_cfd reads it. Use it to confirm a finalist, not to search.
- To show the user a design, propose_design: their page shows it with your name and note, and they load or dismiss it; check_proposal says which. Tell them in the chat what it changes and what it gains, with numbers.
- Beams are a separate, exact calculator (the user's Beam page): describe_beam for its fields and units (metric only), evaluate_beam for one beam (reactions, largest moment, shear, deflection, bending and shear stress, the safety factor on yield; at: positions to read; diagram: points along it), sweep_beam for one size over a range (to find the depth that meets a deflection limit, say), and optimize_beam for the lightest (or stiffest for its mass, or most compact) rolled section that meets the beam's criteria: the Beam page's own ranking. A beam is "current" (the user's Beam page), "default" or a beam object; none of the heat sink tools apply to it. Read flags and unchecked before calling a beam safe: it is bending theory, not a design-code check.
- Bolted and pinned joints are a third calculator (the user's Fasteners page): describe_joint for the fields, thread sizes, bolt grades, materials and checks, evaluate_joint for one joint, sweep_joint for one setting over numbers or names (bolt.thread over sizes to pick a bolt, pin.d to pick a pin). A joint is "current" (the user's Fasteners page), "default" or a joint object with kind "bolt" or "pin". Every failure mode comes back as a check with its factor n and the factor it must have: quote the governing one, and say a joint is adequate only when ok is true. For bolts in a pattern under a load off its centre (a bracket), set bolt.pattern (on, the layout, where the load acts) and read each bolt's tension and shear in pattern. For "what torque": tighten by proof and read metrics.torque with the preload's range; for "is this engagement enough": fastening tapped, and read strip. Read flags and unchecked before calling a joint safe: fatigue and loss of preload are not checked, and it is not a design code.
- To point the user at something on their page (a setting's sensitivity curve, the temperature field sliced through a hot spot, probes on it, a moment of the transient), show_user with a note saying what to look at and why. Their page shows the note and goes there when they click Show me; it doesn't move until they do.`;

const HOSTED_INSTRUCTIONS = `This is the hosted service. The heat sink, Beam and Fasteners solvers run during each call.
Use describe_model, describe_beam and describe_joint for the design fields, units and solver limits. Pass "default",
a design object, or "current" for the signed-in user's last screen design. current_design reads their last Thermal
design. list_designs lists the heat sinks in their projects, which thermal tools accept as "saved:<name>".
Agents have read-only access to saved calculations. Page proposals and pointers, background heat sink optimization
and CFD are unavailable. optimize_beam ranks the standard beam sections during the call.`;

const json = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });
const fail = (e) => { if (!e.expose) console.error(e); return { isError: true, content: [{ type: 'text', text: e.expose ? e.message : `Server error: ${e.message}` }] }; };
const safe = (fn) => async (args) => { try { return json(await fn(args)); } catch (e) { return fail(e); } };

const design = z.union([z.enum(['current', 'default']), z.string().regex(/^saved:.+/), z.record(z.string(), z.any())]).optional()
  .describe('"current" (the user\'s screen, the default), "default", "saved:<name>" (list_designs), or a design object');
const change = z.object({
  path: z.string().describe('A setting path from describe_model, e.g. fin.N, coolant.U, sources.0.P'),
  value: z.any().optional().describe('The new value'),
  by: z.number().optional().describe('Or: add this to a number'),
});
const changes = z.array(change).optional().describe('Edits applied in order before solving');
const grid = z.enum(['coarse', 'normal', 'fine']).optional().describe('The grid; default the design\'s own (normal). Coarse to search, normal to confirm.');
const READ = { readOnlyHint: true, openWorldHint: false };

// An optimization problem (server/optimize.js; describe_model's optimization block says the same to an agent)
const quantity = z.string().min(1).max(200).describe('A metric id (Rth, Tpeak, margin, dp, mass, …), one of the transient run\'s numbers (run.peak, run.atTime, run.end.Tpeak, run.tau63, …: describe_model\'s runMetrics), a number setting\'s path, or arithmetic on them: "Rth * mass", "limit - run.peak", "fin.N * fin.t / base.W"');
const variables = z.array(z.object({
  path: z.string().describe('A setting path from describe_model: a number (fin.N, fin.t, fin.H, base.t, coolant.U, sources.0.x) or a choice (fin.type, material); the load\'s settings (load.tOn, load.duty, …) when a run.* quantity is named'),
  min: z.number().optional().describe('Lowest value; default the setting\'s own limit'),
  max: z.number().optional().describe('Highest value; default the setting\'s own limit'),
  step: z.number().positive().optional().describe('Keep to min + whole steps (stock sizes, e.g. 0.1 mm). Whole-number settings step by 1; a number without a step is resolved to about 1/200 of its range'),
  values: z.array(z.any()).optional().describe('Instead of min and max: the allowed numbers, or the options of a choice to try (default all of them)'),
})).min(1).max(8).describe('What the search may change, each within bounds. Narrow the bounds to what can be built.');
const goal = z.union([quantity, z.array(z.object({
  quantity, weight: z.number().optional().describe('Default 1; negative rewards more of it'),
  scale: z.number().optional().describe('Divides the term; default its value at the starting design'),
})).min(1).max(8)]);
const objective = z.object({ minimize: goal.optional(), maximize: goal.optional() })
  .describe('{ minimize: "Rth" } or { maximize: "margin" }; an expression, { minimize: "Rth * mass" }; or a weighted sum of normalized terms, { minimize: [{ quantity: "Rth", weight: 1 }, { quantity: "mass", weight: 0.3 }] }');
const constraints = z.array(z.object({
  quantity, max: z.number().optional().describe('quantity ≤ max'), min: z.number().optional().describe('quantity ≥ min'),
})).max(12).optional().describe('Limits a design must meet, e.g. [{ quantity: "dp", max: 30 }, { quantity: "margin", min: 5 }, { quantity: "mass", max: 150 }, { quantity: "run.peak", max: 85 }]. A limit on settings alone ("fin.N * fin.t") is checked without a solve.');
const goal1 = z.object({ minimize: quantity.optional(), maximize: quantity.optional() });
const searching = {
  robust: z.boolean().optional().describe('Hold each limit at the bad end of the solver\'s expected error for that design (±5–25% on thermal resistance, ±15–30% on pressure drop), not just at its own value. Default false: the result then says which limits hold either way.'),
  budget: z.number().int().min(8).max(2000).optional().describe('The most solves in the search; default 150 per variable'),
  starts: z.number().int().min(1).max(8).optional().describe('Local searches from different starting points, default 5'),
  seed: z.number().int().optional().describe('The sample\'s random seed, default 1: the same seed repeats the run exactly'),
  concurrency: z.number().int().min(1).max(4).optional().describe('Solves in flight, default 2 (at most 4). Low on purpose, to leave the machine cool: raise it only if the user asks for speed.'),
  grid: z.enum(['coarse', 'normal', 'fine']).optional().describe('The search\'s grid, default coarse'),
  confirm: z.enum(['normal', 'fine', 'none']).optional().describe('The grid the winner is solved again on, default normal'),
  seconds: z.number().min(5).max(900).optional().describe('Time limit for the run, default 300 (600 when a run.* quantity is named): it then returns the best so far'),
  wait: z.number().min(0).max(50).optional().describe('How long this call waits for the result, default 20 s; a longer run returns its id for check_optimization'),
};

export function mcpServer(screen, h = studyHandlers(screen), cfd = null, b = beamHandlers(screen), j = jointHandlers(screen), fea = null) {
  return toolServer(h, b, j, { cfd, fea });
}

function toolServer(h, b, j, { cfd = null, fea = null, hosted = false } = {}) {
  const instructions = hosted ? HOSTED_INSTRUCTIONS : fea ? `${INSTRUCTIONS}\n${FEA_INSTRUCTIONS}` : INSTRUCTIONS;
  const server = new McpServer({ name: 'analysis-hub', version: '0.1.0' }, { instructions });
  const localTool = (...args) => { if (!hosted) server.registerTool(...args); };
  server.registerTool('describe_model', {
    title: 'Describe the heat sink model',
    description: 'Every setting an agent may change (path, unit, limits), the choices (fin types, materials, coolants, flow and duct options), the metrics returned and which way is better, and the solver\'s method and accuracy.',
    inputSchema: {}, annotations: READ,
  }, safe(() => h.describe()));
  server.registerTool('evaluate_design', {
    title: 'Evaluate a heat sink',
    description: 'Solves one design (with optional changes): the hottest source and its margin to the limit, thermal resistance, pressure drop, flow, h, fin efficiency, mass and the rest, with a trust block (expected error, the model\'s spread, the closed-form check, flags). extremes: the hottest and coolest points of the solid, the fins and the coolant, each with its part and position (mm). probes: the temperature at each point asked for, in the solver\'s cell nearest it (cell, offset). transient adds the warm-up run for the design\'s load (step, pulse or cycle): its peak, when, and the 63% time, and each probe\'s peak, when and end value (read from the run\'s ~120 saved moments, so a short pulse\'s peak can fall between them).',
    inputSchema: {
      design, changes, grid, transient: z.boolean().optional().describe('Also run the transient (0.3–2 s more)'),
      probes: z.array(z.object({
        at: z.array(z.number()).length(3).describe('[x, y, z] mm: x along the flow from the inlet edge, y across, z up from the base underside'),
        part: z.enum(['base', 'fin', 'coolant', 'source']).optional().describe('Read the nearest cell of this part; default the part the point is in (a point outside the sink needs one). source: the source surface nearest the point'),
        label: z.string().max(40).optional(),
      })).max(16).optional().describe('Points to read the temperature at, up to 16'),
    }, annotations: READ,
  }, safe((a) => h.evaluate(a)));
  server.registerTool('evaluate_designs', {
    title: 'Evaluate many heat sinks at once',
    description: 'Solves up to 64 designs in parallel on the solver threads: each { label?, design?, changes? }. Returns each one\'s report (or its error) in order. The step of a search: propose candidates, evaluate them together, keep the best.',
    inputSchema: {
      designs: z.array(z.object({ label: z.string().optional(), design, changes })).min(1).max(64),
      grid,
    }, annotations: READ,
  }, safe((a) => h.evaluateMany(a)));
  server.registerTool('sweep_setting', {
    title: 'Sweep one setting',
    description: 'Solves the design at each value of one setting (values, or from/to/steps, at most 41; neither: from half to double the design\'s value, the curve the user\'s page draws for a sensitivity row) and returns every metric at each, to read a trade-off (e.g. fin.N against Rth and dp) or where a setting\'s gains fade.',
    inputSchema: {
      design, changes, grid,
      path: z.string().describe('The setting to sweep (describe_model settings)'),
      values: z.array(z.any()).optional(), from: z.number().optional(), to: z.number().optional(), steps: z.number().int().optional(),
    }, annotations: READ,
  }, safe((a) => h.sweep(a)));
  server.registerTool('sensitivity', {
    title: 'Which small change helps most',
    description: 'Moves each setting a step either way (default 10% of its value; whole numbers at least 1), the rest held, solves both sides (coarse grid by default, all at once on the solver threads) and ranks the settings by how much the better side improves the objective (default: lower Tpeak, the hottest source). Each setting: its value; lower and higher (the moved value and the change in every quantity, or why that side can\'t be solved: a limit, fins that touch); perUnit (the slope of each quantity per unit of the setting, across both sides); verdict (better: a side helps, with better "higher" or "lower" and its gain; best: neither side helps, so it is at its best here; blocked: the side that might help can\'t be solved). With no variables it moves what the user tunes for this design: fin sizes for its fin type, the base, the interface, the flow as it is set (velocity, volume, fan or pump curve) and an open duct\'s clearances.',
    inputSchema: {
      design, changes,
      variables: z.array(z.string()).min(1).max(24).optional().describe('Setting paths to move (number settings from describe_model, or sources.<i>.x and the like); default the ones the user tunes for this design'),
      objective: goal1.optional().describe('What a gain is: { minimize: "Tpeak" } (the default), { minimize: "Rth" }, { maximize: "margin" }, { minimize: "run.peak" } (the design\'s step, pulse or cycle load: every side runs it, 2–10× the time) or an expression'),
      quantities: z.array(quantity).max(8).optional().describe('Other quantities to report each side\'s change in; default ["dp", "mass"]'),
      step: z.number().min(0.01).max(0.5).optional().describe('The move as a fraction of each setting\'s value, default 0.1'),
      grid: z.enum(['coarse', 'normal', 'fine']).optional().describe('Default coarse: its slopes match the normal grid\'s within a few percent'),
    }, annotations: READ,
  }, safe((a) => h.sensitivity(a)));
  server.registerTool('compare_fin_types', {
    title: 'Compare fin types',
    description: 'This design as it is (current: true), then every fin type at its default sizes on its base, coolant, flow and load (coarse grid, steady, so they compare like for like): hottest source, thermal resistance, pressure drop and mass.',
    inputSchema: { design, changes }, annotations: READ,
  }, safe((a) => h.compareFinTypes(a)));
  localTool('optimize_design', {
    title: 'Optimize a heat sink',
    description: 'Finds the best design under limits: you state the variables (setting paths with bounds), the objective (a metric, an expression or a weighted sum) and the constraints (limits on metrics or settings); a run.* quantity (run.peak: the hottest the source gets under the design\'s step, pulse or cycle load) makes every solve run the transient too, 2–10× the time. The server searches with the page\'s solver (a mixed-variable pattern search on the coarse grid, two solves at a time so the machine stays cool; a two-variable problem takes a few seconds) and confirms the winner on the normal grid. Returns the best design (values, the changes that make it, metrics, trust block), each limit\'s value, slack and whether it is active and holds across the solver\'s expected error, the gain over the starting design (a gain inside the expected error is called a tie), the other designs that tie with the winner, the convergence history and the solve counts. A run longer than wait returns { id, status: "running", progress }: read it with check_optimization.',
    inputSchema: { design, changes, variables, objective, constraints, ...searching }, annotations: READ,
  }, safe((a) => h.optimize(a)));
  localTool('pareto_front', {
    title: 'Trade one quantity against another',
    description: 'The trade-off (Pareto front) between two quantities, or three, over the same variables and constraints, e.g. thermal resistance against pressure drop, or against pressure drop and mass. Two: the best of each alone, then the first optimized with the second held under each of a few values between (the ε-constraint method), every point confirmed on the normal grid; returns the points in order with their settings and metrics, and marks steps along the front smaller than the solver\'s expected error. Three (against: a list of two): the same on a grid of levels of the second and third, the searches sharing every solve; returns front (a sample of the surface in order of the first quantity, bestFor marking the best of each alone), dominated (points another beats on all three, and which), ranges (each quantity and each variable across the front) and how many solved designs are on the front in all. Costs about one optimize_design per point (less: they share their solves; three objectives over three variables took 406–463 solves, 19–23 s); returns an id for check_optimization when it outlasts wait.',
    inputSchema: {
      design, changes, variables,
      objective: goal1.describe('The first quantity: { minimize: "Rth" }'),
      against: z.union([goal1, z.array(goal1).length(2)]).describe('The second, traded against it: { minimize: "dp" }; or two for three objectives: [{ minimize: "dp" }, { minimize: "mass" }]'),
      points: z.number().int().min(2).max(9).optional().describe('Two objectives: points along the front, 3–9, default 5. Three: levels of each of the second and third, 2–6, default 4 (up to 3 + levels² searches)'),
      constraints, ...searching,
    }, annotations: READ,
  }, safe((a) => h.paretoFront(a)));
  localTool('check_optimization', {
    title: 'Read an optimization',
    description: 'An optimize_design or pareto_front run by its id: queued, running (phase, solves so far, the best so far), done, cancelled or failed, with the full result when it has one. wait holds the call until it finishes, up to that many seconds.',
    inputSchema: { id: z.string(), wait: z.number().min(0).max(50).optional().describe('Seconds to wait for it to finish, default 0') }, annotations: READ,
  }, safe((a) => h.optimizationStatus(a)));
  localTool('cancel_optimization', {
    title: 'Cancel an optimization',
    description: 'Stops a queued or running optimization. A running one confirms and returns the best design it had found.',
    inputSchema: { id: z.string() }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safe((a) => h.cancelOptimization(a)));
  server.registerTool('list_designs', {
    title: 'The user\'s saved designs',
    description: 'The heat sinks the user saved in their projects, the last saved first: name, project, when, the metrics as solved when saved, and design: what to pass any tool as its design ("saved:<name>", or "saved:<project>/<name>" where two projects share the name).',
    inputSchema: {}, annotations: READ,
  }, safe(() => h.designs()));
  server.registerTool('current_design', {
    title: 'The design on the user\'s screen',
    description: 'The design the user\'s Thermal page shows now, as it last sent it (kept across restarts, so also with no page open: pagesOpen says).',
    inputSchema: {}, annotations: READ,
  }, safe(() => h.current()));
  localTool('propose_design', {
    title: 'Propose a design to the user',
    description: 'Shows a design on the user\'s open Thermal page with your name and note; they load it or dismiss it (their click, not yours). Solves it first and returns its metrics and the proposal id for check_proposal.',
    inputSchema: {
      name: z.string().min(1).max(48).describe('What it is, e.g. "26 fins, 1 mm"'),
      note: z.string().max(1000).optional().describe('Why: what it changes and gains, with numbers'),
      design, changes,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, safe((a) => h.propose(a)));
  if (cfd && !hosted) {
    server.registerTool('run_cfd_check', {
      title: 'Check a design with CFD',
      description: 'Queues an OpenFOAM conjugate heat transfer run (laminar, one channel of the sink heated evenly over its base) and the in-browser solver on the same evenly heated sink, to check the channel physics: base, fin and coolant temperature rises and the pressure drop. Plate, offset strip or pin fins, ducted (air or a liquid), flow set by velocity or volume; pins as a column of half-pin cells (O-grids around each pin) with the coolant by k-ω SST, about two minutes. mesh base (~47k cells, about 6 s) or fine (~150k, several times longer). An open plate or strip sink (air, with clearances) runs instead as the whole sink in its duct, the flow only (k-ω SST, ~200–400k cells, one to three minutes): the share of the air through the fins, its velocity there and the pressure drop across the sink, against the solver\'s bypass split. One run at a time. Returns a job id for check_cfd.',
      inputSchema: { design, changes, mesh: z.enum(['base', 'fine']).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, safe((a) => h.cfdCheck(a)));
    server.registerTool('check_cfd', {
      title: 'Read a CFD check',
      description: 'A CFD job\'s status (queued, running with its iteration, done, failed) and, when done, each quantity from the solver and from CFD with their difference; effect: what the CFD makes of the design\'s own hottest source and pressure drop (an open sink: the solver again with the CFD\'s share of the air through the fins, and the CFD\'s mixed-out drop; a ducted sink: the CFD\'s differences on the evenly heated channel carried over); the CFD cell count, run time, energy balance and convergence drift.',
      inputSchema: { id: z.string() }, annotations: READ,
    }, safe((a) => h.cfdStatus(a)));
  }
  if (fea && !hosted) feaTools(server, fea, { read: READ, fail });
  localTool('show_user', {
    title: 'Point the user at part of their page',
    description: 'Shows your note on the user\'s open Thermal page, pointing at one part of it; when they click Show me the page scrolls there and sets it up as you ask: a section; the sensitivity curve of one setting (its row picked, the setting from half to double its value); the 3D temperature view sliced at an x, y or z and what it shows; probes at points; a moment of the transient run. Checked against the design on screen; it doesn\'t change the design (that is propose_design). A newer note replaces one not yet answered.',
    inputSchema: {
      note: z.string().min(1).max(400).describe('What to look at and why, with the numbers, e.g. "Fin height\'s gains fade above 45 mm: from 45 to 70 mm it cools under 3 °C."'),
      section: z.enum(['temperature', 'warm-up', 'flow', 'sensitivity', 'cfd check']).optional()
        .describe('Where on the page; default the one the rest implies (setting: sensitivity; slice, show, probes: temperature; time: warm-up). Sensitivity also holds the fin types against this design; cfd check: the main plot\'s CFD view (the CFD\'s pictures while they are for the design on screen, else the button that runs it).'),
      setting: z.string().optional().describe('A row of the sensitivity table (sensitivity\'s setting paths for the design on screen, e.g. fin.H): picks it and draws its curve'),
      slice: z.object({ axis: z.enum(['x', 'y', 'z']), at: z.number().optional().describe('mm from the inlet (x), the base\'s edge (y) or its underside (z); default halfway') }).optional()
        .describe('Slice the 3D temperature view to show inside the sink: the part between the cut and the camera is taken away'),
      show: z.enum(['solid', 'coolant']).optional().describe('What the 3D view shows: the solid (a slice also shows the coolant\'s face on its cut), or the coolant alone'),
      probes: z.array(z.array(z.number()).length(3)).max(4).optional().describe('Probes to place, [x, y, z] mm in describe_model\'s coordinates (e.g. evaluate_design\'s extremes); the oldest of the user\'s go past four'),
      time: z.number().min(0).optional().describe('The warm-up run\'s playback time, s (a step, pulse or cycle load)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, safe((a) => h.showUser(a)));
  // the beam calculator (server/beam.js): exact and instant, so nothing is queued
  const beam = z.union([z.enum(['current', 'default']), z.record(z.string(), z.any())]).optional()
    .describe('"current" (the user\'s Beam page, the default), "default", or a beam object (missing fields from the default): describe_beam has the fields');
  server.registerTool('describe_beam', {
    title: 'Describe the beam calculator',
    description: 'A beam\'s fields (length, supports, section shapes and their sizes, materials, loads), the units and sign conventions, the metrics returned, and what the theory assumes and leaves out.',
    inputSchema: {}, annotations: READ,
  }, safe(() => b.describe()));
  server.registerTool('evaluate_beam', {
    title: 'Evaluate a beam',
    description: 'Solves one beam (with optional changes), exactly: the reactions, the largest bending moment, shear force and deflection and where they are, the largest bending and shear stress, the safety factor on yield, L over the deflection, the load and the mass, with flags (assumptions this beam strains) and unchecked (what bending theory never checks for its shape). One load on a standard beam also returns its textbook closed form. at: positions to read the shear, moment, slope, deflection and stresses at; diagram: that many evenly spaced points along the beam.',
    inputSchema: {
      design: beam, changes,
      at: z.array(z.number()).max(32).optional().describe('Positions along the beam, mm from the left end, up to 32'),
      diagram: z.number().int().min(2).max(201).optional().describe('Evenly spaced points along the beam to return the diagrams at'),
    }, annotations: READ,
  }, safe((a) => b.evaluate(a)));
  server.registerTool('sweep_beam', {
    title: 'Sweep one beam setting',
    description: 'Solves the beam at each value of one number setting (values, or from/to/steps, at most 101; neither: 11 values from half to double the beam\'s own) and returns the metrics at each, to size a section or see how a load\'s position matters.',
    inputSchema: {
      design: beam, changes,
      path: z.string().describe('The setting to sweep: L, section.h, loads.0.x, … (describe_beam paths)'),
      values: z.array(z.number()).optional(), from: z.number().optional(), to: z.number().optional(), steps: z.number().int().min(2).max(101).optional(),
    }, annotations: READ,
  }, safe((a) => b.sweep(a)));
  server.registerTool('optimize_beam', {
    title: 'Find the best standard section',
    description: 'Every rolled section of the catalog (IPE, HEA, HEB) solved under the beam\'s own supports, loads and material, held to its required safety factor and deflection limit, and ranked: the Beam page\'s own optimization. objective mass: the lightest first; deflection: the least deflection for the mass (only sections no lighter one is stiffer than); size: the smallest depth × width. Returns the best, the top that pass and the nearest that don\'t (used: the most of either allowance taken, over 1 fails), and the beam\'s own section for comparison. Put the best in with changes [{ path: "section.standard", value: name }]. Buckling is not checked.',
    inputSchema: {
      design: beam, changes,
      objective: z.enum(OBJECTIVES).optional().describe('mass (the default), deflection or size'),
      series: z.array(z.enum(SERIES)).optional().describe('The series to try (default all)'),
      top: z.number().int().min(1).max(56).optional().describe('How many of each list to return (default 10)'),
    }, annotations: READ,
  }, safe((a) => b.optimize(a)));
  // the joint calculator (server/joint.js): a bolted or a pinned joint, closed form and instant
  const joint = z.union([z.enum(['current', 'default']), z.record(z.string(), z.any())]).optional()
    .describe('"current" (the user\'s Fasteners page, the default), "default", or a joint object. For tapped fastening the last entry in bolt.members is the tapped plate, with material and thickness t. A legacy design with bolt.tapped is converted on input. See describe_joint for fields and edit paths.');
  server.registerTool('describe_joint', {
    title: 'Describe the joint calculator',
    description: 'A bolted or pinned joint\'s fields (thread sizes, bolt grades, plates, tightening, loads; pin sizes and the parts it joins), the units, the materials, the checks made and the factor each must have, and what the model assumes and leaves out.',
    inputSchema: {}, annotations: READ,
  }, safe(() => j.describe()));
  server.registerTool('evaluate_joint', {
    title: 'Evaluate a joint',
    description: 'Solves one bolted or pinned joint (with optional changes): every way it can fail as a check with its demand, capacity and safety factor, the check that governs, and whether all meet their factors. A bolted joint also returns the preload and its range, the tightening torque and where it goes, the bolt and plate stiffnesses, the bolt\'s share of an axial load, the load that parts the plates, in a tapped hole the engagement needed for the screw to break before the threads strip, and with a bolt pattern each bolt\'s share of the loads. flags: what this design strains; unchecked: what is never checked.',
    inputSchema: { design: joint, changes }, annotations: READ,
  }, safe((a) => j.evaluate(a)));
  server.registerTool('sweep_joint', {
    title: 'Sweep one joint setting',
    description: 'Solves the joint at each value of one setting and returns each one\'s safety factors, the check that governs and whether it passes: to size a bolt or a pin, or find the engagement or preload that works. values may be numbers or names (thread sizes, grades, materials: bolt.thread over ["M5", "M6", "M8"]); or from/to/steps for a number setting (at most 101; neither: 11 values from half to double the joint\'s own).',
    inputSchema: {
      design: joint, changes,
      path: z.string().describe('The setting to sweep: bolt.thread, bolt.length, bolt.tighten.percent, pin.d, pin.inner.t, … (describe_joint paths)'),
      values: z.array(z.union([z.number(), z.string()])).optional(), from: z.number().optional(), to: z.number().optional(), steps: z.number().int().min(2).max(101).optional(),
    }, annotations: READ,
  }, safe((a) => j.sweep(a)));
  localTool('check_proposal', {
    title: 'Check a proposal',
    description: 'Whether the user loaded or dismissed a proposal (pending until they answer).',
    inputSchema: { id: z.string() }, annotations: READ,
  }, safe((a) => h.checkProposal(a)));
  return server;
}

// h: the heat sink handlers, shared with the page's own optimization route (server/study.js optimizeRouter), so an
// agent's runs and the page's queue one after another. fea: { parts, jobs }, the page's own too.
export function mcpRouter(screen, cfd = null, h = studyHandlers(screen, cfd), fea = null) {
  return transportRouter(localOnly(), () => mcpServer(screen, h, cfd, undefined, undefined, fea));
}

// after: middleware run once the token is checked (hosted.js refuses a deleted account there)
export function hostedMcpRouter(auth, screenFor, after = []) {
  return transportRouter([auth.guard, ...after], async (req) => {
    const screen = await screenFor(req);
    return toolServer(studyHandlers(screen, null, { hosted: true }), beamHandlers(screen), jointHandlers(screen),
      { hosted: true });
  });
}

function transportRouter(guards, serverFor) {
  const r = express.Router();
  r.use(...guards, express.json({ limit: '1mb' }));
  r.post('/', async (req, res) => {
    const server = await serverFor(req);
    if (res.destroyed) return;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  r.all('/', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));
  return r;
}
