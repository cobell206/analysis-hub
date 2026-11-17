// The optimizer's search (server/optimizer.js) and its expressions (server/expr.js) on problems with known answers:
// no heat sink, no solver, so these run in milliseconds. docs/optimization.md §7 has the measurements behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { better, search } from '../server/optimizer.js';
import { byCost, rank } from '../src/lib/optimize/rank.js';
import { compile } from '../server/expr.js';
import { lane } from '../server/pool.js';

const real = (min, max, step = 1e-3) => ({ min, max, step });
const close = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a}, expected ${b} ± ${tol}`);

test('expressions: arithmetic on names, and nothing else', () => {
  const env = { Rth: 0.4, mass: 250, 'fin.N': 20, 'fin.t': 1.2, 'sources.0.P': 60 }, look = (n) => (Object.hasOwn(env, n) ? env[n] : NaN);
  const at = (text) => compile(text).value(look);
  assert.equal(at('Rth'), 0.4);
  close(at('Rth * mass'), 100, 1e-12, 'product');
  close(at('fin.N * fin.t / 100'), 0.24, 1e-12, 'paths');
  assert.equal(at('2 + 3 * 4'), 14);
  assert.equal(at('(2 + 3) * 4'), 20);
  assert.equal(at('2 ^ 3 ^ 2'), 512);       // right to left
  assert.equal(at('-2 ^ 2'), -4);           // the power binds tighter than the sign
  assert.equal(at('2 ^ -1'), 0.5);
  assert.equal(at('10 - 4 - 3'), 3);
  assert.equal(at('1e2 + .5'), 100.5);
  assert.equal(at('max(Rth, 1) + min(3, 2) + abs(-1) + sqrt(16) + pow(2, 3)'), 16);
  close(at('log(exp(2)) + log10(1000)'), 5, 1e-12, 'logs');
  assert.equal(at('sources.0.P / 2'), 30);
  assert.deepEqual(compile('Rth * fin.N + Rth').names, ['Rth', 'fin.N']);
  for (const text of ['', 'Rth +', '(Rth', 'Rth)', '2 3', 'Rth mass', 'process.exit()', 'constructor("x")()', 'Rth; mass', '"a"', 'a => a', 'x[0]', 'Rth == 1', 'a'.repeat(201)]) {
    assert.throws(() => compile(text), (e) => e.expose === true, `refuses ${text.slice(0, 20)}`);
  }
  // a name is only ever handed to the lookup, never run or read off an object here
  assert.ok(Number.isNaN(at('constructor + 1')) && Number.isNaN(at('__proto__.x * 2')));
});

test('a lane of the pool keeps to its number in flight', async () => {
  let now = 0, most = 0;
  const work = async (ms) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, ms)); now--; return ms; };
  const run = lane(2, work);
  assert.deepEqual(await Promise.all([5, 1, 3, 1, 2, 1, 4].map(run)), [5, 1, 3, 1, 2, 1, 4]);
  assert.equal(most, 2);
  await assert.rejects(lane(1, async () => { throw new Error('no'); })(1), /no/);
});

test('Rosenbrock: the minimum at (1, 1) from the usual start', async () => {
  const r = await search({ vars: [real(-2, 2), real(-2, 2)], start: [-1.2, 1], budget: 900, evaluate: async ([x, y]) => ({ f: (1 - x) ** 2 + 100 * (y - x * x) ** 2, c: [] }) });
  close(r.best.values[0], 1, 0.01, 'x'); close(r.best.values[1], 1, 0.02, 'y');
  assert.ok(r.best.f < 1e-4, `f ${r.best.f}`);
  assert.equal(r.stop, 'converged');
  assert.ok(r.history.every((h, i) => !i || h.f < r.history[i - 1].f), 'the history only improves');
});

test('a quadratic under a limit oblique to the variables: the optimum on the limit, from a start outside it', async () => {
  // min (x − 2)² + (y − 2)² with x + y ≤ 2: (1, 1), cost 2
  const r = await search({ vars: [real(-3, 3), real(-3, 3)], start: [2.5, 2.5], budget: 400, evaluate: async ([x, y]) => ({ f: (x - 2) ** 2 + (y - 2) ** 2, c: [x + y - 2] }) });
  assert.ok(r.start.h > 0 && r.best.h === 0, 'starts outside, ends inside');
  close(r.best.values[0], 1, 0.01, 'x'); close(r.best.values[1], 1, 0.01, 'y'); close(r.best.f, 2, 1e-3, 'cost');
  // and a curved one: min −x − 2y on the unit disc: (1, 2)/√5
  const d = await search({ vars: [real(-3, 3), real(-3, 3)], start: [0, 0], budget: 400, evaluate: async ([x, y]) => ({ f: -x - 2 * y, c: [x * x + y * y - 1] }) });
  close(d.best.values[0], 1 / Math.sqrt(5), 0.02, 'x'); close(d.best.values[1], 2 / Math.sqrt(5), 0.02, 'y'); close(d.best.f, -Math.sqrt(5), 1e-3, 'cost');
});

test('mixed variables: a continuous one, a whole number, a list of sizes and a category', async () => {
  // x follows n / 2, n wants 3.4 (so 3), the size wants 7 (of 2, 5, 8, 12: 8), and category b costs nothing
  const cost = { a: 1, b: 0, c: 0.5 };
  const r = await search({
    vars: [real(0, 5, 0.1), real(0, 10, 1), { values: [2, 5, 8, 12], ordered: true }, { values: ['a', 'b', 'c'] }], start: [5, 9, 2, 'a'], budget: 500,
    evaluate: async ([x, n, s, k]) => ({ f: (x - n / 2) ** 2 + (n - 3.4) ** 2 + 0.1 * (s - 7) ** 2 + cost[k] + (k === 'b' ? 0 : 0.2 * x), c: [] }),
  });
  assert.deepEqual(r.best.values, [1.5, 3, 8, 'b']);
  assert.ok(Number.isInteger(r.best.values[1]) && r.archive.every((a) => Number.isInteger(a.values[1]) && [2, 5, 8, 12].includes(a.values[2])), 'only lattice points are ever tried');
});

// A stand-in for a fin count and thickness under a pressure limit: the limit is a saw-tooth on the lattice, with
// local optima along it. The answer is checked against every lattice point.
const saw = ([N, t]) => { const gap = 100 / N - t; return gap <= 0.2 ? { h: Infinity } : { f: (1 / (N * (0.2 + 0.2 * t))) * (1 + 0.3 / gap) + 0.02 * gap, c: [(0.5 * N) / gap ** 2 / 6 - 1] }; };
test('a whole-number lattice with a saw-toothed limit: the brute-force optimum, from every seed, in a fraction of the solves', async () => {
  let brute = null, points = 0;
  for (let N = 5; N <= 60; N++) for (let k = 0; k <= 25; k++) { const v = [N, +(0.5 + 0.1 * k).toFixed(1)], r = saw(v); points++; if (r.c?.[0] <= 0 && (!brute || r.f < brute.f)) brute = { v, f: r.f }; }
  for (let seed = 1; seed <= 8; seed++) {
    const r = await search({ vars: [real(5, 60, 1), real(0.5, 3, 0.1)], start: [20, 1.2], budget: 300, seed, evaluate: async (v) => saw(v) });
    assert.deepEqual(r.best.values, brute.v, `seed ${seed}`);
    assert.equal(r.stop, 'converged');
    assert.ok(r.solves < points / 4, `${r.solves} solves against ${points} points`);
  }
});

test('three variables and two limits on a lattice of 30 576 points: the brute-force optimum', async () => {
  // the same stand-in with a fin height, its efficiency and a mass limit
  const sink = ([N, t, H]) => {
    const gap = 100 / N - t, m = (0.02 * H) / Math.sqrt(t);
    return gap <= 0.2 ? { h: Infinity } : { f: (1 / (((N * H) / 30) * (Math.tanh(m) / m) * (0.2 + 0.2 * t))) * (1 + 0.3 / gap) + 0.02 * gap, c: [(0.5 * N) / gap ** 2 / 6 - 1, (N * t * H) / 1500 - 1] };
  };
  let brute = null;
  for (let N = 5; N <= 60; N++) for (let k = 0; k <= 25; k++) for (let H = 10; H <= 50; H += 2) { const v = [N, +(0.5 + 0.1 * k).toFixed(1), H], r = sink(v); if (r.c?.every((g) => g <= 0) && (!brute || r.f < brute.f)) brute = { v, f: r.f }; }
  for (let seed = 1; seed <= 4; seed++) {
    const r = await search({ vars: [real(5, 60, 1), real(0.5, 3, 0.1), real(10, 50, 2)], start: [20, 1.2, 30], budget: 450, seed, evaluate: async (v) => sink(v) });
    assert.deepEqual(r.best.values, brute.v, `seed ${seed}`);
    assert.ok(r.solves < 450 && r.stop === 'converged', `${r.solves} solves, ${r.stop}`);
  }
});

test('the budget, the batch and the seed are kept; a small lattice is enumerated; a cancel stops it', async () => {
  let now = 0, most = 0, calls = 0;
  const slow = async (v) => { calls++; most = Math.max(most, ++now); await new Promise((r) => setImmediate(r)); now--; return saw(v); };
  const vars = [real(5, 60, 1), real(0.5, 3, 0.1)], a = await search({ vars, start: [20, 1.2], budget: 40, batch: 2, seed: 3, evaluate: slow });
  assert.equal(a.stop, 'budget');
  assert.ok(a.solves <= 40 && a.solves >= 38, `${a.solves} solves`);
  assert.equal(most, 2, 'two in flight at the most');
  assert.equal(calls, a.archive.length, 'no point is evaluated twice');
  const b = await search({ vars, start: [20, 1.2], budget: 40, batch: 2, seed: 3, evaluate: slow });
  assert.deepEqual(b.history, a.history, 'the same seed repeats the run');
  const c = await search({ vars, start: [20, 1.2], budget: 40, batch: 2, seed: 4, evaluate: slow });
  assert.notDeepEqual(c.archive.map((r) => r.x), a.archive.map((r) => r.x));
  // 6 × 3 points under a budget of 30: every one, once
  const all = await search({ vars: [real(20, 25, 1), real(1, 1.2, 0.1)], start: [20, 1.2], budget: 30, evaluate: async (v) => saw(v) });
  assert.equal(all.stop, 'exhaustive'); assert.equal(all.solves, 18);
  let n = 0;
  const cut = await search({ vars, start: [20, 1.2], budget: 300, cancelled: () => n > 20, evaluate: async (v) => { n++; return saw(v); } });
  assert.equal(cut.stop, 'cancelled');
  assert.ok(cut.best && cut.solves < 30);
  // points that can't be evaluated or that cost nothing don't count against the budget
  const free = await search({ vars, start: [20, 1.2], budget: 60, evaluate: async (v) => { const r = saw(v); return r.c ? r : { ...r, free: true }; } });
  assert.ok(free.archive.filter((r) => !r.free).length <= 60 && free.archive.length >= free.solves);
});

test('a catalog ranked: those that pass by cost, those that don\'t nearest first, the unsolvable left out', () => {
  // the same order as the search's own (better): feasible by cost, infeasible by how far each falls short
  const rows = { a: { fails: [], used: 0.9, f: 3 }, b: { fails: ['x'], used: 1.4, f: 1 }, c: { fails: [], used: 0.5, f: 2 }, d: { fails: ['x', 'y'], used: 1.1, f: 9 }, e: null };
  const { passing, failing, leftOut } = rank(Object.keys(rows), (k) => (rows[k] ? { name: k, ...rows[k] } : null), { cost: (r) => r.f });
  assert.deepEqual(passing.map((r) => r.name), ['c', 'a']); assert.deepEqual(failing.map((r) => r.name), ['d', 'b']); assert.deepEqual(leftOut, ['e']);
  const asSearch = [...passing, ...failing].map((r) => ({ f: r.f, h: r.fails.length ? r.used - 1 : 0 }));
  for (let i = 1; i < asSearch.length; i++) assert.ok(!better(asSearch[i], asSearch[i - 1]));
  // a list of costs compared in turn; infinities alike tie and fall to the next
  const order = byCost((r) => [r.p, r.q]), list = [{ p: 2, q: 1 }, { p: 1, q: 5 }, { p: 1, q: 3 }, { p: -Infinity, q: 2 }, { p: -Infinity, q: 1 }].sort(order);
  assert.deepEqual(list.map((r) => [r.p, r.q]), [[-Infinity, 1], [-Infinity, 2], [1, 3], [1, 5], [2, 1]]);
});
