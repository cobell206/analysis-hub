// The joint solver (src/engine/joint) against Shigley's Mechanical Engineering Design, chapter 8: the thread tables
// (8-1, 8-2), the members' stiffness of Example 8-2 and the pressure vessel of Example 8-4 (stiffnesses, the joint
// constant and the three safety factors), then the torque's parts, the scatter, a tapped hole's stripping, the pinned
// joint by hand and a bolt pattern against Example 8-7. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveJoint } from '../src/engine/joint/index.js';
import { frustum, memberStiffness } from '../src/engine/joint/bolt.js';
import { patternBolts, patternLoads } from '../src/engine/joint/pattern.js';
import { DEFAULT_DESIGN, designErrors, migrateJointDesign } from '../src/lib/joint/design.js';
import { GRADES, gradeOf } from '../src/lib/joint/grades.js';
import { MATERIALS } from '../src/lib/joint/materials.js';
import { PRELOAD_DRIVEN, changed, designChanges, verdict } from '../src/lib/joint/optimize.js';
import { SPRING_PINS } from '../src/lib/joint/pins.js';
import { THREADS, stripAreas, threadGeometry, threadLength, threadLimits, threadNamed, threadOf } from '../src/lib/joint/threads.js';
import { useJoint } from '../src/state/joint.js';

const IN = 25.4, LBF = 4.4482216152605, PSI = LBF / IN / IN, MLBF_IN = 1e6 * LBF / IN;
const design = (bolt = {}, top = {}) => { const d = structuredClone(DEFAULT_DESIGN); Object.assign(d.bolt, bolt); return Object.assign(d, top); };
const pinned = (pin = {}, top = {}) => { const d = structuredClone(DEFAULT_DESIGN); d.kind = 'pin'; Object.assign(d.pin, pin); return Object.assign(d, top); };
const close = (got, want, rel = 1e-9, what = '') => assert.ok(Math.abs(got - want) <= rel * Math.max(Math.abs(want), 1e-12), `${what}: ${got} vs ${want}`);
const checkOf = (r, id) => r.checks.find((c) => c.id === id);

test('thread areas: Shigley Tables 8-1 and 8-2', () => {
  // [name, tensile stress area, root area] in mm², then in in²
  for (const [name, At, Ar] of [['M6', 20.1, 17.9], ['M10', 58.0, 52.3], ['M12', 84.3, 76.3], ['M20', 245, 225], ['M10×1.25', 61.2, 56.3], ['M24×2', 384, 365]]) {
    const t = threadOf({ thread: name });
    close(t.At, At, 4e-3, `${name} At`); close(t.Ar, Ar, 4e-3, `${name} Ar`);
  }
  for (const [name, At, Ar] of [['1/4-20', 0.0318, 0.0269], ['1/2-13', 0.1419, 0.1257], ['5/8-11', 0.226, 0.202], ['1-8', 0.606, 0.551], ['1/4-28', 0.0364, 0.0326], ['#10-32', 0.02, 0.0175]]) {
    const t = threadOf({ thread: name });
    close(t.At / IN / IN, At, 4e-3, `${name} At`); close(t.Ar / IN / IN, Ar, 4e-3, `${name} Ar`);
  }
});

test('the thread catalogue: every size is found by its name however it is typed', () => {
  assert.equal(new Set(THREADS.map((t) => t.name)).size, THREADS.length);
  assert.equal(threadNamed('m10x1.25').name, 'M10×1.25');
  assert.equal(threadNamed(' M 8 ').name, 'M8');
  assert.equal(threadNamed('M11'), null);
  for (const t of THREADS) assert.ok(t.hole > t.d && t.hole < 1.25 * t.d, `${t.name}: its clearance hole`);
  // the standard thread length: 2d + 6 to 125 mm, and a short bolt is threaded to its head
  assert.equal(threadLength(threadNamed('M10'), 60), 26);
  assert.equal(threadLength(threadNamed('M10'), 150), 32);
  assert.equal(threadLength(threadNamed('M10'), 20), 20);
  close(threadLength(threadNamed('5/8-11'), 2.25 * IN) / IN, 1.5);
});

test('thread limits at 6g/6H: ISO 965 for M10', () => {
  const k = threadLimits(threadGeometry({ d: 10, P: 1.5 }));
  // the tables: major 9.732, pitch 8.862 (the bolt's least), minor 8.676 and pitch 9.206 (the nut's most)
  for (const [got, want] of [[k.dMin, 9.732], [k.d2Min, 8.862], [k.D1Max, 8.676], [k.D2Max, 9.206]]) assert.ok(Math.abs(got - want) < 0.01, `${got} vs ${want}`);
  // with no tolerance the areas are 0.75 and 0.875 of a pitch thick at their diameters: the limits take some off
  const a = stripAreas(threadGeometry({ d: 10, P: 1.5 })), g = threadGeometry({ d: 10, P: 1.5 });
  assert.ok(a.external < 0.75 * Math.PI * g.D1 && a.external > 0.7 * 0.75 * Math.PI * g.D1);
  assert.ok(a.internal < 0.875 * Math.PI * 10 && a.internal > 0.7 * 0.875 * Math.PI * 10);
});

