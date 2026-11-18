// The optimization tools (server/optimize.js, through server/mcp.js) as an agent calls them, on the real solver: the
// optimum against every point of the lattice, the report's honesty about the solver's error, and the job pattern.
// Everything runs on the coarse grid, two solves at a time (the optimizer's own lane), so the tests stay cool too.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import { mcpServer } from '../server/mcp.js';
import { createOptimizer, pose } from '../server/optimize.js';
import { optimizeRouter, studyHandlers } from '../server/study.js';
import { createScreen } from '../server/screen.js';
import { lane } from '../server/pool.js';
import { applyChanges, checkDesign, completeDesign } from '../src/lib/thermal/settings.js';
import { GOALS, candidates, defaultLimits, problem, rangeOf } from '../src/lib/thermal/optimize.js';

const [a, b] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'test', version: '1' });
await mcpServer(createScreen()).connect(a);
await client.connect(b);
after(() => client.close());
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) };
};
const finished = async (r) => { let v = r.value; while (v.status === 'queued' || v.status === 'running') v = (await call('check_optimization', { id: v.id, wait: 30 })).value; return v; };

// The reference: every fin count 16–40 and thickness 0.5–1.2 mm of the default sink, solved once (200 solves).
const NT = [{ path: 'fin.N', min: 16, max: 40 }, { path: 'fin.t', min: 0.5, max: 1.2, step: 0.1 }];
const brute = (async () => {
  const run = lane(2), base = completeDesign(), jobs = [];
  for (let N = 16; N <= 40; N++) for (let k = 0; k <= 7; k++) {
    const t = +(0.5 + 0.1 * k).toFixed(1), design = { ...checkDesign(applyChanges(base, [{ path: 'fin.N', value: N }, { path: 'fin.t', value: t }])), solver: { res: 'coarse' } };
    jobs.push(run({ design }).then((r) => ({ N, t, ...r.metrics })));
  }
  return Promise.all(jobs);
})();

test('describe_model says how to pose a problem', async () => {
  const { value } = await call('describe_model');
  for (const k of ['variables', 'quantity', 'transient', 'paretoFront', 'objective', 'constraints', 'robust', 'run', 'method', 'reading']) assert.ok(value.optimization[k].length > 40, k);
  assert.deepEqual(value.runMetrics.map((m) => m.id), ['run.peak', 'run.atTime', 'run.tau63', 'run.length', 'run.end.Tpeak', 'run.end.baseMean', 'run.end.finTip', 'run.end.coolantOut']);
  assert.match(value.optimization.run, /2 solves at a time/);
});

test('optimize_design: the least resistance under a pressure limit is the brute-force optimum, in a fraction of its solves', async () => {
  const all = await brute, best = all.filter((p) => p.dp <= 30).reduce((x, p) => (p.Rth < x.Rth ? p : x));
  const v = await finished(await call('optimize_design', { design: 'default', variables: NT, objective: { minimize: 'Rth' }, constraints: [{ quantity: 'dp', max: 30 }], budget: 150 }));
  assert.equal(v.status, 'done');
  assert.deepEqual(v.best.values, { 'fin.N': best.N, 'fin.t': best.t });
  assert.match(v.stopped, /^converged/);
  assert.ok(v.evaluations.solves < all.length / 2, `${v.evaluations.solves} solves against ${all.length}`);
  assert.equal(v.concurrency, 2);
  // the winner is confirmed on the normal grid and carries the solver's trust block
  assert.equal(v.best.grid, 'normal'); assert.equal(v.best.onSearchGrid, best.Rth); assert.equal(v.evaluations.confirming, 2);
  assert.ok(v.best.run === undefined && v.transient === undefined, 'a steady problem runs no transient');
  assert.ok(Math.abs(v.best.objective / best.Rth - 1) < 0.02 && v.best.objective === v.best.metrics.Rth);
  assert.match(v.best.trust.expected.rth, /±\d/); assert.ok(Array.isArray(v.best.trust.flags));
  assert.deepEqual(v.best.changes, [{ path: 'fin.N', value: best.N }, { path: 'fin.t', value: best.t }]);
  // the limit is what holds it, and it holds only at the solver's own value (±15% on pressure drop)
  const [dp] = v.limits;
  assert.ok(dp.met && dp.active && dp.value <= 30 && dp.betterDesignsItTurnedAway > 0);
  assert.ok(dp.withExpectedError[1] > 30 && dp.holdsWithExpectedError === false);
  assert.ok(v.notes.some((n) => /not at the bad end of its expected error/.test(n)));
  // a 27% gain is beyond ±5%; the designs within 5% of the winner are named as ties
  assert.equal(v.improvement.tie, false); assert.ok(v.improvement.changePct < -20);
  const ties = all.filter((p) => p.dp <= 30 && p.Rth <= best.Rth * 1.05).length - 1;
  assert.ok(v.ties.count >= 3 && v.ties.count <= ties, `${v.ties.count} ties named, ${ties} on the lattice`);
  assert.ok(v.ties.examples.every((e) => e.dp <= 30 && e.Rth <= best.Rth * 1.05));
  assert.ok(v.history.length >= 2 && v.history.at(-1).objective === best.Rth && v.history.every((h, i) => !i || h.solve > v.history[i - 1].solve));
  // evaluate_design with the same design and the changes gives the same sink
  const check = await call('evaluate_design', { design: 'default', changes: v.best.changes });
  assert.equal(check.value.metrics.Rth, v.best.metrics.Rth);
});

