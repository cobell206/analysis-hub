// The joint tools (server/joint.js through server/mcp.js) as an agent sees them, through the SDK's own client in memory.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mcpServer } from '../server/mcp.js';
import { createScreen } from '../server/screen.js';
import { applyJointChanges, completeJoint } from '../server/joint.js';

const screen = createScreen();
const [a, b] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'test', version: '1' });
await mcpServer(screen).connect(a);
await client.connect(b);
after(() => client.close());
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) };
};
const near = (got, want, rel = 1e-3) => assert.ok(Math.abs(got - want) <= rel * Math.abs(want), `${got} vs ${want}`);
const checkOf = (v, id) => v.checks.find((c) => c.id === id);

test('describe_joint names the fields, the catalogues and the checks', async () => {
  const { value } = await call('describe_joint');
  assert.match(value.units, /mm.*N.*N·m.*MPa/);
  assert.match(value.fields.bolt.thread, /M10.*M10×1\.25.*1\/4-20/s);
  assert.ok(value.fields.bolt.grade.some((g) => g.value === '8.8' && g.sizes[0].proof === 580));
  assert.ok(value.fields.materials.some((m) => m.value === 'al6061' && m.Su === 310));
  assert.ok(value.checks.some((c) => c.id === 'strip' && c.required === 'safety'));
  assert.ok(value.checks.some((c) => c.id === 'tightening' && c.required === '1'));
  assert.equal(value.default.bolt.thread, 'M10');
  assert.equal(value.default.bolt.length, 35);
  assert.match(value.fields.bolt.fastening, /last plate tapped/);
  assert.match(value.fields.bolt.members, /material, t/);
  assert.equal(Object.hasOwn(value.fields.bolt, 'tapped'), false);
  assert.equal(Object.hasOwn(value.default.bolt, 'tapped'), false);
  assert.match(value.legacy, /legacy bolt\.tapped is converted/);
});

test('evaluate_joint: the default bolted joint with a nut', async () => {
  const { value, error } = await call('evaluate_joint', { design: 'default' });
  assert.equal(error, null);
  assert.equal(value.kind, 'bolt');
  assert.equal(value.ok, true);
  // M10 class 8.8 at 65 % of its proof load, K = 0.2
  near(value.grade.proofLoad, 580 * 57.99, 1e-3);
  near(value.metrics.preload, 0.65 * 580 * 57.99, 1e-3);
  near(value.metrics.torque, 0.2 * 10 * value.metrics.preload / 1000);
  near(value.metrics.preloadMax, 1.25 * value.metrics.preload);
  near(value.torque.pitch + value.torque.threadFriction + value.torque.headFriction, value.torque.total);
  assert.deepEqual(value.checks.map((c) => c.id), ['tightening', 'tension', 'overload', 'separation', 'slip', 'shear', 'bearing']);
  assert.equal(value.governing.id, 'tightening');
  near(value.geometry.shank, 35 - (2 * 10 + 6));
  assert.equal(value.geometry.shearThrough, 'threads'); // the interface is 10 mm from the head
  assert.equal(value.strip, undefined);
  assert.deepEqual(value.flags, []);
  assert.ok(value.unchecked.some((u) => /Fatigue/.test(u)));
});

test('evaluate_joint: the default bolted joint with the last plate tapped', async () => {
  const { value, error } = await call('evaluate_joint', { design: 'default', changes: [{ path: 'bolt.fastening', value: 'tapped' }] });
  assert.equal(error, null);
  assert.equal(value.ok, true);
  assert.deepEqual(value.flags, []);
  near(value.geometry.grip, 10 + 10 / 2);
  near(value.strip.engagement, Math.min(35 - 10, 10));
  assert.equal(value.strip.first, 'hole');
  assert.equal(checkOf(value, 'strip').ok, true);
});

test('evaluate_joint: what torque for an M8 8.8 at 75 % of proof', async () => {
  const { value } = await call('evaluate_joint', { design: 'default', changes: [{ path: 'bolt.thread', value: 'm8' }, { path: 'bolt.length', value: 35 }, { path: 'bolt.tighten.percent', value: 75 }] });
  assert.equal(value.thread.name, 'M8');
  near(value.metrics.preload, 0.75 * 580 * 36.61, 1e-3);
  near(value.metrics.torque, 25.5, 5e-3);
});