test('bolt grades: the strengths by size, and every material has a tensile strength', () => {
  assert.deepEqual(gradeOf({ grade: '8.8' }, 10), { label: 'Class 8.8', E: 207, Sp: 580, Sy: 640, Su: 800 });
  assert.equal(gradeOf({ grade: '8.8' }, 20).Sp, 600);
  close(gradeOf({ grade: 'sae5' }, 0.5 * IN).Sp, 85e3 * PSI, 1e-6);
  close(gradeOf({ grade: 'sae5' }, 1.25 * IN).Sp, 74e3 * PSI, 1e-6);
  for (const [k, g] of Object.entries(GRADES)) if (k !== 'custom') for (const r of g.rows) assert.ok(r.Sp < r.Sy && r.Sy < r.Su, `${k}: proof under yield under tensile`);
  for (const [k, m] of Object.entries(MATERIALS)) if (k !== 'custom') assert.ok(m.Su > m.Sy && m.E > 0, `${k}: tensile strength over yield`);
});

test('member stiffness: Shigley Example 8-2 (steel on cast iron) and the closed form for one material', () => {
  // a 1/2 in bolt through a washer and steel plate (0.595 in, 30 Mpsi) and a cast iron plate (0.75 in, 14.5 Mpsi)
  const r = memberStiffness([{ t: 0.595 * IN, E: 30e6 * PSI }, { t: 0.75 * IN, E: 14.5e6 * PSI }], 0.5 * IN, 0.75 * IN);
  assert.deepEqual(r.pieces.map((p) => +(p.k / MLBF_IN).toFixed(2)), [30.8, 285.57, 14.15]);
  close(r.km / MLBF_IN, 9.378, 1e-4);
  // one material, two equal frusta back to back (Eq. 8-22)
  const E = 207000, d = 12, l = 40, km = 0.5774 * Math.PI * E * d / (2 * Math.log(5 * (0.5774 * l + 0.5 * d) / (0.5774 * l + 2.5 * d)));
  close(memberStiffness([{ t: 15, E }, { t: 25, E }], d, 1.5 * d).km, km, 1e-4);
  close(1 / (2 / frustum(E, d, 1.5 * d, l / 2)), km, 1e-4);
});

// Shigley Example 8-4: a cast iron pressure vessel (14 Mpsi), two 3/4 in flanges, 5/8 in-11 UNC × 2 1/4 in grade 5
// bolts at 75 % of proof, 36 kip between six of them
const vessel = () => {
  const ci = { material: 'custom', E: 14e6 * PSI / 1000, Sy: 200, Su: 300, t: 0.75 * IN };
  const d = design({ thread: '5/8-11', grade: 'custom', customGrade: { Sp: 85e3 * PSI, Sy: 92e3 * PSI, Su: 120e3 * PSI, E: 30e6 * PSI / 1000 }, length: 2.25 * IN, members: [ci, { ...ci }], count: 6, load: { axial: 36000 * LBF, shear: 0 } });
  Object.assign(d.bolt.tighten, { by: 'proof', percent: 75, scatter: 0 });
  return d;
};

test('Shigley Example 8-4: stiffnesses, the joint constant and the safety factors', () => {
  const r = solveJoint(vessel());
  close(r.geometry.ld / IN, 0.75, 1e-9); close(r.geometry.lt / IN, 0.75, 1e-9);
  close(r.stiffness.kb / MLBF_IN, 5.21, 2e-3, 'kb');
  close(r.stiffness.km / MLBF_IN, 8.95, 2e-3, 'km');
  close(r.stiffness.C, 0.368, 2e-3, 'C');
  close(r.preload.nominal / LBF, 14400, 2e-3, 'preload');
  close(checkOf(r, 'overload').n, 2.18, 3e-3, 'load factor');
  close(checkOf(r, 'tension').n, 1.16, 5e-3, 'yield factor');
  close(checkOf(r, 'separation').n, 3.80, 3e-3, 'separation factor');
  // with no transverse load there is no slip or shear check
  assert.equal(checkOf(r, 'slip'), undefined);
  assert.equal(checkOf(r, 'shear'), undefined);
});

