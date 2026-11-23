// The fasteners view's model (lib/joint3d/model.js) needs no WebGL: its parts, places, anchors and dimensions are
// plain three.js objects built from the design and the solver's result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Color, DirectionalLight, OrthographicCamera, Vector3 } from 'three';
import { solveJoint } from '../src/engine/joint/index.js';
import { DEFAULT_DESIGN } from '../src/lib/joint/design.js';
import { PLACES, canvasSection, jointModel, patternModel, plateShape } from '../src/lib/joint3d/model.js';
import { aimPlan, placeKeyLight, shownLabels } from '../src/lib/joint3d/viewport.js';

const colors = { steel: '#c9d1d9', body: '#68737e', edge: '#0b1014', hatch: 'rgba(0,0,0,.3)', cone: 'rgba(255,255,255,.2)', cut: 0.06,
  ink: '#e9edf2', surface: '#171f26', load: '#ee91ad', tones: ['#3f93f7', '#79a431'], tapped: '#a0600b' };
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

test('a label shows only while its load or part has a place: a load gone to zero takes its pill with it', () => {
  const texts = { head: 'M10', axialUp: '8000 N', shearRight: '1000 N', grip: 'grip 20.0 mm', plate0: { text: 'Plate 1', swatch: '#123' }, gone: 'x' };
  const loaded = build(VARIANTS.nut).m, none = build(design((d) => { d.bolt.load = { axial: 0, shear: 0 }; })).m;
  assert.deepEqual(shownLabels(texts, loaded), ['head', 'axialUp', 'shearRight', 'grip', 'plate0']);
  assert.deepEqual(shownLabels(texts, none), ['head', 'grip', 'plate0']);
  assert.deepEqual(shownLabels({ ...texts, head: '' }, loaded).includes('head'), false);
  assert.deepEqual(shownLabels(texts, null), []);
});

test('the plan\'s key light stands above the plates, toward the camera, not in their plane', () => {
  const plan = { cx: 30, cy: -12, scale: 2 }, camera = new OrthographicCamera(-100, 100, 100, -100), sun = new DirectionalLight();
  aimPlan(camera, plan);
  camera.updateMatrixWorld();
  const target = new Vector3(plan.cx, 0, -plan.cy), toCamera = placeKeyLight(sun, camera, { controls: null, plan }, 100);
  close(toCamera.y, 1);
  assert.ok(sun.position.y > 99, `the light is at y ${sun.position.y}`);
  assert.ok(sun.target.position.equals(target));
});

test('a section face\'s canvas is 24 px per mm, and never past 2048 px a side', () => {
  const drawn = [], ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const saved = globalThis.document;
  globalThis.document = { createElement: () => { const c = { getContext: () => ctx }; drawn.push(c); return c; } };
  try {
    canvasSection(colors, { r0: 0, r1: 10, yTop: 0, yBot: -5, tone: '#3f93f7' });
    canvasSection(colors, { r0: 0, r1: 400, yTop: 0, yBot: -150, tone: '#3f93f7' });
  } finally { globalThis.document = saved; }
  assert.deepEqual([drawn[0].width, drawn[0].height], [240, 120]);
  assert.ok(drawn[1].width <= 2048 && drawn[1].height <= 2048 && drawn[1].width >= 2000, `${drawn[1].width} × ${drawn[1].height}`);
});

test('the pattern\'s second plate takes its colour in the joint\'s view: the tapped plate\'s when it is the tapped one', () => {
  const tone = (d) => { const r = solveJoint(d); return part(patternModel(d, r, colors), 'plate1').materials[0].color; };
  const tint = (c) => new Color(colors.body).lerp(new Color(c), 0.28);
  const on = (edit) => design((d) => { d.bolt.pattern.on = true; edit?.(d); });
  assert.ok(tone(on()).equals(tint(colors.tones[1])));
  assert.ok(tone(on((d) => { d.bolt.fastening = 'tapped'; })).equals(tint(colors.tapped)));
});
