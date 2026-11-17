// What to change in a joint: every single change a designer can make to it (the next thread size, the other pitch,
// the next grade, a bolt more or fewer, the preload aimed at, a more exact way of tightening, lubricated threads, the
// length, the thread run to the head, a washer; for a pin its diameter and its parts' sizes), each made alone, the
// rest of the design as it stands, and solved again. A fastener has no one catalog to rank: what helps depends on the
// check that governs, and a change that lifts one check can sink another (a stronger bolt carries more preload, which
// holds the joint from slipping and crushes the seat under the head), so every change is shown with both.
//   the factor on the loads: the least n of the checks on the applied loads, which need the design's safety factor
//   the factor at preload: the least n of the checks the bolt's own preload drives (PRELOAD_DRIVEN), which need 1
// A change the joint can't be solved with (a bolt too short for its nut) is left out, and so is one that moves
// neither factor by 2 %. A joint solves in microseconds: these are all solved as the page draws.
import { solveJoint } from '../../engine/joint/index.js';
import { rank } from '../optimize/rank.js';
import { NUT_FACTORS, SCATTER } from './design.js';
import { PIN_SIZES, SPRING_PINS } from './pins.js';
import { THREADS, threadNamed } from './threads.js';

// the checks the preload itself drives, by id (engine/joint/bolt): they need a factor of 1
export const PRELOAD_DRIVEN = ['tightening', 'tension', 'bearing'];
// the grades a bolt steps between: property classes (9.8 only from itself: it is rare), stainless, SAE
const LADDERS = [['4.6', '4.8', '5.8', '8.8', '10.9', '12.9'], ['A2-70', 'A2-80'], ['A4-70', 'A4-80'], ['sae2', 'sae5', 'sae8']];
// a step of preload aimed at (points of the proof load; a share of a torque or a preload), of a part's size, and
// what counts as a check moving
const SHARE = 10, STEP = 0.1, GROW = 1.25, MOVED = 0.02;

const least = (checks) => checks.reduce((a, c) => (!a || c.margin < a.margin ? c : a), null);

// A solved joint against its checks: n and required (the factor on the loads and what it needs; n is Infinity with
// no load), preload (the factor at preload, null for a pin), governs (the check to look at: the worst that fails,
// else the one on the loads), margin (the governing check's n over what it needs: 1 or more passes), used (its
// inverse: the most of any check's allowance taken, as lib/optimize/rank reads it) and fails ('load', 'preload': the
// kinds that fall short).
export function verdict(r) {
  const load = least(r.checks.filter((c) => !PRELOAD_DRIVEN.includes(c.id))), pre = least(r.checks.filter((c) => PRELOAD_DRIVEN.includes(c.id)));
  return {
    n: load ? load.n : Infinity, required: (load || r.governing).required, preload: pre ? pre.n : null,
    governs: (r.ok && load ? load : r.governing).label, margin: r.governing.margin, used: 1 / r.governing.margin,
    fails: [...(load && !load.ok ? ['load'] : []), ...(pre && !pre.ok ? ['preload'] : [])],
  };
}

// The design with a value at a dotted path ('bolt.tighten.percent'), a copy.
export function changed(design, path, value) {
  const d = structuredClone(design), keys = path.split('.');
  let o = d;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
  return d;
}

const round = (v, to) => Math.round(v / to) * to;
// the entries either side of the one at i
const beside = (list, i) => (i < 0 ? [] : [list[i + 1], list[i - 1]].filter((x) => x !== undefined));