test('torque: its three parts add up, and a nut factor and its friction give each other', () => {
  const r = solveJoint(design()), q = r.torque, t = r.thread;
  close(q.pitch + q.thread + q.head, q.total, 1e-12);
  close(q.total * 1000, 0.2 * t.d * r.preload.nominal, 1e-12);
  close(q.pitch * 1000, r.preload.nominal * t.P / (2 * Math.PI), 1e-12);
  // the same friction typed as coefficients gives the nut factor back
  const d = design();
  Object.assign(d.bolt.tighten, { friction: 'coefficients', muThread: q.muThread, muHead: q.muHead });
  close(solveJoint(d).torque.K, 0.2, 1e-12);
  // about a tenth of the torque stretches the bolt (Shigley: K = 0.2 at a friction of 0.15)
  assert.ok(q.pitch / q.total > 0.08 && q.pitch / q.total < 0.15);
  assert.ok(Math.abs(q.muThread - 0.15) < 0.01);
  // tightened by torque, or by preload, to the same point
  const byTorque = design(); Object.assign(byTorque.bolt.tighten, { by: 'torque', torque: q.total });
  close(solveJoint(byTorque).preload.nominal, r.preload.nominal, 1e-12);
  const byPreload = design(); Object.assign(byPreload.bolt.tighten, { by: 'preload', preload: r.preload.nominal });
  close(solveJoint(byPreload).torque.total, q.total, 1e-12);
});

test('scatter: yield at the highest preload, separation and slip at the lowest', () => {
  const at = (scatter) => { const d = design(); d.bolt.tighten.scatter = scatter; return solveJoint(d); };
  const r0 = at(0), r = at(25), C = r.stiffness.C, P = 8000, V = 1000;
  close(r.preload.max, 1.25 * r0.preload.nominal); close(r.preload.min, 0.75 * r0.preload.nominal);
  close(r.stiffness.C, r0.stiffness.C);
  close(checkOf(r, 'tension').n, r.preload.proof / (r.preload.max + C * P));
  close(checkOf(r, 'overload').n, (r.preload.proof - r.preload.max) / (C * P));
  close(checkOf(r, 'separation').n, r.preload.min / ((1 - C) * P));
  close(checkOf(r, 'slip').n, 0.2 * (r.preload.min - (1 - C) * P) / V);
  close(r.force.separation, r.preload.min / (1 - C));
  for (const id of ['tightening', 'tension', 'overload', 'separation', 'slip']) assert.ok(checkOf(r, id).n < checkOf(r0, id).n, id);
  // the tightening check by hand: tension and the threads' torsion on the stress area's diameter
  const t = r.thread, ds = Math.sqrt(4 * t.At / Math.PI), Tth = r.preload.max * (t.P / (2 * Math.PI) + r.torque.muThread * t.d2 / (2 * Math.cos(Math.PI / 6)));
  close(checkOf(r, 'tightening').demand, Math.hypot(r.preload.max / t.At, Math.sqrt(3) * 16 * Tth / (Math.PI * ds ** 3)));
});

test('the required factor: on the applied loads, not on the preload\'s own checks', () => {
  const r = solveJoint(design({}, { safety: 3 }));
  for (const c of r.checks) assert.equal(c.required, ['tightening', 'tension', 'bearing'].includes(c.id) ? 1 : 3, c.id);
  assert.equal(r.governing.id, 'slip');
  assert.equal(r.ok, false);
  assert.equal(solveJoint(design()).ok, true);
});

test('bolt shear: through the shank or the threads, by where the interface is', () => {
  // M10 × 40 has a 14 mm shank. The stock M10 × 35 has a 9 mm shank, so its 10 mm interface crosses the threads.
  const shank = solveJoint(design({ length: 40 })), c = checkOf(shank, 'shear');
  assert.equal(c.threads, false);
  close(c.demand, 1000 / shank.thread.Ad);
  close(c.capacity, 580 / Math.sqrt(3));
  const threads = solveJoint(design());
  assert.equal(checkOf(threads, 'shear').threads, true);
  close(checkOf(threads, 'shear').demand, 1000 / threads.thread.Ar);
  assert.equal(solveJoint(design({ fullThread: true })).geometry.shank, 0);
});

test('the stock bolted joint passes with a nut or with the last plate tapped', () => {
  const nut = solveJoint(DEFAULT_DESIGN), tapped = solveJoint(design({ fastening: 'tapped' }));
  for (const r of [nut, tapped]) {
    assert.ok(r.ok, r.checks.filter((c) => !c.ok).map((c) => c.label).join(', '));
    assert.deepEqual(r.flags, []);
    close(r.geometry.LT, 2 * 10 + 6);
    close(r.geometry.shank, 35 - (2 * 10 + 6));
  }
  close(nut.geometry.grip, 20);
  assert.ok(DEFAULT_DESIGN.bolt.length - nut.geometry.grip >= 0.8 * 10);
  close(tapped.geometry.clamped, 10);
  close(tapped.geometry.grip, 10 + 10 / 2);
  close(tapped.geometry.engagement, 10);
  const strip = checkOf(tapped, 'strip');
  assert.equal(strip.mode, 'internal');
  close(strip.capacity, 0.6 * 400 * stripAreas(tapped.thread).internal * 10);
  close(strip.n, strip.capacity / tapped.force.bolt);
  assert.ok(strip.n >= strip.required);
  assert.ok(tapped.geometry.engagement >= tapped.strip.needed);
});