test('evaluate_joint: is the engagement enough, in a tapped hole', async () => {
  const design = { bolt: { thread: 'M6', grade: '12.9', length: 16, fastening: 'tapped', members: [{ material: 'a36', t: 5 }, { material: 'al6061', t: 8 }] } };
  const { value } = await call('evaluate_joint', { design });
  near(value.strip.engagement, 8);
  near(value.geometry.grip, 8);
  assert.equal(value.strip.first, 'hole');
  assert.ok(value.strip.needed > 8, 'a 12.9 screw needs more than 8 mm of 6061');
  assert.equal(checkOf(value, 'strip').ok, false);
  assert.ok(value.flags.some((f) => /strip before the screw breaks/.test(f)));
  assert.equal(value.ok, false);
});

test('evaluate_joint: a pinned joint', async () => {
  const { value } = await call('evaluate_joint', { design: { kind: 'pin' } });
  assert.equal(value.kind, 'pin');
  assert.equal(value.governing.id, 'pinBending');
  near(value.metrics.pinMoment, 32.5);
  assert.equal(value.pin.shearPlanes, 2);
  near(value.parts.outer.load, 5000);
  assert.equal(value.metrics.torque, undefined);
});

test('evaluate_joint reads the joint on the user\'s Fasteners page', async () => {
  const none = await call('evaluate_joint', {});
  assert.match(none.error, /No Fasteners page/);
  const d = completeJoint({ kind: 'pin', pin: { d: 16, load: 20000 } });
  await screen.putJoint(d);
  const { value } = await call('evaluate_joint', {});
  assert.equal(value.kind, 'pin');
  assert.equal(value.pin.d, 16);
  near(value.metrics.load, 20000);
});

test('legacy tapped designs are converted on input and their edits use the new plate paths', async () => {
  const design = { bolt: { thread: 'M6', grade: '12.9', length: 13, fastening: 'tapped', members: [{ material: 'a36', t: 5 }], tapped: { material: 'al6061' } } };
  const { value } = await call('evaluate_joint', { design });
  near(value.strip.engagement, 8);
  assert.equal(value.strip.first, 'hole');
  const { material, t } = value.design.bolt.members.at(-1);
  assert.deepEqual({ material, t }, { material: 'al6061', t: 8 });
  assert.equal(Object.hasOwn(value.design.bolt, 'tapped'), false);
  assert.equal(Object.hasOwn(completeJoint({ bolt: { tapped: design.bolt.tapped } }).bolt, 'tapped'), false);
  await screen.putJoint(design);
  assert.deepEqual((await call('evaluate_joint', { design: 'current' })).value, value);

  const guidance = /bolt\.tapped moved to the last entry of bolt\.members/;
  const oldEdit = await call('evaluate_joint', { design, changes: [{ path: 'bolt.tapped.material', value: 'st4140' }] });
  assert.match(oldEdit.error, guidance);
  assert.match((await call('sweep_joint', { design, path: 'bolt.tapped.material' })).error, guidance);
  const edited = await call('evaluate_joint', { design, changes: [{ path: 'bolt.members.1.material', value: 'st4140' }] });
  assert.equal(edited.value.design.bolt.members.at(-1).material, 'st4140');
  assert.equal(edited.value.strip.first, 'screw');
});

test('a legacy bolt.tapped whose fastening a change or a sweep sets is refused, not dropped', async () => {
  const design = { bolt: { tapped: { material: 'st4140' } } }, refused = /bolt\.tapped is the old shape/;
  assert.match((await call('evaluate_joint', { design, changes: [{ path: 'bolt.fastening', value: 'tapped' }] })).error, refused);
  assert.match((await call('evaluate_joint', { design, changes: [{ path: 'bolt', value: { fastening: 'tapped' } }] })).error, refused);
  assert.match((await call('sweep_joint', { design, path: 'bolt.fastening', values: ['nut', 'tapped'] })).error, refused);
  // set in the design itself, it is converted as before
  const own = await call('evaluate_joint', { design: { bolt: { fastening: 'tapped', tapped: { material: 'st4140' } } } });
  assert.equal(own.value.design.bolt.members.at(-1).material, 'st4140');
});

test('a partial legacy tapped joint keeps its original default length and engagement', () => {
  const design = completeJoint({ bolt: { fastening: 'tapped', tapped: { material: 'a36' } } });
  assert.equal(design.bolt.length, 40);
  assert.equal(design.bolt.members.at(-1).t, 40 - 20);
});