test('robust: the limit holds at the bad end of the expected error, at a cost', async () => {
  const all = await brute, plain = all.filter((p) => p.dp <= 30).reduce((x, p) => (p.Rth < x.Rth ? p : x));
  const v = await finished(await call('optimize_design', { design: 'default', variables: NT, objective: { minimize: 'Rth' }, constraints: [{ quantity: 'dp', max: 30 }], robust: true, budget: 150, confirm: 'none' }));
  const [dp] = v.limits;
  assert.ok(dp.withExpectedError[1] <= 30 && dp.holdsWithExpectedError, `dp up to ${dp.withExpectedError[1]}`);
  assert.ok(v.best.objective > plain.Rth, 'the margin costs resistance');
  // ±15% on pressure drop: the brute-force optimum under 30 / 1.15
  const best = all.filter((p) => p.dp * 1.15 <= 30).reduce((x, p) => (p.Rth < x.Rth ? p : x));
  assert.deepEqual(v.best.values, { 'fin.N': best.N, 'fin.t': best.t });
  assert.equal(v.best.grid, 'coarse');
});

test('a gain inside the expected error is reported as a tie', async () => {
  const v = await finished(await call('optimize_design', { design: 'default', variables: [{ path: 'fin.t', min: 1.1, max: 1.3, step: 0.1 }], objective: { minimize: 'Rth' } }));
  assert.match(v.stopped, /^every point/);
  assert.ok(v.improvement.tie && Math.abs(v.improvement.changePct) < 5, `${v.improvement.changePct}%`);
  assert.match(v.improvement.verdict, /A tie with the start/);
  assert.ok(v.notes.some((n) => /don't report it as a gain/.test(n)));
});

test('a weighted sum, a category, an expression and a limit on settings alone', async () => {
  const v = await finished(await call('optimize_design', {
    design: 'default', confirm: 'none',
    variables: [{ path: 'fin.type', values: ['plate', 'pin-staggered'] }, { path: 'fin.N', min: 16, max: 24, step: 4 }, { path: 'fin.D', values: [3, 4] }, { path: 'material', values: ['al6063', 'cu110'] }],
    objective: { minimize: [{ quantity: 'Rth', weight: 1 }, { quantity: 'mass', weight: 0.5 }] },
    constraints: [{ quantity: 'fin.N * fin.t', max: 26 }, { quantity: 'Tpeak - coolant.Tin', max: 40 }],
  }));
  assert.match(v.stopped, /^every point/);
  assert.match(v.problem.objective, /^minimize 1 × Rth \/ 0\.\d+ \+ 0\.5 × mass \/ \d+/);
  // 2 × 3 × 2 × 2 lattice points, but a plate sink has no pin diameter and a pin sink no fin count: 6 + 4 designs,
  // less the plate sinks of 24 fins (24 × 1.2 mm is over the 26 mm of fin allowed), which are never solved
  assert.equal(v.evaluations.solves, 8);
  assert.ok(v.evaluations.refusedBeforeSolving >= 2 && v.evaluations.repeatsNotSolvedAgain >= 10);
  assert.equal(v.best.values.material, 'al6063', 'copper\'s mass outweighs its resistance at this weight');
  assert.ok(v.limits.every((l) => l.met));
  // pins
  // (the changes carry the fin type first and leave off the fin count), and a limit on the fin count doesn't apply
  if (v.best.values['fin.type'] === 'pin-staggered') {
    assert.deepEqual(v.best.changes.map((c) => c.path), ['fin.type', 'fin.D']);
    assert.deepEqual(v.limits[0], { limit: 'fin.N * fin.t ≤ 26', applies: false, met: true, active: false });
  } else assert.ok(v.limits[0].value <= 26);
});

test('when the confirming grid breaks a limit, the search carries on there', async () => {
  // staggered pins run hotter on the normal grid than on the coarse one: a limit between the two at 10 rows
  const base = { design: 'default', changes: [{ path: 'fin.type', value: 'pin-staggered' }], grid: 'coarse' };
  const coarse = (await call('evaluate_design', base)).value.metrics.Tpeak, normal = (await call('evaluate_design', { ...base, grid: 'normal' })).value.metrics.Tpeak;
  assert.ok(normal > coarse + 0.05, `coarse ${coarse}, normal ${normal}`);
  const v = await finished(await call('optimize_design', { ...base, variables: [{ path: 'fin.nx', min: 8, max: 12 }], objective: { minimize: 'mass' }, constraints: [{ quantity: 'Tpeak', max: (coarse + normal) / 2 }] }));
  assert.equal(v.best.values['fin.nx'], 11);
  assert.ok(v.best.meetsLimits && v.limits[0].met && v.best.grid === 'normal');
  assert.ok(v.notes.some((n) => /carried on from it on normal/.test(n)));
  assert.deepEqual(v.best.changes, [{ path: 'fin.type', value: 'pin-staggered' }, { path: 'fin.nx', value: 11 }]);
});

test('no design within the limits: the closest, said plainly', async () => {
  const v = await finished(await call('optimize_design', { design: 'default', variables: [{ path: 'fin.N', min: 18, max: 22 }], objective: { minimize: 'Rth' }, constraints: [{ quantity: 'dp', max: 1 }], confirm: 'none' }));
  assert.equal(v.best.meetsLimits, false);
  assert.equal(v.best.values['fin.N'], 18, 'the least over the limit');
  assert.equal(v.improvement.verdict, 'No design met every limit.');
  assert.ok(v.notes.some((n) => /No design met every limit/.test(n)));
});

test('a problem that is wrong is refused at once, with the reason', async () => {
  const ok = { design: 'default', variables: [{ path: 'fin.N', min: 10, max: 30 }], objective: { minimize: 'Rth' } };
  const refused = async (change, why) => assert.match((await call('optimize_design', { ...ok, ...change })).error ?? '', why);
  await refused({ variables: [{ path: 'fin.Q' }] }, /No setting fin\.Q/);
  await refused({ variables: [{ path: 'constructor' }] }, /No setting constructor/);
  await refused({ variables: [{ path: 'fin.N', max: 300 }] }, /fin\.N: max must be 2–120/);
  await refused({ variables: [{ path: 'fin.N', min: 10.5 }] }, /whole number/);
  await refused({ variables: [{ path: 'material', values: ['unobtainium'] }] }, /material must be one of/);
  await refused({ variables: [{ path: 'solver.res' }] }, /isn't a design variable/);
  await refused({ variables: [{ path: 'load.tOn', min: 10, max: 100 }] }, /only matters to the transient run/);
  await refused({ objective: { minimize: 'run.peak' }, changes: [{ path: 'load.kind', value: 'steady' }] }, /needs a load that runs/);
  await refused({ objective: { minimize: 'run.tau63' }, changes: [{ path: 'load.kind', value: 'pulse' }] }, /needs load\.kind "step"/);
  await refused({ objective: { minimize: 'run.bogus' } }, /run\.bogus is neither a metric, a run\.\* quantity nor a number setting/);
  await refused({ objective: { minimize: 'Rth', maximize: 'h' } }, /objective:/);
  await refused({ objective: { minimize: 'Rth + bogus' } }, /bogus is neither a metric, a run\.\* quantity nor a number setting/);
  await refused({ objective: { minimize: 'process.exit()' } }, /no function process\.exit/);
  await refused({ constraints: [{ quantity: 'dp' }] }, /give max, min or both/);
  await refused({ concurrency: 8 }, /concurrency|too_big|Invalid/i);
  await refused({ design: 'current' }, /No Thermal page/);
  assert.match((await call('check_optimization', { id: 'nope' })).error, /No such optimization/);
  // bounds that hold no buildable sink
  const none = await finished(await call('optimize_design', { ...ok, variables: [{ path: 'fin.N', min: 90, max: 120 }, { path: 'fin.t', min: 2, max: 10 }] }));
  assert.equal(none.status, 'failed'); assert.match(none.error, /No design in these bounds could be solved.*fins touch/);
});

test('a long run is a job: an id at once, progress, a cancel that keeps the best so far, the next one queued behind it', async () => {
  const big = { design: 'default', variables: [{ path: 'fin.N', min: 10, max: 60 }, { path: 'fin.t', min: 0.4, max: 3 }, { path: 'fin.H', min: 15, max: 60 }], objective: { minimize: 'mass' }, constraints: [{ quantity: 'Tpeak', max: 50 }], wait: 0 };
  const first = (await call('optimize_design', big)).value;
  assert.ok(first.id && ['queued', 'running'].includes(first.status) && /check_optimization/.test(first.next));
  const second = (await call('optimize_design', { ...big, variables: [{ path: 'fin.N', min: 18, max: 22 }], objective: { minimize: 'Rth' }, confirm: 'none' })).value;
  assert.equal(second.status, 'queued'); assert.equal(second.ahead, 1);
  // let it find something, then stop it
  let seen;
  do seen = (await call('check_optimization', { id: first.id, wait: 1 })).value; while (seen.status === 'running' && !(seen.progress.best?.feasible && seen.progress.solves > 30));
  assert.equal(seen.status, 'running'); assert.ok(seen.progress.solves <= seen.progress.budget && seen.progress.phase);
  const cut = (await call('cancel_optimization', { id: first.id })).value;
  assert.equal(cut.status, 'cancelled'); assert.match(cut.stopped, /^cancelled/);
  assert.ok(cut.best.meetsLimits && cut.best.objective <= seen.progress.best.objective * 1.02 && cut.evaluations.solves < 450);
  assert.ok(cut.notes.some((n) => /did not converge/.test(n)));
  const next = await finished({ value: second });
  assert.equal(next.status, 'done'); assert.match(next.stopped, /^every point/);
});

test('cancelling the next optimization while its queued write is pending leaves the third in line', async () => {
  const rows = new Map(), writingFirst = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const writingSecond = Promise.withResolvers(), releaseSecond = Promise.withResolvers();
  const optimizer = createOptimizer(completeDesign, { async putJob(j) {
    if (j.request.seed === 1 && j.status === 'done') { writingFirst.resolve(); await releaseFirst.promise; }
    if (j.request.seed === 2 && j.status === 'queued') { writingSecond.resolve(j.id); await releaseSecond.promise; }
    rows.set(j.id, j);
  } });
  const ask = { variables: [{ path: 'fin.N', values: [20] }], objective: { minimize: 'Rth' }, confirm: 'none', wait: 0 };
  const first = await optimizer.start({ ...ask, seed: 1 });
  const second = optimizer.start({ ...ask, seed: 2, wait: 10 });
  const secondId = await writingSecond.promise;
  const third = await optimizer.start({ ...ask, seed: 3 });
  assert.equal(third.status, 'queued'); assert.equal(third.ahead, 2);
  await writingFirst.promise;
  assert.equal((await optimizer.check({ id: first.id })).status, 'running');
  const firstDone = optimizer.check({ id: first.id, wait: 10 });
  releaseFirst.resolve();
  assert.equal((await firstDone).status, 'done'); assert.equal(rows.get(first.id).status, 'done');

  const cancelling = optimizer.cancel({ id: secondId });
  releaseSecond.resolve();
  const cut = await cancelling;
  assert.equal(cut.status, 'cancelled'); assert.equal((await second).status, 'cancelled');
  const saved = rows.get(secondId);
  assert.equal(saved.status, 'cancelled'); assert.ok(saved.finished); assert.equal(saved.result, null, 'the second never ran');
  const next = await optimizer.check({ id: third.id, wait: 10 });
  assert.equal(next.status, 'done'); assert.equal(rows.get(third.id).status, 'done'); assert.ok(next.evaluations.solves > 0);
});

test('pareto_front: resistance against pressure drop, every point on the brute-force front', async () => {
  const all = await brute;
  const v = await finished(await call('pareto_front', { design: 'default', variables: NT, objective: { minimize: 'Rth' }, against: { minimize: 'dp' }, constraints: [{ quantity: 'dp', max: 60 }], points: 4, budget: 120, confirm: 'none' }));
  assert.equal(v.status, 'done');
  assert.ok(v.front.length >= 3 && v.front.length <= 4, `${v.front.length} points`);
  for (const [i, p] of v.front.entries()) {
    assert.ok(p.dp <= 60 && (!i || (p.dp > v.front[i - 1].dp && p.Rth < v.front[i - 1].Rth)), 'in order: more pressure drop buys less resistance');
    const beaten = all.filter((q) => q.dp <= p.dp && q.Rth <= p.Rth && (q.dp < p.dp || q.Rth < p.Rth));
    assert.deepEqual(beaten.map((q) => [q.N, q.t]), [], `N ${p.values['fin.N']}, t ${p.values['fin.t']} is on the front`);
    if (i) assert.equal(p.tieWithPrevious, Math.abs(p.changeFromPreviousPct) <= 5);
  }
  // its ends are the two optima alone
  const least = all.reduce((x, p) => (p.dp < x.dp ? p : x)), coolest = all.filter((p) => p.dp <= 60).reduce((x, p) => (p.Rth < x.Rth ? p : x));
  assert.deepEqual(v.front[0].values, { 'fin.N': least.N, 'fin.t': least.t });
  assert.deepEqual(v.front.at(-1).values, { 'fin.N': coolest.N, 'fin.t': coolest.t });
  assert.match((await call('pareto_front', { design: 'default', variables: NT, objective: { minimize: [{ quantity: 'Rth' }] }, against: { minimize: 'dp' } })).error, /no weighted sums|Invalid/);
});

// A 150 W pulse of 60 s on the default sink: over its limit at steady state, and well under it for the pulse.
const PULSE = [{ path: 'load.kind', value: 'pulse' }, { path: 'load.tOn', value: 60 }, { path: 'sources.0.P', value: 150 }];
test('the transient as a limit and as a goal: run.peak under a pulse, and the load itself as a variable', async () => {
  // the reference: the run for 8–14 fins, solved here
  const run = lane(2), base = applyChanges(completeDesign(), PULSE);
  const all = await Promise.all([8, 9, 10, 11, 12, 13, 14].map(async (N) => { const r = await run({ design: { ...checkDesign(applyChanges(base, [{ path: 'fin.N', value: N }])), solver: { res: 'coarse' } }, transient: true }); return { N, peak: r.run.peak, mass: r.metrics.mass, Tpeak: r.metrics.Tpeak }; }));
  assert.ok(all.every((p, i) => !i || (p.peak < all[i - 1].peak && p.mass > all[i - 1].mass)), 'more fins: a lower peak, more mass');
  const limit = all[3].peak + 0.01, v = await finished(await call('optimize_design', { design: 'default', changes: PULSE, variables: [{ path: 'fin.N', min: 8, max: 14 }], objective: { minimize: 'mass' }, constraints: [{ quantity: 'run.peak', max: limit }, { quantity: 'dp', max: 30 }], confirm: 'none' }));
  assert.equal(v.status, 'done'); assert.match(v.stopped, /^every point/);
  assert.equal(v.best.values['fin.N'], 11, 'the fewest fins that keep the peak');
  assert.equal(v.best.run.peak, all[3].peak); assert.equal(v.best.run.load, 'pulse'); assert.ok(v.best.run.atTime <= 60);
  // the steady state at 150 W is over the 85 °C limit; the pulse is not: that is the point of asking for the run
  assert.ok(v.best.metrics.Tpeak > 85 && v.best.status === 'over the limit' && v.best.run.peak < 85);
  assert.equal(v.evaluations.solves, 7);
  // its range: the steady thermal-resistance band on the rise over the inlet, as the solver states and no wider
  const e = Math.max(...v.best.trust.expected.rth.match(/[\d.]+/g).map(Number)) / 100, [lo, hi] = v.limits[0].withExpectedError;
  assert.ok(Math.abs(hi - (25 + (v.best.run.peak - 25) * (1 + e))) < 0.01 && Math.abs(lo - (25 + (v.best.run.peak - 25) * (1 - e))) < 0.01, `${lo}–${hi} for ±${e}`);
  assert.equal(v.limits[0].holdsWithExpectedError, false);
  assert.match(v.transient, /starts cold.*thermal masses to a few percent.*plus about 5%/);
  assert.ok(v.notes.some((n) => /steady state at full power/.test(n)));
  // the longest pulse 12 fins can take under the same peak: the load's on time is the variable
  const w = await finished(await call('optimize_design', { design: 'default', changes: [...PULSE, { path: 'fin.N', value: 12 }], variables: [{ path: 'load.tOn', values: [30, 45, 60, 75, 90] }, { path: 'load.period', min: 10, max: 60 }], objective: { maximize: 'load.tOn' }, constraints: [{ quantity: 'run.peak', max: limit }], confirm: 'none' }));
  const on = w.best.values['load.tOn'], at = async (tOn) => (await call('evaluate_design', { design: 'default', grid: 'coarse', transient: true, changes: [...PULSE, { path: 'fin.N', value: 12 }, { path: 'load.tOn', value: tOn }] })).value.run.peak;
  assert.ok(on >= 60 && on < 90, `${on} s`);
  assert.ok((await at(on)) <= limit && (await at(on + 15)) > limit);
  // a pulse has no period: that variable is left off, and its 51 values are one design each
  assert.deepEqual(Object.keys(w.best.values), ['load.tOn']); assert.equal(w.evaluations.solves, 5);
  // a trade-off with the run on one side: mass (a steady number) against the peak, every problem solving the run
  const f = await finished(await call('pareto_front', { design: 'default', changes: PULSE, variables: [{ path: 'fin.N', min: 8, max: 14 }], objective: { minimize: 'mass' }, against: { minimize: 'run.peak' }, points: 3, confirm: 'none' }));
  assert.deepEqual([f.front[0].values['fin.N'], f.front.at(-1).values['fin.N']], [14, 8], 'from the coolest to the lightest');
  assert.ok(f.front.every((p, i) => p.runPeak === all[p.values['fin.N'] - 8].peak && (!i || p.runPeak > f.front[i - 1].runPeak)));
  assert.equal(f.evaluations.solves, 7); assert.match(f.transient, /starts cold/);
});

test('pareto_front with three objectives: resistance, pressure drop and mass, every point on the brute-force front', async () => {
  // a 36-point part of the reference lattice (small enough that each search solves all of it: the searching itself
  // is checked against brute force in validation/optimize-check.js), so this is the grid of limits, the pool and the front
  const part = [{ path: 'fin.N', min: 20, max: 36, step: 2 }, { path: 'fin.t', min: 0.5, max: 1.1, step: 0.2 }];
  const all = (await brute).filter((p) => p.dp <= 60 && p.N >= 20 && p.N <= 36 && p.N % 2 === 0 && [0.5, 0.7, 0.9, 1.1].includes(p.t));
  const beats = (q, p) => q.Rth <= p.Rth && q.dp <= p.dp && q.mass <= p.mass && (q.Rth < p.Rth || q.dp < p.dp || q.mass < p.mass);
  const v = await finished(await call('pareto_front', { design: 'default', variables: part, objective: { minimize: 'Rth' }, against: [{ minimize: 'dp' }, { minimize: 'mass' }], constraints: [{ quantity: 'dp', max: 60 }], points: 3, confirm: 'none' }));
  assert.equal(v.status, 'done');
  assert.deepEqual(v.problem.objectives, ['minimize Rth', 'minimize dp', 'minimize mass']);
  assert.ok(v.front.length >= 4, `${v.front.length} points`);
  for (const [i, p] of v.front.entries()) {
    assert.deepEqual(all.filter((q) => beats(q, p)).map((q) => [q.N, q.t]), [], `N ${p.values['fin.N']}, t ${p.values['fin.t']} is on the front`);
    assert.ok(!i || p.Rth > v.front[i - 1].Rth, 'in order of the first');
    assert.ok(!v.front.some((q) => beats(q, p)), 'no point of the front beats another');
  }
  // the best of each alone is there, and named
  for (const k of ['Rth', 'dp', 'mass']) {
    const best = all.reduce((x, p) => (p[k] < x[k] ? p : x)), point = v.front.find((p) => p.bestFor?.includes(k));
    assert.equal(point[k], best[k], `the best ${k}`);
    assert.deepEqual(v.ranges[k], [Math.min(...v.front.map((p) => p[k])), Math.max(...v.front.map((p) => p[k]))]);
  }
  assert.deepEqual(v.ranges.variables['fin.N'], [Math.min(...v.front.map((p) => p.values['fin.N'])), Math.max(...v.front.map((p) => p.values['fin.N']))]);
  assert.ok(v.dominated.every((d) => beats(v.front[d.dominatedBy], d)));
  // the searches share their solves: the lattice once, however many searches
  assert.equal(v.evaluations.solves, 36); assert.ok(v.evaluations.searches >= 4 && v.evaluations.searches + v.evaluations.cellsSkipped === 12);
  assert.match(v.notes.at(-1), /a sample of \d+ points.*beaten by no other/);
  assert.match((await call('pareto_front', { design: 'default', variables: NT, objective: { minimize: 'Rth' }, against: [{ minimize: 'dp' }] })).error, /Invalid|list of two|too_small/i);
});

test('the Heat sink page\'s optimization: its problem is optimize_design\'s, run by the same optimizer over HTTP', async () => {
  const d = completeDesign(), now = { Tpeak: 47.4, dp: 17.2, mass: 388.4 };
  // the sizes ticked to start with; the interface left out (lower is always better); half to double, whole fins
  assert.deepEqual(candidates(d).filter((c) => c.sized).map((c) => c.path), ['fin.H', 'fin.N', 'fin.t', 'base.t']);
  assert.ok(!candidates(d).some((c) => c.path === 'tim'));
  assert.deepEqual(rangeOf(d, 'fin.N'), { min: d.fin.N / 2, max: d.fin.N * 2 }); assert.deepEqual(rangeOf(d, 'fin.t'), { min: d.fin.t / 2, max: d.fin.t * 2 });
  // the limits: the source's own, and no more pressure drop or mass than now (rounded up); not the goal's own
  assert.deepEqual(defaultLimits('Tpeak', d, now), { Tpeak: null, dp: 17.6, mass: 389 });
  assert.deepEqual(defaultLimits('mass', d, now), { Tpeak: d.limit, dp: 17.6, mass: null });
  assert.equal(problem(d, { goal: 'Tpeak', paths: ['fin.N'], limits: {}, robust: true }).robust, true);
  // every goal, on plates and on pins, is a problem the optimizer takes as it stands
  const pins = applyChanges(d, [{ path: 'fin.type', value: 'pin-inline' }]);
  for (const design of [d, pins]) for (const goal of Object.keys(GOALS)) {
    const paths = candidates(design).filter((c) => c.sized).map((c) => c.path), a = problem(design, { goal, paths, limits: defaultLimits(goal, design, now) });
    assert.doesNotThrow(() => pose(design, a), `${design.fin.type} ${goal}`);
    assert.ok(!a.constraints.some((c) => c.quantity === goal));
  }
  assert.throws(() => problem(d, { goal: 'Tpeak', paths: [], limits: {} }), /at least one setting/);

  // the route: an id at once, then the job as check_optimization reads it, a mistake refused with why
  const app = express().use('/api/optimize', optimizeRouter(studyHandlers(createScreen())));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/api/optimize`;
  try {
    const ask = { ...problem(d, { goal: 'Tpeak', paths: ['fin.N', 'fin.t'], limits: defaultLimits('Tpeak', d, now) }), budget: 24, confirm: 'none' };
    let j = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ask) })).json();
    assert.match(j.id, /^[0-9a-f]{8}$/); assert.ok(['queued', 'running'].includes(j.status));
    while (j.status === 'queued' || j.status === 'running') j = await (await fetch(`${url}/${j.id}?wait=10`)).json();
    assert.equal(j.status, 'done'); assert.equal(j.problem.objective, 'minimize Tpeak'); assert.deepEqual(j.problem.limits, ['dp ≤ 17.6', 'mass ≤ 389']);
    assert.ok(j.best.meetsLimits && j.best.metrics.dp <= 17.6 && j.best.metrics.mass <= 389);
    assert.equal(j.start.meetsLimits, true, 'the design as it stands meets the limits it starts with');
    assert.ok(j.best.values['fin.N'] >= 10 && j.best.values['fin.N'] <= 40 && j.best.values['fin.t'] >= 0.6 && j.best.values['fin.t'] <= 2.4);
    assert.ok(j.evaluations.solves <= 24);
    const bad = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ask, variables: [{ path: 'fin.nope', min: 1, max: 2 }] }) });
    assert.equal(bad.status, 400); assert.match((await bad.json()).error, /No setting fin\.nope/);
    assert.equal((await fetch(`${url}/nothing`)).status, 400);
  } finally { server.close(); }
});