test('a tapped hole: the grip, stripping and the engagement the screw needs', () => {
  const d = design({ fastening: 'tapped', members: [{ material: 'a36', t: 10 }, { material: 'al6061', t: 15 }], length: 25 });
  const r = solveJoint(d), t = r.thread, a = stripAreas(t), c = checkOf(r, 'strip');
  // 15 mm engaged: the grip ends half a diameter into the tapped plate
  close(r.geometry.engagement, 15); close(r.geometry.grip, 15);
  close(r.strip.internal, 0.6 * 310 * a.internal * 15);
  close(r.strip.external, 0.6 * 800 * a.external * 15);
  assert.equal(r.strip.mode, 'internal');
  close(checkOf(r, 'bearing').capacity, 400);
  close(c.capacity, r.strip.internal); close(c.demand, r.force.bolt);
  // the screw breaks first once the hole's threads carry its tensile strength
  close(r.strip.needed, 800 * t.At / (0.6 * 310 * a.internal));
  assert.ok(r.strip.needed > 10 && r.strip.needed < 15, 'about 1.2 diameters in 6061-T6');
  assert.ok(!r.flags.some((f) => /strip/.test(f)));
  // a short engagement strips first, and says so; into steel the screw's own threads go first
  const short = solveJoint(changed(d, 'bolt.length', 17));
  // under a diameter engaged, the grip ends half the engagement into the plate, not past the screw's end
  close(short.geometry.engagement, 7); close(short.geometry.grip, 13.5);
  assert.ok(short.geometry.grip <= 17);
  assert.ok(short.flags.some((f) => /strip before the screw breaks/.test(f)));
  assert.equal(checkOf(short, 'strip').ok, false);
  const steel = solveJoint(changed(d, 'bolt.members.1.material', 'st4140'));
  close(steel.strip.internal, 0.6 * 1020 * a.internal * 15);
  assert.equal(steel.strip.mode, 'external');
});

test('a thin engagement shortens the grip: half the engagement, never past the screw\'s end', () => {
  // 6 mm into a 20 mm tapped plate: Table 8-7's half diameter would put the grip 1 mm past the screw's end
  const r = solveJoint(design({ fastening: 'tapped', members: [{ material: 'a36', t: 10 }, { material: 'a36', t: 20 }], length: 16 }));
  close(r.geometry.engagement, 6); close(r.geometry.grip, 13);
  const k = r.stiffness.pieces.at(-1);
  close(k.z1, 13);
});

test('a protruding screw engages only the tapped plate and its shear planes stop at the plate interfaces', () => {
  const members = [{ material: 'a36', t: 4 }, { material: 'st4140', t: 6 }, { material: 'al6061', t: 6 }];
  const r = solveJoint(design({ fastening: 'tapped', members, length: 32 }));
  close(r.geometry.clamped, 10); close(r.geometry.engagement, 6); close(r.geometry.grip, 13);
  close(r.strip.internal, 0.6 * 310 * stripAreas(r.thread).internal * 6);
  assert.deepEqual(r.geometry.planes, [{ z: 4, threads: false }, { z: 10, threads: true }]);
  const k = r.stiffness.pieces.at(-1);
  close(k.z0, 10); close(k.z1, 13);
  close(k.k, frustum(MATERIALS.al6061.E * 1000, 10, 15, 3));
});

