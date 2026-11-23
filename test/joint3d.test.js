// The fasteners view's model (lib/joint3d/model.js) needs no WebGL: its parts, places, anchors and dimensions are
// plain three.js objects built from the design and the solver's result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Color } from 'three';
import { solveJoint } from '../src/engine/joint/index.js';
import { DEFAULT_DESIGN } from '../src/lib/joint/design.js';
import { PLACES, jointModel, patternModel, plateShape } from '../src/lib/joint3d/model.js';

const colors = { steel: '#c9d1d9', body: '#68737e', edge: '#0b1014', hatch: 'rgba(0,0,0,.3)', cone: 'rgba(255,255,255,.2)', cut: 0.06,
  ink: '#e9edf2', surface: '#171f26', load: '#ee91ad', reaction: '#6eacf8', tones: ['#3f93f7', '#79a431'], tapped: '#a0600b' };
const noTexture = { texture: () => null };
const design = (edit) => { const d = structuredClone(DEFAULT_DESIGN); edit?.(d); return d; };
const build = (d) => { const r = solveJoint(d); return { r, m: jointModel(d, r, colors, noTexture) }; };
const part = (m, id) => m.parts.find((p) => p.id === id);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

const VARIANTS = {
  nut: design(),
  tapped: design((d) => { d.bolt.fastening = 'tapped'; d.bolt.members[1].t = 30; }),
  threePlates: design((d) => { d.bolt.members.push({ ...d.bolt.members[0], t: 6 }); d.bolt.length = 45; }),
  fullThread: design((d) => { d.bolt.fullThread = true; }),
  double: design((d) => { d.kind = 'pin'; }),
  single: design((d) => { d.kind = 'pin'; d.pin.shear = 'single'; }),
  spring: design((d) => { d.kind = 'pin'; d.pin.kind = 'spring'; }),
};

test('every check the solver writes has a place in the view, and the list of places names them all', () => {
  const named = new Set([...PLACES.bolt, ...PLACES.pin]);
  for (const [name, d] of Object.entries(VARIANTS)) {
    const { r, m } = build(d);
    for (const c of r.checks) {
      assert.ok(m.places[c.id], `${name}: no place for ${c.id}`);
      assert.ok(named.has(c.id), `${name}: ${c.id} missing from PLACES`);
      assert.ok(m.places[c.id].objects.every((o) => !o.visible), `${name}: ${c.id} lit before it is picked`);
    }
  }
});

test('a bolted joint is to scale: the plates stacked from under the head, the bolt its length, the nut under the grip', () => {
  const d = VARIANTS.threePlates, { r, m } = build(d);
  let top = 0;
  d.bolt.members.forEach((plate, i) => {
    const p = part(m, `plate${i}`);
    close(p.top, top);
    close(p.bottom, top - plate.t);
    top -= plate.t;
  });
  close(part(m, 'bolt').bottom, -d.bolt.length);
  close(part(m, 'nut').top, -r.geometry.clamped);
  const grip = m.dims.find((x) => x.id === 'grip');
  close(grip.from.y - grip.to.y, r.geometry.grip);
  assert.equal(m.dims.length, 1);
  // a tapped plate has no nut and dimensions the thread engaged too
  const tapped = build(VARIANTS.tapped);
  assert.equal(part(tapped.m, 'nut'), undefined);
  const engaged = tapped.m.dims.find((x) => x.id === 'engagement');
  close(engaged.from.y - engaged.to.y, tapped.r.geometry.engagement);
});

test('the cut takes away the quarter facing the camera, and only that quarter', () => {
  const inQuarter = ({ x, y }) => x > 1e-6 && y < -1e-6;   // shape y is the scene's -z
  const cut = plateShape({ xa: -50, xb: 40, zw: 30, rh: 5.5 }).getPoints(24);
  assert.ok(cut.every((p) => !inQuarter(p)));
  assert.ok(cut.some((p) => p.x > 39) && cut.some((p) => p.y < -29));
  const whole = plateShape({ xa: -50, xb: 40, zw: 30, rh: 0, cut: false }).getPoints(24);
  assert.ok(whole.some(inQuarter));
});

test('picking a check sees through what stands in front of its place', () => {
  const { m } = build(VARIANTS.nut);
  // the interface between the plates: the plate over it
  assert.deepEqual([...m.places.separation.ghost], ['plate0']);
  assert.deepEqual([...m.places.slip.ghost], ['plate0']);
  // under the head and nut: only the fastener, which every pick sees through
  assert.deepEqual([...m.places.bearing.ghost], []);
  // the tapped thread: the clamped plates above it
  assert.deepEqual([...build(VARIANTS.tapped).m.places.strip.ghost], ['plate0']);
  // a pin's tear-out: the part itself and everything above it
  const pin = build(VARIANTS.double).m;
  assert.deepEqual([...pin.places.tearoutInner.ghost].sort(), ['inner1', 'outer0']);
});

test('a clevis has a yoke and two shear planes, single shear neither, and a spring pin no bending check', () => {
  const double = build(VARIANTS.double), single = build(VARIANTS.single), spring = build(VARIANTS.spring);
  assert.ok(part(double.m, 'yoke'));
  assert.equal(part(single.m, 'yoke'), undefined);
  assert.equal(part(double.m, 'planes').object.children.length, 2);
  assert.equal(part(single.m, 'planes').object.children.length, 1);
  assert.equal(Boolean(spring.m.places.pinBending), spring.r.moment !== null);
  for (const { m } of [double, single, spring]) assert.ok(['pin', 'pullRight', 'pullLeft', 'inner', 'outer'].every((k) => m.anchors[k]));
});

test('a load arrow only for a load there is, its label at the tip', () => {
  const none = build(design((d) => { d.bolt.load = { axial: 0, shear: 0 }; })).m;
  assert.equal(none.anchors.axialUp, undefined);
  assert.equal(none.anchors.shearLeft, undefined);
  const { m } = build(VARIANTS.nut);
  assert.ok(m.anchors.axialUp.point.y > 0 && m.anchors.axialDown.point.y < part(m, 'plate1').bottom);
  assert.ok(m.anchors.shearLeft.point.x < 0 && m.anchors.shearRight.point.x > 0);
});

test('the pattern marks the bolt the checks use in the load colour, and keeps the mark as the colour to restore', () => {
  const d = design((x) => { x.bolt.pattern.on = true; x.bolt.pattern.x = 110; x.bolt.pattern.angle = 90; });
  const r = solveJoint(d), m = patternModel(d, r, colors), steel = new Color(colors.steel);
  const marked = m.parts.filter((p) => p.kind === 'fastener' && !p.materials[0].color.equals(steel)).map((p) => p.id);
  assert.deepEqual(marked, [`bolt${r.pattern.worst.shearAt - 1}`]);
});