// each: [lever, path, value]
function boltChanges(b) {
  const out = [], t = threadNamed(b.thread), tg = b.tighten;
  if (t) {
    const family = THREADS.filter((x) => x.series === t.series && x.fine === t.fine).sort((p, q) => p.d - q.d);
    for (const x of beside(family, family.indexOf(t))) out.push(['size', 'bolt.thread', x.name]);
    const other = THREADS.find((x) => x.series === t.series && x.fine !== t.fine && Math.abs(x.d - t.d) < 1e-6);
    if (other) out.push(['pitch', 'bolt.thread', other.name]);
  }
  const ladder = b.grade === '9.8' ? ['8.8', '9.8', '10.9'] : LADDERS.find((l) => l.includes(b.grade)) || [];
  for (const g of beside(ladder, ladder.indexOf(b.grade))) out.push(['grade', 'bolt.grade', g]);
  if (!b.pattern?.on) for (const n of [b.count + 1, b.count - 1]) if (n >= 1) out.push(['count', 'bolt.count', n]);
  if (tg.by === 'proof') { for (const p of [tg.percent + SHARE, tg.percent - SHARE]) if (p >= 1 && p <= 100) out.push(['preload', 'bolt.tighten.percent', p]); } else for (const k of [1 + STEP, 1 - STEP]) out.push(['preload', `bolt.tighten.${tg.by}`, +(tg[tg.by] * k).toPrecision(3)]);
  // a more exact way of tightening: the next of the list with less scatter
  const exact = SCATTER.filter((s) => s.scatter < tg.scatter - 1e-9)[0];
  if (exact) out.push(['method', 'bolt.tighten.scatter', exact.scatter]);
  if (tg.friction === 'nut') { const slick = NUT_FACTORS.filter((f) => f.K < tg.K - 1e-9)[0]; if (slick) out.push(['finish', 'bolt.tighten.K', slick.K]); }
  // lengths as they are sold: by 5 mm, or a quarter inch
  const by = t?.series === 'UN' ? 6.35 : 5, up = (Math.floor(b.length / by + 1e-9) + 1) * by, down = (Math.ceil(b.length / by - 1e-9) - 1) * by;
  for (const L of [up, down]) if (L > 0) out.push(['length', 'bolt.length', +L.toFixed(3)]);
  out.push(['threaded', 'bolt.fullThread', !b.fullThread]);
  // a plain washer bears on about two diameters
  const d = t ? t.d : b.custom?.d;
  if (d > 0 && (b.head ?? 1.5 * d) < 2 * d - 1e-9) out.push(['washer', 'bolt.head', +(2 * d).toFixed(2)]);
  return out;
}

function pinChanges(p) {
  const sizes = p.kind === 'spring' ? SPRING_PINS.map((s) => s.d) : PIN_SIZES;
  const out = beside(sizes, sizes.findIndex((d) => Math.abs(d - p.d) < 1e-6)).map((d) => ['size', 'pin.d', d]);
  // each part's thickness, width and distance to its end, a quarter more and a fifth less (to the half millimetre)
  for (const part of ['inner', 'outer']) {
    for (const dim of ['t', 'w', 'e']) for (const k of [GROW, 1 / GROW]) { const v = round(p[part][dim] * k, 0.5); if (v > 0 && v !== p[part][dim]) out.push([dim, `pin.${part}.${dim}`, v]); }
  }
  return out;
}

// the design solved, or null where it can't be
function tried(design) {
  try { return solveJoint(design); } catch (e) { if (!e.expose) throw e; return null; }
}

// Every single change to the design that moves a factor, each solved:
//   now      the design as it stands (its verdict)
//   passing  the changes that leave every check met, the most factor on the loads first
//   failing  the rest, the nearest to passing first
// each { lever (what is changed: 'size', 'pitch', 'grade', 'count', 'preload', 'method', 'finish', 'length',
// 'threaded', 'washer'; a pin's 'size', 't', 'w', 'e'), path and value (where it goes in the design), part (a pin's
// 'inner' | 'outer'), ...verdict }
export function designChanges(design) {
  const now = verdict(solveJoint(design));
  // a change is worth a row when it moves one of the two factors, or what the joint passes
  const differs = (a, b) => (Number.isFinite(a) || Number.isFinite(b)) && Math.abs(a - b) > MOVED * Math.abs(b);
  const moved = (v) => differs(v.n, now.n) || (v.preload !== null && differs(v.preload, now.preload)) || v.fails.join() !== now.fails.join();
  // ranked as every catalog is (lib/optimize/rank): those that pass by the most factor on the loads, then the margin
  const { passing, failing } = rank(design.kind === 'bolt' ? boltChanges(design.bolt) : pinChanges(design.pin), ([lever, path, value]) => {
    const r = tried(changed(design, path, value)), v = r && verdict(r);
    return v && moved(v) ? { lever, path, value, ...(design.kind === 'pin' && lever !== 'size' ? { part: path.split('.')[1] } : {}), ...v } : null;
  }, { cost: (r) => [-r.n, -r.margin] });
  return { now, passing, failing };
}