test('a legacy tapped design preserves the old engagement, grip, stiffness and stripping', () => {
  const tapped = { material: 'custom', E: 71, Sy: 260, Su: 320 };
  const members = [{ material: 'a36', t: 8 }, { material: 'st4140', t: 4 }];
  const legacy = design({ fastening: 'tapped', members, tapped, length: 20 });
  const migrated = migrateJointDesign(legacy), r = solveJoint(migrated);
  assert.deepEqual(migrated.bolt.members, [...members, { ...tapped, t: 8 }]);
  assert.equal(Object.hasOwn(migrated.bolt, 'tapped'), false);
  assert.equal(legacy.bolt.tapped, tapped);
  assert.equal(legacy.bolt.members.length, 2);

  // Old model: 12 mm clamped, 8 mm engaged, 16 mm grip. The cone halves meet at the first interface.
  const t = threadOf(legacy.bolt), a = stripAreas(t), E = 207000, D = 15, d = 10;
  const kb = t.At * E / 16;
  const km = 1 / (1 / frustum(MATERIALS.a36.E * 1000, d, D, 8)
    + 1 / frustum(MATERIALS.st4140.E * 1000, d, D + 8 * Math.tan(Math.PI / 6), 4)
    + 1 / frustum(tapped.E * 1000, d, D, 4));
  const Fb = 1.25 * 0.65 * 580 * t.At + kb / (kb + km) * 8000;
  const strip = Math.min(0.6 * 800 * a.external, 0.6 * tapped.Su * a.internal) * 8;
  close(r.geometry.engagement, 8); close(r.geometry.grip, 16);
  close(r.stiffness.kb, kb); close(r.stiffness.km, km); close(r.force.bolt, Fb);
  close(checkOf(r, 'strip').capacity, strip); close(checkOf(r, 'strip').n, strip / Fb);
  assert.deepEqual(r.geometry.planes, [{ z: 8, threads: true }, { z: 12, threads: true }]);
});

test('migration is idempotent, preserves a six-plate clamp and drops the legacy nut material', () => {
  const members = Array.from({ length: 6 }, () => ({ material: 'a36', t: 4 }));
  const tapped = { material: 'al6061' }, legacy = design({ fastening: 'tapped', members, tapped, length: 33 });
  const migrated = migrateJointDesign(legacy);
  assert.equal(migrateJointDesign(migrated), migrated);
  assert.equal(migrated.bolt.members.length, 7);
  close(solveJoint(migrated).geometry.engagement, 9);
  assert.ok(migrateJointDesign(changed(legacy, 'bolt.length', 20)).bolt.members.at(-1).t > 0);
  const nut = migrateJointDesign(design({ tapped }));
  assert.deepEqual(nut, DEFAULT_DESIGN);
  assert.equal(migrateJointDesign(nut), nut);
});

test('the Fasteners store switches fastening with the same plates, adds above the tapped plate and keeps two', (t) => {
  const { load, set, addPlate, removePlate } = useJoint.getState();
  t.after(() => useJoint.getState().reset());
  const members = [{ material: 'a36', t: 10 }, { material: 'al6061', t: 8 }];
  const current = () => useJoint.getState().design;
  load(design({ members, length: 25 }));
  close(solveJoint(current()).geometry.clamped, 18);
  set('bolt.fastening', 'tapped');
  assert.deepEqual(current().bolt.members, members);
  close(solveJoint(current()).geometry.clamped, 10);
  set('bolt.fastening', 'nut');
  assert.deepEqual(current().bolt.members, members);
  set('bolt.fastening', 'tapped');
  addPlate();
  assert.deepEqual(current().bolt.members, [members[0], members[0], members[1]]);
  removePlate(1); removePlate(1);
  assert.deepEqual(current().bolt.members, members);
});

