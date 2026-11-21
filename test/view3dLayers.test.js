// Exercise the binary view contract and the result layers' CPU behaviour without a WebGL context.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DataUtils, GreaterDepth, Group, HalfFloatType, LessEqualDepth, LinearFilter, NearestFilter, Raycaster, SRGBColorSpace, Vector3,
} from 'three';
import { HEAT_LUT, HEAT_STOPS } from '../src/lib/heat.js';
import { FIELDS, MAPS, css, lut, niceTicks } from '../src/lib/view3d/colormap.js';
import {
  fieldRanges, hotspotLayer, parseStreamlines, parseSurface, parseVolume, sectionLayer, streamLayer, surfaceLayer,
} from '../src/lib/view3d/layers/index.js';

const view = {
  Tin: 25, box: { lo: [-0.5, -0.5, -0.5], hi: [1.5, 1.5, 1.5] },
  surface: { T: { min: 20, max: 40 }, hottest: { at: [0, 2, 0], T: 40 } },
  volume: { dims: [2, 2, 2], origin: [0, 0, 0], spacing: 1, T: { min: 25, max: 39 }, speed: { max: 5 }, p: { min: -3, max: 4 } },
  streamlines: { time: { max: 2 }, speed: { max: 4 } },
};
const dragView = {
  physics: 'drag', U: 40, box: { lo: [-2500, -800, -500], hi: [4000, 800, 900] },
  focus: { lo: [-79, 239, -39], hi: [-21, 271, 29] },
  surface: { field: 'cp', cp: { min: -0.75, max: 1.25 }, stagnation: { at: [0, 2, 0], cp: 1.25 } },
  volume: { dims: [3, 2, 4], origin: [-70, 245, -35], spacing: 20, speed: { max: 46 }, p: { min: -5, max: 12 } },
  streamlines: { time: { max: 0.08 }, speed: { max: 41.5 } },
};
const toHalf = DataUtils.toHalfFloat;
const positions = [0, 0, 0, 2, 0, 0, 0, 2, 0], indices = [0, 1, 2], temperature = [20, 30, 40];
const flow = Array.from({ length: 8 }, (_, n) =>
  [...(n === 7 ? [0, 0, 0] : [n & 1 ? 4 : -2, n & 2 ? 3 : 0, n & 4 ? 2 : 0]), n * 2].map(toHalf)).flat();
const pressure = Array.from({ length: 8 }, (_, n) => n === 0 ? 0x8001 : toHalf(n - 4));
const solid = [0, 0, 0, 0, 0, 0, 0, 255];

function pack(magic, header, blocks, pad = false) {
  const width = { Uint32: 4, Float32: 4, Uint16: 2, Uint8: 1 };
  const fields = [['Uint32', header], ...blocks];
  const size = fields.reduce((n, [key, values]) => n + width[key] * values.length, 4);
  const buf = new ArrayBuffer(pad ? Math.ceil(size / 4) * 4 : size);
  new Uint8Array(buf).set([...magic].map((c) => c.charCodeAt(0)));
  const writer = new DataView(buf);
  let at = 4;
  for (const [key, values] of fields) for (const value of values) {
    writer[`set${key}`](at, value, true);
    at += width[key];
  }
  return buf;
}

const surfaceBytes = () => pack('SRF1', [3, 1], [['Float32', positions], ['Uint32', indices], ['Float32', temperature]]);
const volumeBytes = () => pack('VOL1', [2, 2, 2], [['Uint16', flow], ['Uint16', pressure], ['Uint8', solid]], true);
const streamData = {
  offsets: [0, 3, 5], positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0],
  time: [0, 0.5, 2, 0, 1], speed: [2, 4, 1, 3, 2], temperature: [25, 27, 29, 25, 30],
};
const streamBytes = () => pack('STR1', [2, 5], Object.entries(streamData)
  .map(([key, values]) => [key === 'offsets' ? 'Uint32' : 'Float32', values]));