test('sweep_joint: thread sizes by name, and a number setting over a range', async () => {
  // M4 × 35 leaves a 21 mm shank for a 20 mm grip. M6 × 35 leaves 17 mm, so the sweep resumes.
  const part = await call('sweep_joint', { design: 'default', path: 'bolt.thread', values: ['M4', 'M6', 'M8'] });
  assert.match(part.value.rows[0].error, /nut runs out of thread/);
  assert.equal(part.value.rows[1].error, undefined);
  assert.equal(part.value.rows[2].error, undefined);
  const sizes = await call('sweep_joint', { design: 'default', changes: [{ path: 'bolt.fullThread', value: true }], path: 'bolt.thread', values: ['M6', 'M8', 'M10', 'M12', 'M99'] });
  const rows = sizes.value.rows;
  assert.deepEqual(rows.map((r) => r.value), ['M6', 'M8', 'M10', 'M12', 'M99']);
  assert.match(rows[4].error, /No thread named/);
  // a bigger bolt at the same share of proof has more preload, so more margin against separation
  for (let i = 1; i < 4; i++) assert.ok(rows[i].factors.separation > rows[i - 1].factors.separation);
  assert.ok(rows[1].metrics.preload < rows[2].metrics.preload);
  // the smallest pin that carries 20 kN in the default clevis
  const pins = await call('sweep_joint', { design: { kind: 'pin', pin: { load: 20000 } }, path: 'pin.d', values: [6, 8, 10, 12, 16] });
  const first = pins.value.rows.find((r) => r.ok);
  assert.equal(first.value, 12);
  assert.equal(pins.value.rows[0].governing, 'pinBending');
  const range = await call('sweep_joint', { design: 'default', path: 'bolt.tighten.percent', from: 40, to: 80, steps: 5 });
  assert.deepEqual(range.value.rows.map((r) => r.value), [40, 50, 60, 70, 80]);
  assert.equal(range.value.rows[4].ok, false);
  const names = await call('sweep_joint', { design: 'default', path: 'bolt.thread' });
  assert.match(names.error, /not a number setting/);
});

test('joint designs: completed from the default, changes by path, mistakes refused', async () => {
  const d = completeJoint({ bolt: { tighten: { K: 0.18 } } });
  assert.equal(d.bolt.tighten.K, 0.18);
  assert.equal(d.bolt.tighten.percent, 65);
  assert.equal(d.pin.d, 10);
  assert.equal(completeJoint({ bolt: { thread: 'm10x1.25', grade: 10.9 } }).bolt.thread, 'M10×1.25');
  assert.equal(completeJoint({ bolt: { grade: 10.9 } }).bolt.grade, '10.9');
  assert.throws(() => completeJoint({ bolt: { size: 'M8' } }), /Unknown joint field "bolt.size"/);
  const c = applyJointChanges(d, [{ path: 'bolt.members.0.t', by: 5 }, { path: 'bolt.head', value: 20 }]);
  assert.equal(c.bolt.members[0].t, 15);
  assert.equal(c.bolt.head, 20);
  assert.throws(() => applyJointChanges(d, [{ path: 'bolt.nope', value: 1 }]), /No setting at/);
  assert.match((await call('evaluate_joint', { design: 'default', changes: [{ path: 'bolt.length', value: 12 }] })).error, /too short/);
  assert.match((await call('evaluate_joint', { design: 'saved:x' })).error, /Invalid|design/i);
});

test('evaluate_joint: a bracket on four bolts, the load off their centre', async () => {
  const changes = [{ path: 'bolt.pattern.on', value: true }, { path: 'bolt.pattern.sx', value: 150 }, { path: 'bolt.pattern.sy', value: 120 }, { path: 'bolt.pattern.x', value: 425 }, { path: 'bolt.pattern.angle', value: 270 },
    { path: 'bolt.load', value: { axial: 0, shear: 16000 } }, { path: 'bolt.thread', value: 'M16' }, { path: 'bolt.length', value: 50 }];
  const { value } = await call('evaluate_joint', { design: 'default', changes });
  assert.equal(value.pattern.bolts.length, 4);
  near(value.pattern.worst.shear, 21000, 2e-3);
  near(value.perBolt.shear, value.pattern.worst.shear);
  near(value.pattern.moments.Mz, -6800);
  assert.deepEqual(value.pattern.bolts.map((q) => q.bolt), [1, 2, 3, 4]);
});