test('browser startup and opening a saved calculation migrate before applying defaults', async (t) => {
  const legacy = { bolt: { fastening: 'tapped', length: 18, members: [{ material: 'a36', t: 10 }], tapped: { material: 'al6061' } } };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map([['analysis-joint-v1', JSON.stringify(legacy)]]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  t.after(() => { if (saved) Object.defineProperty(globalThis, 'localStorage', saved); else delete globalThis.localStorage; });
  const { useJoint: startup } = await import('../src/state/joint.js?startup');
  const migrated = startup.getState().design;
  assert.equal(Object.hasOwn(migrated.bolt, 'tapped'), false);
  assert.equal(migrated.bolt.members.at(-1).material, 'al6061');
  close(solveJoint(migrated).geometry.engagement, 8);
  startup.getState().reset();
  startup.getState().load(legacy);
  assert.deepEqual(startup.getState().design, migrated);
  assert.deepEqual(JSON.parse(storage.get('analysis-joint-v1')), migrated);
});

test('flags: past proof, parting and slipping', () => {
  const hot = design(); hot.bolt.tighten.percent = 90;
  assert.ok(solveJoint(hot).flags.some((f) => /past its proof load/.test(f)));
  assert.ok(solveJoint(design({ load: { axial: 60000, shear: 0 } })).flags.some((f) => /plates part/.test(f)));
  assert.ok(solveJoint(design({ load: { axial: 0, shear: 9000 } })).flags.some((f) => /slips/.test(f)));
  assert.deepEqual(solveJoint(design()).flags, []);
});

test('the pinned joint, by hand', () => {
  // 10 kN on a 10 mm pin of 4140 (655 MPa) through a 12 mm tongue between two 6 mm ears of A36, 0.5 mm gaps
  const r = solveJoint(pinned()), A = Math.PI * 25, c = (id) => checkOf(r, id);
  close(c('pinShear').demand, 10000 / (2 * A)); close(c('pinShear').capacity, 655 / Math.sqrt(3));
  close(r.moment, 5000 * (3 + 0.5 + 3));
  close(c('pinBending').demand, 32 * 32500 / (Math.PI * 1000));
  close(c('bearingInner').demand, 10000 / (10 * 12)); close(c('bearingOuter').demand, 5000 / (10 * 6));
  close(c('bearingInner').capacity, 250);
  close(c('tensionInner').demand, 10000 / ((30 - 10.1) * 12));
  const phi = 55 * 10 / 10.1 * Math.PI / 180, Av = 2 * 12 * (18 - 5.05 + 5 * (1 - Math.cos(phi)));
  close(c('tearoutInner').demand, 10000 / Av); close(c('tearoutInner').capacity, 250 / Math.sqrt(3));
  assert.equal(r.governing.id, 'pinBending');
  assert.ok(r.ok);
  for (const k of r.checks) assert.equal(k.required, 1.5);
});

test('single shear and spring pins', () => {
  const single = solveJoint(pinned({ shear: 'single' }));
  close(checkOf(single, 'pinShear').demand, 10000 / (Math.PI * 25));
  assert.equal(checkOf(single, 'pinBending'), undefined);
  close(checkOf(single, 'bearingOuter').demand, 10000 / (10 * 6));
  assert.ok(single.unchecked.some((u) => /single shear/.test(u)));
  // a 10 mm spring pin breaks at 70.16 kN in double shear, half of that in single
  const spring = solveJoint(pinned({ kind: 'spring' })), c = checkOf(spring, 'pinShear');
  close(c.capacity, 70160); close(c.demand, 10000); assert.equal(c.unit, 'N');
  close(checkOf(solveJoint(pinned({ kind: 'spring', shear: 'single' })), 'pinShear').capacity, 35080);
  assert.match(designErrors(pinned({ kind: 'spring', d: 11 })).join(' '), /No spring pin/);
  // every spring pin's load is about 700 MPa on its tube section, the standard's own rule
  for (const p of SPRING_PINS) close(p.doubleShear / 2 / (Math.PI / 4 * (p.d ** 2 - (p.d - 2 * p.wall) ** 2)), 698, 0.01, `${p.d} mm`);
});

test('design errors, as sentences', () => {
  assert.deepEqual(designErrors(DEFAULT_DESIGN), []);
  assert.deepEqual(designErrors(pinned()), []);
  assert.match(designErrors(design({ thread: 'M11' })).join(' '), /Unknown thread/);
  assert.match(designErrors(design({ length: 15 })).join(' '), /too short to reach through/);
  assert.match(designErrors(design({ length: 150 })).join(' '), /nut runs out of thread/);
  assert.deepEqual(designErrors(design({ length: 40, fastening: 'tapped' })), ['The unthreaded shank reaches into the tapped plate. Use a shorter screw or one threaded to its head.']);
  for (const fastening of ['nut', 'tapped']) assert.match(designErrors(design({ fastening, members: [{ material: 'a36', t: 10 }] })).join(' '), /2–7 plates/);
  assert.match(designErrors(design({ load: { axial: -1, shear: 0 } })).join(' '), /can't be negative/);
  assert.match(designErrors(design({ members: [{ material: 'custom', t: 10 }, { material: 'a36', t: 10 }] })).join(' '), /Plate 1 needs/);
  assert.match(designErrors(design({}, { safety: 0.5 })).join(' '), /safety factor/);
  assert.match(designErrors(pinned({ inner: { material: 'a36', t: 12, w: 9, e: 18 } })).join(' '), /wider than the hole/);
  assert.throws(() => solveJoint(design({ grade: 'nope' })), /Unknown bolt grade/);
});

test('a bolt pattern: Shigley Example 8-7 (eccentric shear) and a tipping load by hand', () => {
  // four bolts at (±75, ±60) mm, 16 kN downward 425 mm from their centroid: 21.0 kN on the near pair, 14.8 kN on the far
  const p = { on: true, layout: 'grid', nx: 2, ny: 2, sx: 150, sy: 120, x: 425, y: 0, h: 0, angle: 270 };
  const r = patternLoads(p, 0, 16000), at = (x, y) => r.bolts.find((q) => q.x === x && q.y === y);
  close(r.moments.Mz, -16000 * 425);
  close(at(75, 60).shear, 21000, 2e-3); close(at(75, -60).shear, 21000, 2e-3);
  close(at(-75, 60).shear, 14800, 2e-3); close(at(-75, -60).shear, 14800, 2e-3);
  close(r.worst.shear, Math.hypot(4000 + 6.8e6 * 75 / (4 * 9225), 6.8e6 * 60 / (4 * 9225)));
  // the bolts' forces balance the load and its moment
  close(r.bolts.reduce((s, q) => s + q.vy, 0), -16000);
  assert.ok(Math.abs(r.bolts.reduce((s, q) => s + q.vx, 0)) < 1e-6);
  close(r.bolts.reduce((s, q) => s + (q.x * q.vy - q.y * q.vx), 0), -16000 * 425);

  // an axial load off the centre: P/n + P·e·x / Σx² on the near bolts, and the far ones carry none of a large offset
  const tip = patternLoads({ ...p, x: 50, angle: 0 }, 12000, 0);
  close(tip.bolts.find((q) => q.x === 75).axial, 3000 + 12000 * 50 * 75 / (4 * 5625));
  close(tip.bolts.find((q) => q.x === -75).axial, 3000 - 12000 * 50 * 75 / (4 * 5625));
  assert.equal(patternLoads({ ...p, x: 200, angle: 0 }, 12000, 0).bolts.find((q) => q.x === -75).axial, 0);
  // a transverse load above the joint's face tips it: the bolts behind the push are pulled
  const over = patternLoads({ ...p, x: 0, h: 100, angle: 0 }, 0, 9000);
  close(over.bolts.find((q) => q.x === -75).axial, 9000 * 100 * 75 / (4 * 5625));
  assert.equal(over.bolts.find((q) => q.x === 75).axial, 0);
  // at the centre with no height, an equal share; six on a circle; bolts in a line can't take a moment about it
  for (const q of patternLoads({ ...p, x: 0 }, 8000, 2000).bolts) { close(q.axial, 2000); close(q.shear, 500); }
  assert.equal(patternBolts({ layout: 'circle', n: 6, D: 80 }).length, 6);
  close(Math.hypot(...patternBolts({ layout: 'circle', n: 6, D: 80 })[4]), 40);
  assert.equal(patternLoads({ on: true, layout: 'grid', nx: 3, ny: 1, sx: 40, sy: 40, x: 0, y: 30, h: 0, angle: 0 }, 5000, 0).line, true);
});

test('a bolt pattern in the joint: the worst bolt\'s loads are the checks\' loads', () => {
  const pattern = { ...DEFAULT_DESIGN.bolt.pattern, on: true, sx: 150, sy: 120, x: 425, angle: 270 };
  const r = solveJoint(design({ pattern, load: { axial: 0, shear: 16000 }, thread: 'M16', length: 50 }));
  close(r.load.shear, 21000, 2e-3);
  close(checkOf(r, 'slip').demand, r.pattern.worst.shear);
  assert.equal(r.pattern.bolts.length, 4);
  assert.ok(r.unchecked.some((u) => /rigid plate/.test(u)));
  // off, the count shares the loads equally, and the pattern is not reported
  const even = solveJoint(design({ count: 4, load: { axial: 0, shear: 16000 }, thread: 'M16', length: 50 }));
  close(even.load.shear, 4000); assert.equal(even.pattern, null);
  assert.match(designErrors(design({ pattern: { ...pattern, nx: 0 } })).join(' '), /grid of bolts/);
});

test('design changes: each single change to the joint, solved again', () => {
  // the default bolted joint: every row is the solver's own answer for the design with that one value changed
  const d = design(), base = solveJoint(d), { now, passing, failing } = designChanges(d), rows = [...passing, ...failing];
  assert.deepEqual(now, verdict(base)); assert.deepEqual(now.fails, []);
  const loads = (r) => Math.min(...r.checks.filter((c) => !PRELOAD_DRIVEN.includes(c.id)).map((c) => c.n));
  const preload = (r) => Math.min(...r.checks.filter((c) => PRELOAD_DRIVEN.includes(c.id)).map((c) => c.n));
  close(now.n, loads(base)); close(now.preload, preload(base)); assert.equal(now.governs, 'Slip'); assert.equal(now.required, 1.5);
  for (const row of rows) {
    const r = solveJoint(changed(d, row.path, row.value));
    close(row.n, loads(r)); close(row.preload, preload(r)); close(row.margin, r.governing.margin);
    assert.equal(row.fails.length === 0, r.ok, row.path); assert.equal(row.fails.includes('load'), loads(r) < 1.5); assert.equal(row.fails.includes('preload'), preload(r) < 1);
    // a change that moves neither factor is left out
    assert.ok(Math.abs(row.n - now.n) > 0.02 * now.n || Math.abs(row.preload - now.preload) > 0.02 * now.preload, row.path);
  }
  assert.deepEqual(changed(d, 'bolt.tighten.percent', 75).bolt.tighten.percent, 75); assert.equal(d.bolt.tighten.percent, 65);
  // the most factor on the loads first; of those that fall short, the nearest first
  for (let i = 1; i < passing.length; i++) assert.ok(passing[i].n <= passing[i - 1].n);
  for (let i = 1; i < failing.length; i++) assert.ok(failing[i].margin <= failing[i - 1].margin);
  const row = (lever, value) => rows.find((r) => r.lever === lever && r.value === value);
  // one step each way of each lever
  for (const [lever, value] of [['size', 'M12'], ['size', 'M8'], ['pitch', 'M10×1.25'], ['grade', '10.9'], ['grade', '5.8'], ['count', 2], ['preload', 75], ['preload', 55], ['method', 15], ['finish', 0.18], ['washer', 20]]) assert.ok(row(lever, value), `${lever} ${value}`);
  // The changes to shank length at 30 mm, 40 mm or with full thread move the slip factor by less than 2 %.
  assert.ok(!rows.some((r) => r.lever === 'length' || r.lever === 'threaded'));
  const longerNut = designChanges(design({ length: 40 }));
  assert.ok(longerNut.passing.some((r) => r.lever === 'threaded' && r.value === true));
  // M8 slips; a second bolt halves each one's load; fine pitch holds a little more (its stress area is 6 % more)
  assert.deepEqual(row('size', 'M8').fails, ['load']); assert.equal(row('size', 'M8').governs, 'Slip');
  assert.ok(passing.includes(row('count', 2)) && row('count', 2).n > 2 * now.n);
  assert.ok(row('pitch', 'M10×1.25').n > now.n && row('pitch', 'M10×1.25').n < 1.15 * now.n);
  // a stronger class is tightened harder: it holds the loads better and crushes the seat under the head
  const strong = row('grade', '10.9');
  assert.ok(strong.n > now.n); assert.deepEqual(strong.fails, ['preload']); assert.equal(strong.governs, 'Bearing under the head and nut');
  // a washer spreads it
  assert.ok(row('washer', 20).preload > now.preload);

  // a longer screw improves stripping up to the tapped plate's thickness
  const t = design({ fastening: 'tapped', members: [d.bolt.members[0], { material: 'al6061', t: 10 }], length: 18, load: { axial: 12000, shear: 0 } }), tapped = designChanges(t);
  assert.equal(tapped.now.governs, 'Thread stripping');
  const longer = [...tapped.passing, ...tapped.failing].find((r) => r.lever === 'length' && r.value === 20);
  assert.ok(longer && longer.margin > tapped.now.margin);
  const full = designChanges(changed(t, 'bolt.length', 20));
  assert.ok(![...full.passing, ...full.failing].some((r) => r.lever === 'length' && r.value === 25));
  assert.ok([...tapped.passing, ...tapped.failing].filter((r) => r.lever === 'grade' && r.value === '10.9').every((r) => r.margin < tapped.now.margin));
  // the bolts of a pattern are counted by its layout, a custom thread has no next size, torque is stepped by a tenth
  assert.ok(!designChanges(design({ pattern: { ...d.bolt.pattern, on: true } })).passing.some((r) => r.lever === 'count'));
  const custom = designChanges(design({ thread: 'custom' }));
  assert.ok(![...custom.passing, ...custom.failing].some((r) => r.lever === 'size' || r.lever === 'pitch'));
  const byTorque = designChanges(design({ tighten: { ...d.bolt.tighten, by: 'torque', torque: 50 } }));
  assert.deepEqual([...byTorque.passing, ...byTorque.failing].filter((r) => r.lever === 'preload').map((r) => r.value).sort(), [45, 55]);

  // pins: the next standard diameters and each part's sizes; every check is on the load
  const p = pinned(), pins = designChanges(p), all = [...pins.passing, ...pins.failing];
  assert.equal(pins.now.preload, null);
  for (const r of all) { const s = solveJoint(changed(p, r.path, r.value)); close(r.n, s.governing.n); assert.equal(r.fails.length === 0, s.ok); assert.equal(r.governs, s.governing.label); }
  assert.deepEqual(all.filter((r) => r.lever === 'size').map((r) => r.value).sort((a, b) => a - b), [8, 12]);
  // the pin's bending governs, which the parts' thicknesses set and their widths and end distances don't
  assert.ok(all.some((r) => r.lever === 't' && r.part === 'inner' && r.value === 15) && !all.some((r) => r.lever === 'e' || r.lever === 'w'));
  const spring = designChanges(pinned({ kind: 'spring', d: 10 }));
  assert.ok([...spring.passing, ...spring.failing].filter((r) => r.lever === 'size').every((r) => SPRING_PINS.some((x) => x.d === r.value)));
});
