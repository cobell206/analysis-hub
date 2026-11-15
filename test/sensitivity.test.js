// Which small change helps most (lib/thermal/sensitivity): the settings moved for each kind of design, the steps and
// the sides that can't be, how the solved sides are read and ranked, the page's own path through the solver, and one
// setting over a wider range (the page's curve).
// `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { quickSolve } from '../src/engine/thermal/index.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';
import { rangePlan, readTweaks, tweakPlan, tweakable } from '../src/lib/thermal/sensitivity.js';

const coarse = (changes = []) => ({ ...applyChanges(completeDesign(), changes), solver: { res: 'coarse' } });
const paths = (d) => tweakable(d).map((t) => t[0]);

test('the settings moved follow the fin type, the flow spec and the duct', () => {
  assert.deepEqual(paths(coarse()), ['fin.H', 'fin.N', 'fin.t', 'base.t', 'base.L', 'base.W', 'tim', 'coolant.U']);
  assert.deepEqual(paths(coarse([{ path: 'fin.type', value: 'pin-inline' }])).slice(0, 4), ['fin.H', 'fin.D', 'fin.nx', 'fin.ny']);
  assert.ok(paths(coarse([{ path: 'fin.type', value: 'strip' }])).includes('fin.Ls'));
  const fanOpen = paths(coarse([{ path: 'coolant.spec', value: 'fan' }, { path: 'coolant.duct', value: 'open' }]));
  assert.ok(['coolant.fan.Q', 'coolant.fan.dp', 'coolant.tip', 'coolant.side'].every((p) => fanOpen.includes(p)) && !fanOpen.includes('coolant.U'));
  assert.ok(paths(coarse([{ path: 'coolant.fluid', value: 'water' }])).includes('coolant.Q'));
});

test('steps: 10% of the value, whole numbers at least 1, stopped at a limit; a side that can\'t be solved says why', () => {
  const at = (plan, p) => plan.find((r) => r.path === p).sides.map((s) => s.value ?? s.why);
  const plan = tweakPlan(coarse());
  assert.deepEqual(at(plan, 'fin.H'), [31.5, 38.5]);
  assert.deepEqual(at(plan, 'fin.N'), [18, 22]);
  assert.deepEqual(at(plan, 'tim'), [0.09, 0.11]);
  assert.deepEqual(at(tweakPlan(coarse([{ path: 'base.t', value: 29 }])), 'base.t'), [26.1, 30], 'the higher side stops at the 30 mm limit');
  assert.deepEqual(at(tweakPlan(coarse([{ path: 'base.t', value: 30 }])), 'base.t'), [27, 'at its highest']);
  // 40 fins 2.2 mm thick on 100 mm: 0.3 mm gaps; 44 of them touch
  const tight = tweakPlan(coarse([{ path: 'fin.N', value: 40 }, { path: 'fin.t', value: 2.2 }]));
  const [down, up] = tight.find((r) => r.path === 'fin.N').sides;
  assert.ok(down.design && !up.design && up.value === 44 && up.why === 'the fins touch', JSON.stringify(up));
  // a zero setting moves a share of its range: 1% at a 10% step
  assert.deepEqual(at(tweakPlan(coarse([{ path: 'tim', value: 0 }])), 'tim'), ['at its lowest', 0.05]);
});

