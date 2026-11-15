// The optimizer against brute force (docs/optimization.md §7), in this process (no server needed): every point of a
// lattice solved on the coarse grid, then optimize_design's handler on the same problems from several seeds, and
// pareto_front against the lattice's own front. Two solves at a time throughout.
// `node validation/optimize-check.js [steady] [transient] [three]`: all three parts without arguments (about eight
// minutes: three, three and a half, one and a half).
import { createOptimizer } from '../server/optimize.js';
import { lane } from '../server/pool.js';
import { applyChanges, checkDesign, completeDesign } from '../src/lib/thermal/settings.js';

const alive = setInterval(() => {}, 1000); // the pool's threads don't hold the process open
const parts = process.argv.slice(2), wanted = (name) => !parts.length || parts.includes(name);
const run = lane(2);
const axis = (v) => Array.from({ length: Math.round((v.max - v.min) / (v.step || 1)) + 1 }, (_, k) => +(v.min + k * (v.step || 1)).toPrecision(12));
const finished = async (opt, r) => { while (r.status === 'running') r = await opt.check({ id: r.id, wait: 50 }); return r; };

// Every lattice point of the variables, solved: [{ values, …metrics, 'run.peak' }]
async function lattice(title, base, variables, transient) {
  const t0 = performance.now(), paths = variables.map((v) => v.path);
  const points = variables.reduce((rows, v) => rows.flatMap((r) => axis(v).map((x) => [...r, x])), [[]]);
  const table = (await Promise.all(points.map(async (values) => {
    try { const r = await run({ design: { ...checkDesign(applyChanges(base, values.map((value, i) => ({ path: paths[i], value })))), solver: { res: 'coarse' } }, transient }); return { values, ...r.metrics, 'run.peak': r.run?.peak }; }
    catch { return null; }
  }))).filter(Boolean);
  console.log(`\n${title}: ${points.length} lattice points, ${table.length} solvable, brute force ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return table;
}
// The least `objective` under `limitOn` ≤ each of `limits`: brute force, and the optimizer from each seed.
async function check(table, opt, variables, objective, limitOn, limits, seeds) {
  const paths = variables.map((v) => v.path);
  for (const max of limits) {
    const best = table.filter((p) => p[limitOn] <= max).reduce((a, p) => (p[objective] < a[objective] ? p : a));
    const rows = [];
    for (const seed of seeds) {
      const r = await finished(opt, await opt.start({ variables, objective: { minimize: objective }, constraints: [{ quantity: limitOn, max }], seed, confirm: 'none', wait: 50 }));
      rows.push({ same: paths.every((p, i) => r.best.values[p] === best.values[i]), solves: r.evaluations.solves, seconds: r.seconds, converged: /^converged/.test(r.stopped), gap: r.best.objective / best[objective] - 1 });
    }
    const solves = rows.map((r) => r.solves), secs = rows.map((r) => r.seconds);
    console.log(`  least ${objective}, ${limitOn} ≤ ${max}: brute force ${paths.map((p, i) => `${p} ${best.values[i]}`).join(', ')} (${objective} ${best[objective]}, ${limitOn} ${best[limitOn]}); the optimizer the same from ${rows.filter((r) => r.same).length} of ${rows.length} seeds`
      + `, ${Math.min(...solves)}–${Math.max(...solves)} solves, ${Math.min(...secs)}–${Math.max(...secs)} s, ${rows.every((r) => r.converged) ? 'all converged' : 'not all converged'}, worst gap ${(100 * Math.max(...rows.map((r) => r.gap))).toFixed(2)}%`);
  }
}
const plate = completeDesign();

if (wanted('steady')) {
  const NT = [{ path: 'fin.N', min: 8, max: 40 }, { path: 'fin.t', min: 0.5, max: 2, step: 0.1 }], SEEDS = [1, 2, 3, 4, 5, 6];
  const table = await lattice('Plate fins, fin count 8–40 and thickness 0.5–2 mm by 0.1', plate, NT), opt = createOptimizer(() => plate);
  await check(table, opt, NT, 'Rth', 'dp', [15, 30, 60], SEEDS);
  const pins = applyChanges(plate, [{ path: 'fin.type', value: 'pin-staggered' }]), DN = [{ path: 'fin.D', min: 2, max: 6, step: 0.5 }, { path: 'fin.nx', min: 6, max: 16 }, { path: 'fin.ny', min: 6, max: 16 }];
  await check(await lattice('Staggered pins, diameter 2–6 mm by 0.5, 6–16 rows, 6–16 a row', pins, DN), createOptimizer(() => pins), DN, 'mass', 'Tpeak', [42, 46, 50], SEEDS);
  // the trade-off of two: each point against the lattice's own front
  const f = await finished(opt, await opt.tradeOff({ variables: NT, objective: { minimize: 'Rth' }, against: { minimize: 'dp' }, constraints: [{ quantity: 'dp', max: 100 }], points: 7, confirm: 'none', wait: 50 }));
  const front = table.filter((p) => p.dp <= 100 && !table.some((q) => q.dp <= p.dp && q.Rth <= p.Rth && (q.dp < p.dp || q.Rth < p.Rth)));
  console.log(`\nRth against dp (dp ≤ 100), 7 points: ${f.evaluations.solves} solves, ${f.seconds} s; the lattice's front has ${front.length} points`);
  for (const p of f.front) console.log(`  fin.N ${p.values['fin.N']}, fin.t ${p.values['fin.t']}: Rth ${p.Rth}, dp ${p.dp} ${front.some((q) => q.values[0] === p.values['fin.N'] && q.values[1] === p.values['fin.t']) ? 'on the front' : 'NOT on the front'}${p.tieWithPrevious ? ' (a tie with the one before)' : ''}`);
}

if (wanted('transient')) {
  // 150 W for 60 s: the run's peak against the mass that soaks it up (fin count and base thickness)
  const pulse = applyChanges(plate, [{ path: 'load.kind', value: 'pulse' }, { path: 'load.tOn', value: 60 }, { path: 'sources.0.P', value: 150 }]);
  const NB = [{ path: 'fin.N', min: 8, max: 36 }, { path: 'base.t', min: 3, max: 14, step: 1 }], opt = createOptimizer(() => pulse);
  const table = await lattice('A 150 W, 60 s pulse on plate fins, fin count 8–36 and base thickness 3–14 mm, each solve with its run', pulse, NB, true);
  await check(table, opt, NB, 'mass', 'run.peak', [60, 70, 80], [1, 2, 3]);
  await check(table, opt, NB, 'run.peak', 'mass', [350, 450], [1, 2, 3]);
}

if (wanted('three')) {
  const V = [{ path: 'fin.N', min: 10, max: 40 }, { path: 'fin.t', min: 0.5, max: 1.5, step: 0.1 }, { path: 'fin.H', min: 20, max: 50, step: 10 }], K = ['Rth', 'dp', 'mass'];
  const table = (await lattice('Plate fins, fin count 10–40, thickness 0.5–1.5 mm by 0.1, height 20–50 mm by 10', plate, V)).filter((p) => p.dp <= 100), opt = createOptimizer(() => plate);
  const beats = (q, p) => K.every((k) => q[k] <= p[k]) && K.some((k) => q[k] < p[k]), front = table.filter((p) => !table.some((q) => beats(q, p)));
  const range = (rows, k) => `${Math.min(...rows.map((p) => p[k]))}–${Math.max(...rows.map((p) => p[k]))}`;
  console.log(`  the lattice's front for Rth, dp and mass (dp ≤ 100): ${front.length} of ${table.length} points; ${K.map((k) => `${k} ${range(front, k)}`).join(', ')}`);
  for (const points of [3, 4]) {
    const f = await finished(opt, await opt.tradeOff({ variables: V, objective: { minimize: 'Rth' }, against: [{ minimize: 'dp' }, { minimize: 'mass' }], constraints: [{ quantity: 'dp', max: 100 }], points, confirm: 'none', wait: 50 }));
    const on = f.front.filter((p) => front.some((q) => V.every((v, i) => q.values[i] === p.values[v.path])));
    const ends = K.map((k) => `${k} ${f.front.find((p) => p.bestFor?.includes(k))?.[k] === Math.min(...table.map((p) => p[k])) ? 'yes' : 'NO'}`);
    console.log(`  ${points} levels: ${f.evaluations.solves} solves in ${f.evaluations.searches} searches (${f.evaluations.cellsSkipped} cells skipped), ${f.seconds} s; ${f.front.length} points, ${on.length} on the lattice's front, ${f.dominated.length} dominated; the best of each alone found: ${ends.join(', ')}; ${K.map((k) => `${k} ${range(f.front, k)}`).join(', ')}`);
    for (const p of f.front) console.log(`    fin.N ${p.values['fin.N']}, fin.t ${p.values['fin.t']}, fin.H ${p.values['fin.H']}: Rth ${p.Rth}, dp ${p.dp}, mass ${p.mass}${p.bestFor ? ` (best ${p.bestFor.join(', ')})` : ''}${p.tieWithPrevious ? ' (a tie on Rth with the one before)' : ''}`);
    console.log(`    ${f.notes.at(-1)}`);
  }
}
clearInterval(alive);