const ray = (at, towards) => new Raycaster(new Vector3(...at), new Vector3(...towards).normalize());
const near = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`);

test('SRF1 round trips into views over positions, indices and temperature', () => {
  const buf = surfaceBytes(), parsed = parseSurface(buf);
  assert.equal(parsed.vertices, 3);
  assert.equal(parsed.triangles, 1);
  for (const [key, data] of Object.entries({ positions, indices, temperature })) {
    assert.equal(parsed[key].buffer, buf);
    assert.deepEqual([...parsed[key]], data);
  }
  const wrapped = Buffer.alloc(buf.byteLength + 4);
  Buffer.from(buf).copy(wrapped, 4);
  assert.equal(parseSurface(wrapped.subarray(4)).positions.buffer, wrapped.buffer);
  new DataView(buf).setUint32(48, 3, true);
  assert.throws(() => parseSurface(buf), /vertex index/);
});

test('VOL1 keeps the original half-float bits and consumes the required padding', () => {
  const buf = volumeBytes(), parsed = parseVolume(buf);
  assert.deepEqual(parsed.dims, [2, 2, 2]);
  for (const [key, data] of Object.entries({ rgba: flow, pressure, solid })) {
    assert.equal(parsed[key].buffer, buf);
    assert.deepEqual([...parsed[key]], data);
  }
  const padded = pack('VOL1', [1, 1, 1], [['Uint16', [0, 0, 0, 0]], ['Uint16', [0]], ['Uint8', [255]]], true);
  assert.equal(padded.byteLength, 28);
  assert.deepEqual([...parseVolume(padded).solid], [255]);
  new Uint8Array(padded)[27] = 1;
  assert.throws(() => parseVolume(padded), /padding/);
});

test('field ranges use the part vertices and cache the hottest air voxel independently', () => {
  const volume = parseVolume(volumeBytes());
  const json = { ...view, surface: { T: { min: 67, max: 73 } },
    volume: { ...view.volume, T: { min: 25, max: 73 }, p: { min: -6, max: 4 } } };
  assert.deepEqual(fieldRanges(json, volume), { T: [67, 73], air: [25, 37], speed: [0, 5], p: [-6, 6] });
  assert.deepEqual(Object.values(FIELDS).map(({ label, unit, map }) => [label, unit, map]),
    [['Part', '°C', 'heat'], ['Air', '°C', 'heat'], ['Cp', '', 'cp'], ['Speed', 'm/s', 'speed'], ['Pressure', 'Pa', 'pressure']]);
  volume.rgba[4 * 6 + 3] = toHalf(20);
  assert.deepEqual(fieldRanges(json, volume).air, [25, 37]);
  assert.deepEqual(fieldRanges(json, parseVolume(volume.rgba.buffer)).air, [25, 45]);
});

test('drag ranges use fixed Cp limits, inlet speed and signed pressure extrema', () => {
  assert.deepEqual(fieldRanges(dragView), { cp: [-1, 1], speed: [0, 60], p: [-5, 12] });
});

test('STR1 retains separate paths and rejects inconsistent offsets', () => {
  const buf = streamBytes(), parsed = parseStreamlines(buf);
  assert.equal(parsed.lines, 2);
  assert.equal(parsed.points, 5);
  for (const [key, data] of Object.entries(streamData)) {
    assert.equal(parsed[key].buffer, buf);
    assert.deepEqual([...parsed[key]], data);
  }
  new DataView(buf).setUint32(16, 6, true);
  assert.throws(() => parseStreamlines(buf), /line offsets/);
  assert.throws(() => parseStreamlines(streamBytes().slice(0, -4)), /byte length/);
  assert.throws(() => parseStreamlines(volumeBytes()), /header/);
});

const linear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const lightness = (bytes, i) => [0.2126, 0.7152, 0.0722]
  .reduce((sum, weight, k) => sum + weight * linear(bytes[4 * i + k] / 255), 0);

test('heat and viridis ordered lightness survives packing to sRGB bytes', () => {
  assert.deepEqual(MAPS.heat, HEAT_STOPS);
  const heat = lut('heat');
  assert.deepEqual(heat, Uint8Array.from(HEAT_LUT.flatMap((rgb) => [...rgb, 255])));
  const speed = lut('speed');
  assert.deepEqual([...speed.slice(0, 4)], [68, 1, 84, 255]);
  assert.deepEqual([...speed.slice(-4)], [253, 231, 37, 255]);
  for (const bytes of [heat, speed]) {
    assert.equal(bytes.length, 1024);
    for (let i = 1; i < 256; i++) assert.ok(lightness(bytes, i) >= lightness(bytes, i - 1), `entry ${i}`);
  }
});

test('pressure has a neutral midpoint and symmetric lightness, and legends use the same table', () => {
  const bytes = lut('pressure');
  for (const i of [127, 128]) assert.deepEqual([...bytes.subarray(i * 4, i * 4 + 3)], [244, 244, 244]);
  for (let i = 0; i < 128; i++) near(lightness(bytes, i), lightness(bytes, 255 - i), 0.006);
  assert.match(css('heat'), /^linear-gradient\(90deg in srgb-linear, rgb\(38 53 122\) 0\.00000%/);
  assert.match(css('speed'), /rgb\(253 231 37\) 100\.00000%\)$/);
});

test('Cp has evenly spaced lightness from blue suction through grey zero to red stagnation', () => {
  const bytes = lut('cp'), rgb = (i) => [...bytes.slice(4 * i, 4 * i + 3)];
  const [r0, , b0] = rgb(0), [r1, , b1] = rgb(255);
  assert.ok(b0 > r0 && r1 > b1);
  assert.deepEqual(rgb(127), [158, 158, 158]);
  assert.deepEqual(rgb(128), rgb(127));
  // OKLab lightness from linear sRGB, using the same coefficients as the heat ramp.
  function L(i) {
    const [r, g, b] = rgb(i).map((v) => linear(v / 255));
    return 0.2104542553 * Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
      + 0.793617785 * Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
      - 0.0040720468 * Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  }
  for (let i = 0; i < 256; i++) near(L(i), 0.70 - 0.24 * Math.abs(2 * i / 255 - 1), 0.004);
  const grey = lightness(bytes, 127);
  assert.ok((grey + 0.05) / (linear(28 / 255) + 0.05) > 2);
  assert.ok((linear(227 / 255) + 0.05) / (grey + 0.05) > 2);
  assert.match(css('cp'), /rgb\(158 158 158\) 49\.80392%, rgb\(158 158 158\) 50\.19608%/);
});

test('diverging legends put the neutral colour at zero with asymmetric and one-sided ranges', () => {
  assert.match(css('cp', [-1, 3]), /rgb\(158 158 158\) 24\.90196%, rgb\(158 158 158\) 25\.29412%/);
  assert.match(css('pressure', [-3, 1]), /rgb\(244 244 244\) 74\.70588%, rgb\(244 244 244\) 75\.09804%/);
  assert.match(css('cp', [0, 1]), /^linear-gradient\(90deg in srgb-linear, rgb\(158 158 158\) 0\.39216%/);
  assert.match(css('cp', [-1, 0]), /rgb\(158 158 158\) 99\.60784%\)$/);
  assert.equal(css('cp', [-1, 1]), css('cp'));
  assert.equal(css('speed', [0, 60]), css('speed'));
});

test('nice ticks stay inside the range, use decimal spacing and include zero across a signed scale', () => {
  assert.deepEqual(niceTicks(-3, 7, 6), [-2, 0, 2, 4, 6]);
  assert.deepEqual(niceTicks(0, 0.001, 5), [0, 0.00025, 0.0005, 0.00075, 0.001]);
  assert.deepEqual(niceTicks(42, 42), [42]);
  assert.deepEqual(niceTicks(4, -3), []);
});

test('surface probes interpolate vertex temperature and return duct coordinates', () => {
  const layer = surfaceLayer(view, parseSurface(surfaceBytes()), { range: null });
  const group = new Group();
  group.position.set(10, 20, 30);
  group.add(layer.object);
  const [mesh, edges] = layer.object.children;
  assert.equal(edges.geometry.parameters.thresholdAngle, 30);
  assert.equal(mesh.material.uniforms.colourMap.value.colorSpace, SRGBColorSpace);
  assert.equal(mesh.material.uniforms.centreAtZero.value, false);
  const hit = layer.probe(ray([10.5, 20.5, 34], [0, 0, -1]));
  assert.deepEqual(hit, { value: 27.5, at: [0.5, 0.5, 0], field: 'T' });
  assert.equal(layer.probe(ray([0, 0, 1], [0, 0, -1])), null);

  const oldMap = mesh.material.uniforms.colourMap.value;
  let disposed = 0;
  oldMap.addEventListener('dispose', () => { disposed++; });
  layer.set({ map: 'speed', range: [15, 35] });
  assert.equal(disposed, 1);
  assert.deepEqual(mesh.material.uniforms.valueRange.value.toArray(), [15, 35]);
  layer.set({ range: null });
  assert.deepEqual(mesh.material.uniforms.valueRange.value.toArray(), [20, 40]);
  layer.dispose();
});

test('the drag surface uses the SRF1 values as Cp, with no hottest-point marker', () => {
  const surface = parseSurface(pack('SRF1', [3, 1],
    [['Float32', positions], ['Uint32', indices], ['Float32', [-1, 0, 1]]]));
  const layer = surfaceLayer(dragView, surface);
  const { material } = layer.object.children[0], { uniforms } = material;
  assert.equal(material.transparent, false);
  assert.equal(material.depthTest, true);
  assert.equal(material.depthWrite, true);
  assert.deepEqual(uniforms.colourMap.value.image.data, lut('cp'));
  assert.deepEqual(layer.probe(ray([0.5, 0.5, 1], [0, 0, -1])), { value: -0.25, at: [0.5, 0.5, 0], field: 'cp' });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [-1, 1]);
  layer.set({ map: FIELDS.cp.map, range: [-2, 1] });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [-2, 1]);
  assert.equal(uniforms.centreAtZero.value, true);
  layer.dispose();
  const hotspot = hotspotLayer(dragView);
  assert.equal(hotspot.object.children.length, 0);
  assert.equal(hotspot.object.isMesh, undefined);
  hotspot.dispose();
});

test('section probes trilinear half-floats then computes speed or adds inlet temperature', () => {
  const volume = parseVolume(volumeBytes());
  const layer = sectionLayer(view, volume), { uniforms } = layer.object.material;
  assert.equal(uniforms.flow.value.type, HalfFloatType);
  assert.equal(uniforms.flow.value.image.data, volume.rgba);
  assert.equal(uniforms.pressure.value.image.data, volume.pressure);
  assert.equal(uniforms.solid.value.image.data, volume.solid);
  assert.equal(uniforms.flow.value.magFilter, LinearFilter);
  const middle = ray([0.5, 4, 0.5], [0, -1, 0]);
  near(layer.probe(middle).value, Math.hypot(0.5, 9 / 8, 6 / 8));
  layer.set({ field: 'T' });
  const uneven = ray([0.4, 4, 0.6], [0, -1, 0]);
  const hit = layer.probe(uneven);
  assert.deepEqual(hit.at, [0.4, 0.5, 0.6]);
  near(hit.value, 32.6);
  layer.set({ field: 'p' });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [-4, 4]);
  assert.equal(layer.probe(middle).value, -(2 ** -24) / 8);
  layer.dispose();
});

test('a temperature section keeps independent air and solid ranges through theme and field changes', () => {
  const layer = sectionLayer(view, parseVolume(volumeBytes()), { field: 'T' });
  const { uniforms } = layer.object.material;
  const ranges = () => [uniforms.valueRange.value.toArray(), uniforms.solidRange.value.toArray()];
  assert.deepEqual(ranges(), [[25, 37], [20, 40]]);
  layer.set({ range: [25, 45], solidRange: [67, 73] });
  assert.deepEqual(ranges(), [[25, 45], [67, 73]]);
  const darkInk = uniforms.ink.value.getHex();
  layer.set({ theme: 'light' });
  assert.notEqual(uniforms.ink.value.getHex(), darkInk);
  assert.deepEqual(ranges(), [[25, 45], [67, 73]]);
  layer.set({ field: 'p', range: [-2, 8] });
  assert.deepEqual(ranges(), [[-2, 8], [67, 73]]);
  layer.set({ field: 'T', solidRange: null });
  assert.deepEqual(ranges(), [[25, 37], [20, 40]]);
  layer.dispose();
});

test('section nearest mode chooses voxels, decodes signed half-floats and masks solid flow fields', () => {
  const layer = sectionLayer(view, parseVolume(volumeBytes()), { axis: 'z', at: 0.25, field: 'p', cells: true });
  const { uniforms } = layer.object.material;
  assert.equal(uniforms.flow.value.magFilter, NearestFilter);
  assert.equal(uniforms.solid.value.magFilter, NearestFilter);
  assert.deepEqual(layer.probe(ray([-0.4, 0, 2], [0, 0, -1])), { value: -(2 ** -24), at: [-0.4, 0, 0], field: 'p' });
  assert.equal(layer.probe(ray([0.6, 0.4, 2], [0, 0, -1])).value, -3);
  const throughSolid = ray([0.9, 0.9, 2], [0, 0, -1]);
  layer.set({ at: 0.7 });
  assert.equal(layer.probe(throughSolid), null);
  layer.set({ field: 'speed' });
  assert.equal(layer.probe(throughSolid), null);
  layer.set({ field: 'T' });
  assert.deepEqual([layer.probe(throughSolid).value, layer.probe(throughSolid).field], [39, 'T']);
  // on a temperature section, a reading in the air goes on the air's scale
  layer.set({ at: 0.25 });
  assert.equal(layer.probe(ray([-0.4, 0, 2], [0, 0, -1])).field, 'air');
  layer.set({ cells: false });
  assert.equal(uniforms.solid.value.minFilter, LinearFilter);
  layer.dispose();
});

test('the plane follows a ray drag along its normal, with no jump and stops at the duct bounds', () => {
  const changes = [];
  const layer = sectionLayer(view, parseVolume(volumeBytes()), { onMove: (at) => changes.push(at) });
  const grab = (y) => ray([0.25, y, 1.75], [0, -1, -1]);
  assert.equal(layer.pointer.down(ray([9, 2, 1.75], [0, -1, -1])), false);
  assert.equal(layer.pointer.down(grab(2)), true);
  layer.pointer.move(grab(2));
  assert.deepEqual(changes, []);
  layer.pointer.move(grab(2.4));
  near(changes[0], 0.7);
  near(layer.probe(ray([0.25, 4, 0.25], [0, -1, 0])).at[1], 0.9, 1e-7);
  layer.pointer.move(grab(20));
  layer.pointer.up();
  layer.pointer.move(grab(2.1));
  assert.equal(changes.length, 2);
  assert.equal(changes[1], 1);
  layer.dispose();
});

test('drag slices use the shifted volume for drawing, limits, pointer drags and probes', () => {
  const { dims } = dragView.volume, count = dims.reduce((a, b) => a * b);
  const rgba = Array.from({ length: count }, (_, n) => [toHalf(n + 1), 0, 0, 0]).flat();
  const p = Array.from({ length: count }, (_, n) => toHalf(n - 5));
  const mask = Array.from({ length: count }, (_, n) => n === 4 ? 255 : 0);
  const volume = parseVolume(pack('VOL1', dims, [['Uint16', rgba], ['Uint16', p], ['Uint8', mask]], true));
  const changes = [];
  const layer = sectionLayer(dragView, volume, { axis: 'y', at: 0.25, field: 'T', range: [25, 35],
    onMove: (next) => changes.push(next), cells: true });
  const { uniforms } = layer.object.material;
  assert.deepEqual(uniforms.gridOrigin.value.toArray(), [-80, 235, -45]);
  assert.deepEqual(uniforms.gridExtent.value.toArray(), [60, 40, 80]);
  assert.deepEqual(uniforms.valueRange.value.toArray(), [0, 60]);
  assert.equal(uniforms.field.value, 1);
  assert.equal(uniforms.centreAtZero.value, false);
  // This voxel's centre falls inside the volume. A nearby point in the duct lies outside the slice.
  const probe = ray([-50, 700, -35], [0, -1, 0]), outside = ray([-90, 700, -35], [0, -1, 0]);
  assert.deepEqual(layer.probe(probe), { value: 2, at: [-50, 245, -35], field: 'speed' });
  assert.equal(layer.probe(outside), null);
  assert.equal(layer.pointer.down(outside), false);
  layer.set({ field: 'p' });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [-5, 12]);
  assert.equal(uniforms.centreAtZero.value, true);
  assert.deepEqual(layer.probe(probe), { value: -4, at: [-50, 245, -35], field: 'p' });
  layer.set({ at: 0.75 });
  assert.equal(layer.probe(probe), null);
  assert.ok(uniforms.neutral.value.getHex() > 0);
  assert.equal(layer.pointer.down(probe), true);
  layer.pointer.move(probe);
  assert.deepEqual(changes, []);
  layer.pointer.up();
  const grab = ray([-70, 300, -20], [0, -1, -1]);
  assert.equal(layer.pointer.down(grab), false);
  layer.set({ at: 0.5 });
  const slide = (y) => ray([-50, y, 10], [0, -1, -1]);
  assert.equal(layer.pointer.down(slide(300)), true);
  layer.pointer.move(slide(310));
  layer.pointer.move(slide(390));
  layer.pointer.move(slide(210));
  near(changes[0], 0.75);
  assert.deepEqual(changes.slice(1), [1, 0]);
  assert.deepEqual(layer.probe(probe).at, [-50, 235, -35]);
  layer.pointer.up();
  layer.dispose();
});

test('stream ribbons share one mesh, skip the gaps between paths and stop ticking when static', () => {
  const paths = parseStreamlines(streamBytes());
  paths.positions[3] = 0.5;
  paths.positions[6] = 4;
  const layer = streamLayer({ Tin: view.Tin, streamlines: view.streamlines }, paths);
  const { geometry, material } = layer.object, { uniforms } = material;
  assert.deepEqual([...geometry.index.array], [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 6, 7, 8, 7, 9, 8]);
  assert.equal(geometry.attributes.samples.getX(4), 2);
  assert.deepEqual([...geometry.attributes.progress.array], [0, 0, 0.125, 0.125, 1, 1, 0, 0, 1, 1]);
  assert.equal(material.depthTest, true);
  assert.equal(material.depthWrite, false);
  assert.equal(material.transparent, true);
  assert.equal(uniforms.freeStream.value, 0);
  assert.deepEqual(uniforms.valueRange.value.toArray(), [25, 30]);
  layer.set({ range: [25, 45] });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [25, 45]);
  assert.equal(layer.tick(1.25, 1.25), true);
  assert.equal(uniforms.clock.value, 1);
  assert.equal(layer.tick(1.25, 2.5), true);
  assert.equal(uniforms.clock.value, 0);
  layer.set({ colour: 'speed', animate: false, theme: 'light' });
  assert.equal(layer.tick(1, 3.5), false);
  assert.equal(uniforms.showTemperature.value, false);
  assert.deepEqual(uniforms.valueRange.value.toArray(), [0, 4]);
  assert.equal(uniforms.lightTheme.value, true);
  layer.dispose();
});

test('drag ribbons use inlet speed for the range and fragment opacity', () => {
  const layer = streamLayer(dragView, parseStreamlines(streamBytes()));
  const { uniforms } = layer.object.material;
  assert.equal(uniforms.showTemperature.value, false);
  assert.equal(uniforms.freeStream.value, 40);
  assert.deepEqual(uniforms.colourMap.value.image.data, lut('speed'));
  assert.deepEqual(uniforms.valueRange.value.toArray(), [0, 60]);
  layer.set({ colour: 'speed', range: [0, 46] });
  assert.deepEqual(uniforms.valueRange.value.toArray(), [0, 46]);
  layer.set({ colour: 'T', range: [25, 30] });
  assert.equal(uniforms.showTemperature.value, false);
  assert.deepEqual(uniforms.valueRange.value.toArray(), [0, 60]);
  layer.dispose();
});

test('drag comets keep the free-stream crossing time and relative size at both scales', () => {
  for (const scale of [1, 20]) {
    const { lo, hi } = dragView.focus, focus = { lo, hi: hi.map((v, k) => lo[k] + scale * (v - lo[k])) };
    const layer = streamLayer({ ...dragView, focus, U: dragView.U / scale }, parseStreamlines(streamBytes()));
    const { uniforms } = layer.object.material;
    const length = (focus.hi[0] - focus.lo[0]) * 1e-3;
    near(uniforms.headLength.value / length, 0.4);
    assert.equal(layer.tick(0.5), true);
    near(uniforms.clock.value * uniforms.freeStream.value, length);
    layer.tick(2);
    near(uniforms.clock.value % uniforms.period.value, 0);
    layer.dispose();
  }
});

test('reduced motion suppresses the comets and the hotspot pulse', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  const motion = { matches: true };
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => motion });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'matchMedia', original);
    else delete globalThis.matchMedia;
  });

  const streams = streamLayer(view, parseStreamlines(streamBytes()), { animate: true });
  const hotspot = hotspotLayer(view);
  assert.equal(streams.tick(0.1), false);
  assert.equal(streams.object.material.uniforms.moving.value, false);
  assert.equal(hotspot.tick(0.1), false);
  motion.matches = false;
  assert.equal(streams.tick(0.1), true);
  streams.dispose();
  hotspot.dispose();
});

test('the hotspot is placed at the maximum and rests after one pulse', () => {
  const layer = hotspotLayer(view);
  const { material, children: [{ material: occluded }] } = layer.object;
  const { radius, fill } = material.uniforms;
  const baseline = radius.value;
  assert.deepEqual(layer.object.position.toArray(), view.surface.hottest.at);
  assert.equal(material.depthFunc, LessEqualDepth);
  assert.equal(occluded.depthFunc, GreaterDepth);
  assert.equal(material.uniforms.ringOpacity.value, 1);
  assert.equal(occluded.uniforms.ringOpacity.value, 0.55);
  assert.equal(occluded.uniforms.radius, radius);
  const darkFill = fill.value.getHex();
  layer.set({ theme: 'light' });
  assert.notEqual(fill.value.getHex(), darkFill);
  assert.equal(occluded.uniforms.fill, fill);
  assert.equal(layer.tick(0.2), true);
  assert.ok(radius.value > baseline);
  assert.equal(layer.tick(0.5), false);
  assert.equal(radius.value, baseline);
  assert.equal(layer.tick(1), false);
  layer.dispose();
});