test('an agent\'s paths are checked against the design', () => {
  const d = coarse();
  assert.throws(() => tweakPlan(d, { paths: ['fin.D'] }), /doesn't apply/);
  assert.throws(() => tweakPlan(d, { paths: ['coolant.Q'] }), /set by velocity/);
  assert.throws(() => tweakPlan(d, { paths: ['coolant.tip'] }), /open duct/);
  assert.throws(() => tweakPlan(d, { paths: ['fin.type'] }), /isn't a number setting/);
  const [src] = tweakPlan(d, { paths: ['sources.0.x'] });
  assert.equal(src.label, 'Chip: center along the flow');
  assert.deepEqual(src.sides.map((s) => s.value), [45, 55]);
  assert.equal(tweakPlan(d, { paths: ['coolant.Tin'] })[0].value, 25, 'a condition can be moved when asked for');
});

test('reading: the better side, its gain, the slope across both sides, the verdicts and the order', () => {
  const row = (path, value, lo, hi) => ({ path, label: path, unit: '', value, sides: [lo, hi] });
  const plan = [
    row('a', 10, { dir: -1, value: 9, q: { T: 51 } }, { dir: 1, value: 11, q: { T: 49.5 } }), // higher helps 0.5
    row('b', 10, { dir: -1, value: 9, q: { T: 48 } }, { dir: 1, value: 11, q: { T: 50.5 } }), // lower helps 2
    row('c', 10, { dir: -1, value: 9, q: { T: 50.2 } }, { dir: 1, value: 11, q: { T: 50.1 } }), // both worse: at its best
    row('d', 10, { dir: -1, value: 9, q: { T: 50.4 } }, { dir: 1, value: 11, why: 'the fins touch' }), // the other side can't be
  ];
  const rows = readTweaks(plan, { T: 50 }, 'T');
  assert.deepEqual(rows.map((r) => [r.path, r.verdict, r.better]), [['b', 'better', -1], ['a', 'better', 1], ['c', 'best', 0], ['d', 'blocked', 0]]);
  assert.equal(rows[0].gain, 2);
  assert.equal(rows[1].perUnit.T, -0.75, 'central: (49.5 − 51) / 2');
  assert.ok(Math.abs(rows[3].perUnit.T + 0.4) < 1e-12, 'one-sided where only one side solved');
  // maximize: the sign turns
  assert.deepEqual(readTweaks(plan, { T: 50 }, 'T', -1).slice(0, 2).map((r) => [r.path, r.better, r.gain]), [['a', -1, 1], ['b', 1, 0.5]]);
});

test('the page\'s path: on the default sink more fins and taller fins help most, as the solver says either side', () => {
  const d = coarse(), at = quickSolve(d), plan = tweakPlan(d);
  for (const r of plan) for (const s of r.sides) if (s.design) s.q = quickSolve(s.design);
  const rows = readTweaks(plan, { Tpeak: at.Tpeak, dp: at.dp, mass: at.mass });
  assert.deepEqual(rows.slice(0, 2).map((r) => r.path), ['fin.N', 'fin.H']);
  assert.ok(rows.every((r, i) => !i || r.gain <= rows[i - 1].gain), 'in order of gain');
  const H = rows.find((r) => r.path === 'fin.H'), up = H.sides[1];
  assert.equal(H.better, 1);
  assert.ok(up.delta.Tpeak < -0.5 && up.delta.mass > 0, `taller: cooler and heavier (${up.delta.Tpeak}, ${up.delta.mass})`);
  const U = rows.find((r) => r.path === 'coolant.U');
  assert.ok(U.better === 1 && U.sides[1].delta.dp > 0 && U.sides[1].delta.mass === 0, 'faster air: cooler, more pressure drop, same mass');
  const tim = rows.find((r) => r.path === 'tim');
  assert.equal(tim.better, -1);
  assert.equal(tim.sides[0].delta.dp, 0);
});

test('a setting over its range: half to double with its own value among the points, whole numbers in whole steps, cut at a limit, a design that can\'t be saying why', () => {
  const d = coarse(), values = (plan) => plan.points.map((p) => p.value);
  const H = rangePlan(d, 'fin.H');
  assert.equal(H.points.length, 16);
  assert.deepEqual([H.points[0].value, H.points[15].value, H.label, H.unit], [17.5, 70, 'Fin height', 'mm']);
  const own = H.points.filter((p) => p.own);
  assert.ok(own.length === 1 && own[0].value === 35 && own[0].design === d);
  assert.ok(H.points.every((p) => p.design && p.design.fin.H === p.value));
  assert.deepEqual(values(rangePlan(d, 'fin.N')), Array.from({ length: 16 }, (_, k) => 10 + 2 * k));
  // 20 mm thick: 10 to 30, the limit, not 40
  assert.deepEqual(values(rangePlan(coarse([{ path: 'base.t', value: 20 }]), 'base.t')), Array.from({ length: 11 }, (_, k) => 10 + 2 * k));
  // 40 fins on 100 mm: 2.4 mm thick leaves 0.1 mm gaps
  const thick = rangePlan(coarse([{ path: 'fin.N', value: 40 }]), 'fin.t').points;
  assert.ok(thick[0].design && thick[14].design && thick[15].why === 'the fins touch', JSON.stringify(thick[15]));
  // a source keeps its name as written
  assert.equal(rangePlan(d, 'base.W').points[0].why, 'Chip hangs off the base');
  // at zero: the first tenth of its range in round steps
  assert.deepEqual(values(rangePlan(coarse([{ path: 'tim', value: 0 }]), 'tim')), [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5]);
  assert.throws(() => rangePlan(d, 'fin.D'), /doesn't apply/);
});
