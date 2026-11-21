// Exercises the shared placement and automatic mesh plan with closed CAD surfaces, without running OpenFOAM.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dragAveraged, dragSettledAt, generalPartCase } from '../server/cfd/generalPart.js';
import { partPlan } from '../server/cfd/partPlan.js';
import { AXES, placement, toDuct, validSetup } from '../src/lib/cfd/placement.js';

const setup = { part: 'test', flow: 'x', up: '+z', mount: 'floor', U: 3, W: 10, fidelity: 'standard' };
const blockBounds = { lo: [4, -2, 10], hi: [22, 9, 15] };

async function triangleStl(t, name, triangles) {
  const directory = await mkdtemp(join(tmpdir(), 'part-plan-')), file = join(directory, name + '.stl');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const lines = ['solid part'];
  for (const triangle of triangles) {
    lines.push('facet normal 0 0 0', 'outer loop', ...triangle.map((vertex) => 'vertex ' + vertex.join(' ')),
      'endloop', 'endfacet');
  }
  await writeFile(file, [...lines, 'endsolid part', ''].join('\n'));
  return file;
}

// Emit only exposed voxel faces. This gives the comb one shared base with no internal or overlapping triangles.
function voxelStl(t, name, edges, filled) {
  const dims = edges.map((edge) => edge.length - 1), triangles = [];
  for (let x = 0; x < dims[0]; x++) for (let y = 0; y < dims[1]; y++) for (let z = 0; z < dims[2]; z++) {
    const voxel = [x, y, z];
    if (!filled(voxel)) continue;
    for (let k = 0; k < 3; k++) for (const sign of [-1, 1]) {
      const neighbor = voxel.slice();
      neighbor[k] += sign;
      if (neighbor[k] >= 0 && neighbor[k] < dims[k] && filled(neighbor)) continue;
      const a = (k + 1) % 3, b = (k + 2) % 3;
      const face = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
        const corner = voxel.slice();
        corner[k] += Number(sign > 0);
        corner[a] += u; corner[b] += v;
        return corner.map((index, i) => edges[i][index]);
      });
      if (sign < 0) face.reverse();
      const [p, q, r, s] = face;
      triangles.push([p, q, r], [p, r, s]);
    }
  }
  return triangleStl(t, name, triangles);
}

const block = (t) => voxelStl(t, 'block', blockBounds.lo.map((lo, i) => [lo, blockBounds.hi[i]]), () => true);
const comb = (t, length = 20) => voxelStl(t, 'comb', [[0, length], [0, 1, 4, 5, 8, 9, 12, 13], [0, 2, 12]],
  ([, y, z]) => z === 0 || y % 2 === 0);

function sphere(t) {
  const latitudes = 24, longitudes = 48, radius = 10, triangles = [];
  const rings = Array.from({ length: latitudes + 1 }, (_, i) => {
    const polar = Math.PI * i / latitudes;
    return Array.from({ length: longitudes }, (_, j) => {
      if (i === 0 || i === latitudes) return [0, 0, i === 0 ? radius : -radius];
      const azimuth = 2 * Math.PI * j / longitudes, r = radius * Math.sin(polar);
      return [r * Math.cos(azimuth), r * Math.sin(azimuth), radius * Math.cos(polar)];
    });
  });
  for (let i = 0; i < latitudes; i++) for (let j = 0; j < longitudes; j++) {
    const next = (j + 1) % longitudes;
    const a = rings[i][j], b = rings[i + 1][j], c = rings[i + 1][next], d = rings[i][next];
    if (i < latitudes - 1) triangles.push([a, b, c]);
    if (i > 0) triangles.push([a, c, d]);
  }
  return triangleStl(t, 'sphere', triangles);
}

function extrudedStl(t, name, outline) {
  const bottom = outline.map(([x, y]) => [x, y, -10]), top = outline.map(([x, y]) => [x, y, 10]);
  const triangles = [];
  for (let i = 0; i < outline.length; i++) {
    const next = (i + 1) % outline.length;
    triangles.push([bottom[i], bottom[next], top[next]], [bottom[i], top[next], top[i]]);
  }
  for (let i = 1; i < outline.length - 1; i++) {
    triangles.push([bottom[0], bottom[i + 1], bottom[i]], [top[0], top[i], top[i + 1]]);
  }
  return triangleStl(t, name, triangles);
}

const circlePoint = (angle) => [10 * Math.cos(angle), 10 * Math.sin(angle)];

test('placement and the case use the same geometry for every signed flow and up axis', async (t) => {
  const file = await block(t), expectedDimensions = { x: 18, y: 11, z: 5 };
  let orientations = 0;
  for (const flow of AXES) for (const up of AXES) {
    if (flow[1] === up[1]) continue;
    orientations++;
    const first = flow[1], last = up[1], across = [...'xyz'].find((axis) => axis !== first && axis !== last);
    for (const mount of ['floor', 'float']) {
      const options = { ...setup, flow, up, mount, margins: { side: 6, top: 3 }, size: '2x1x0.5' };
      const place = placement(blockBounds, options);
      const { meta } = await generalPartCase(file, { ...options, sink: place.sink });
      const [L, W, H] = [first, across, last].map((axis) => expectedDimensions[axis]);
      assert.deepEqual(meta.dimensions, [L, W, H]);
      assert.deepEqual(place.dimensions, meta.dimensions);
      assert.deepEqual(place.rows, meta.rows);
      assert.deepEqual(place.centre, [13, 3.5, 12.5]);
      assert.deepEqual(place.centre, meta.centre);
      assert.deepEqual(place.box, { lo: [-1.5 * L, -W / 2 - 6, -H / 2 + (mount === 'floor' ? place.sink : -3)],
        hi: [2.5 * L, W / 2 + 6, H / 2 + 3] });
      assert.deepEqual(place.box, meta.box);
      assert.deepEqual(toDuct(place, place.centre), [0, 0, 0]);
      const x = 'xyz'.indexOf(first), z = 'xyz'.indexOf(last), p = place.centre.slice();
      p[x] += flow[0] === '-' ? -2 : 2;
      p[z] += up[0] === '-' ? -1 : 1;
      assert.deepEqual(toDuct(place, p), [2, 0, 1]);
      const [a, b, c] = place.rows;
      assert.equal(a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
        + a[2] * (b[0] * c[1] - b[1] * c[0]), 1);
    }
  }
  assert.equal(orientations, 24);
  const { meta } = await generalPartCase(file, { size: '2x1x0.5' });
  assert.equal(meta.sink, 0.25);
  assert.deepEqual(placement(blockBounds, setup), placement(blockBounds, { ...setup, flow: '+x' }));
});

test('setup validation reports the first invalid choice', () => {
  assert.equal(validSetup(setup), null);
  assert.match(validSetup({ ...setup, up: '-x', U: 0 }), /different axes/);
  assert.match(validSetup({ ...setup, flow: 'sideways' }), /optional sign/);
  assert.match(validSetup({ ...setup, mount: 'unsupported' }), /mount/);
  assert.match(validSetup({ ...setup, U: 0 }), /inlet speed/);
  assert.match(validSetup({ ...setup, W: -1 }), /heater power/);
  assert.equal(validSetup({ ...setup, W: 0, margins: { top: 2 } }), null);
  assert.match(validSetup({ ...setup, margins: { side: 0 } }), /margins/);
  assert.match(validSetup({ ...setup, fidelity: 'ultra' }), /draft, standard or fine/);
});

test('default margins round up in duct axes and explicit margins keep their precision', () => {
  const bounds = { lo: [0, 0, 0], hi: [10.1, 5.2, 6.3] };
  const place = placement(bounds, { ...setup, flow: 'y', up: 'x', margins: { side: 3.25 } });
  assert.deepEqual(place.margins, { up: 6, down: 11, side: 3.25, top: 6 });
});

test('drag placement uses the full duct with a fixed floor cut or clearance below', () => {
  const bounds = { lo: [0, 0, 0], hi: [10.1, 5.2, 6.3] };
  const options = { ...setup, physics: 'drag', flow: 'y', up: '-x', half: true, sink: 0.25, U: 40, margins: { side: 3.25 } };
  const floor = placement(bounds, options), float = placement(bounds, { ...options, mount: 'float' });
  assert.deepEqual(floor.margins, { up: 61, down: 122, side: 3.25, top: 41 });
  // slow air round a small part (Re under 2,000) gets the long duct
  assert.deepEqual(placement(bounds, { ...options, U: 0.3 }).margins, { up: 101, down: 152, side: 3.25, top: 101 });
  assert.equal(floor.sink, 1);
  assert.equal(float.sink, 0);
  assert.equal(floor.box.lo[1], -floor.box.hi[1]);
  assert.equal(floor.box.lo[2], -10.1 / 2 + 1);
  assert.equal(float.box.lo[2], -float.box.hi[2]);
  assert.equal(validSetup({ ...options, W: undefined }), null);
  assert.equal(validSetup({ ...options, W: -1 }), null);
});

test('area-sampled rays find the comb gaps and walls and no air gap in a block', async (t) => {
  const finPlan = await partPlan(await comb(t), setup);
  const blockPlan = await partPlan(await block(t), setup);
  assert.equal(finPlan.physics, 'heat');
  assert.equal(finPlan.feature.gap, 3);
  assert.equal(finPlan.feature.thickness, 1);
  assert.equal(blockPlan.feature.gap, null);
  assert.equal(blockPlan.feature.thickness, 5);
});

test('each mesh is finer and builds a case in the same duct', async (t) => {
  const file = await comb(t), selected = { ...setup, flow: '-x', U: 1.5, W: 42, margins: { down: 35 } };
  const { place, levels } = await partPlan(file, selected);
  let previousCells = 0, previousSurface = Infinity, previousMinutes = 0;
  for (const fidelity of ['draft', 'standard', 'fine']) {
    const { surfaceCell, cells, minutes, opts, tune, warnings } = levels[fidelity];
    assert.ok(cells > previousCells && minutes > previousMinutes && surfaceCell < previousSurface);
    assert.ok(surfaceCell <= Math.max(...place.dimensions) / 68 * 1.001);
    assert.equal(surfaceCell, opts.size / 2 ** opts.level);
    assert.ok(opts.level >= 1 && opts.level <= 3);
    assert.equal(opts.solid, true);
    assert.equal(opts.W, selected.W);
    assert.equal(opts.U, selected.U);
    assert.equal(opts.flow, selected.flow);
    assert.equal(tune.procs, 1);
    assert.deepEqual(warnings, []);
    const { meta, files } = await generalPartCase(file, opts, tune);
    assert.deepEqual(meta.box, place.box);
    assert.equal(meta.sink, place.sink);
    assert.equal(meta.near, opts.near);
    assert.equal(meta.layers.n, opts.layers.n);
    assert.ok(files['system/snappyHexMeshDict']);
    assert.doesNotMatch(files.Allrun, /renumberMesh/);
    previousCells = cells; previousSurface = surfaceCell; previousMinutes = minutes;
  }
});

test('part and flow warnings apply to every level', async (t) => {
  const margins = { side: 0.1, top: 0.1 };
  const blocked = await partPlan(await block(t), { ...setup, U: 0.1, margins });
  const vented = await partPlan(await comb(t), { ...setup, margins });
  assert.ok(blocked.warnings.some((warning) => /blocks \d+% of the duct/.test(warning)));
  assert.ok(blocked.warnings.some((warning) => /Reynolds number/.test(warning)));
  assert.ok(!vented.warnings.some((warning) => /blocks/.test(warning)));
  assert.ok(Object.values(blocked.levels).every((level) => level.warnings.length === 0));
});

test('mesh warnings apply to the affected fidelity and never relax a gap limit', async (t) => {
  const narrow = await voxelStl(t, 'narrow', [[0, 50], [0, 1, 1.2, 2.2, 2.4, 3.4], [0, 2, 30]],
    ([, y, z]) => z === 0 || y % 2 === 0);
  const { feature, levels, warnings } = await partPlan(narrow, setup);
  assert.deepEqual(warnings, []);
  for (const [name, across] of [['draft', 4], ['standard', 5], ['fine', 6]]) {
    const level = levels[name];
    assert.ok(level.surfaceCell <= feature.gap / across * 1.001);
    assert.equal(level.warnings.length, 1);
    assert.match(level.warnings[0], /^Needs about .+ M cells to resolve 0\.2 mm gaps$/);
  }
});

test('a draft can exceed its budget up to twice over to keep thin walls', async (t) => {
  const margins = { up: 250, down: 250, side: 250, top: 250 };
  const { feature, levels, warnings } = await partPlan(await comb(t, 45), { ...setup, margins });
  assert.equal(levels.draft.surfaceCell, feature.thickness / 1.6);
  assert.ok(levels.draft.cells > 400_000 && levels.draft.cells < 800_000);
  assert.deepEqual(levels.draft.warnings, []);
  assert.deepEqual(warnings, []);
});

test('the earlier sample keeps its calibrated single-layer draft mesh', async (t) => {
  const y = [0, ...Array.from({ length: 20 }, (_, i) => [1.9 + 5 * i, 3.1 + 5 * i]).flat(), 100];
  const file = await voxelStl(t, 'sample', [[0, 100], y, [0, 6, 41]], ([, j, k]) => k === 0 || j % 2 === 1);
  const { feature, levels, place, warnings } = await partPlan(file, setup);
  assert.deepEqual(place.margins, { up: 100, down: 200, side: 50, top: 21 });
  const { draft, standard, fine } = levels;
  assert.ok(Math.abs(feature.thickness - 1.2) < 1e-5 && Math.abs(feature.gap - 3.8) < 1e-5);
  assert.equal(draft.surfaceCell, 0.75);
  assert.equal(draft.opts.size, 6);
  assert.equal(draft.opts.level, 3);
  assert.equal(draft.opts.near, 0.75);
  assert.deepEqual(draft.opts.layers, { n: 1, first: 0.12, ratio: 1.3 });
  assert.ok(Math.abs(draft.cells / 1_244_889 - 1) < 0.05);
  assert.ok(standard.surfaceCell <= 1.2 / 2.5);
  assert.ok(fine.surfaceCell <= 1.2 / 4);
  assert.deepEqual(warnings, []);
  assert.equal(draft.warnings.length, 1);
  assert.match(draft.warnings[0], /^Needs about .+ M cells to hold 1\.2 mm walls$/);
});

test('the sample starts with the measured meshes and estimates their cells and one-core time', async (t) => {
  const y = [0, ...Array.from({ length: 6 }, (_, i) => [3 + 8 * i, 5 + 8 * i]).flat(), 48];
  const file = await voxelStl(t, 'sample', [[0, 60], y, [0, 5, 30]], ([, j, k]) => k === 0 || j % 2 === 1);
  const { feature, levels, place, warnings } = await partPlan(file, setup);
  assert.deepEqual(feature, { gap: 6, thickness: 2 });
  assert.equal(place.sink, 0.25);
  assert.deepEqual(warnings, []);
  for (const [name, cell, near, n, firstCell, measuredCells, measuredMinutes] of [
    ['draft', 0.8824, 0.8824, 1, 0.16, 144_684, 8.2],
    ['standard', 0.5607, 1.1214, 5, 0.09, 678_150, 22.3],
    ['fine', 0.5, 0.5, 5, 0.09, 785_268, null],
  ]) {
    const { surfaceCell, cells, minutes, opts } = levels[name];
    assert.equal(surfaceCell, cell);
    assert.equal(opts.size, 8 * cell);
    assert.equal(opts.level, 3);
    assert.equal(opts.near, near);
    assert.deepEqual(opts.layers, { n, first: cell * firstCell, ratio: 1.3 });
    assert.ok(Math.abs(cells / measuredCells - 1) < 0.3);
    if (measuredMinutes !== null) assert.ok(Math.abs(minutes / measuredMinutes - 1) < 0.3);
  }
});

test('drag levels build the whole body and share the force monitor reference area', async (t) => {
  const file = await block(t), options = { ...setup, physics: 'drag', flow: '-y', up: '-x', U: 40, W: -1 };
  const { physics, place, reference, levels, warnings } = await partPlan(file, options);
  assert.equal(physics, 'drag');
  assert.equal(place.sink, 1);
  assert.equal(reference.length, 11);
  assert.equal(reference.smoothAftPct, 0);
  assert.ok(Math.abs(reference.area - 5 * 17) < 0.1);
  assert.ok(reference.Re > 2000);
  assert.deepEqual(warnings, []);
  for (const { opts, tune, surfaceCell } of Object.values(levels)) {
    const { meta, files } = await generalPartCase(file, opts, tune);
    assert.equal(meta.solver, 'simpleFoam');
    assert.equal(meta.scale, 1);
    assert.equal(meta.heatIn, 0);
    assert.equal(meta.area, reference.area);
    assert.deepEqual(meta.box, place.box);
    assert.equal(opts.walls, 'slip');
    assert.equal(opts.floor, 'wall');
    assert.equal(opts.size / 2 ** opts.level, surfaceCell);
    assert.ok(opts.layers.first >= 0.09 * surfaceCell);
    assert.match(files['system/snappyHexMeshDict'], /wake \{ type searchableBox/);
    assert.match(files['constant/turbulenceProperties'], /RASModel kOmegaSST/);
    assert.match(files['system/controlDict'], /endTime 3000;/);
    assert.match(files['system/fvSolution'], /nSweeps 3;/);
    assert.match(files['system/fvSolution'], /cache \{ grad\(U\); grad\(p\); \}/);
    assert.match(files.Allrun, /runApplication renumberMesh -overwrite\nrunApplication potentialFoam/);
    const check = await generalPartCase(file, { ...opts, meshOnly: true }, tune);
    assert.doesNotMatch(check.files.Allrun, /renumberMesh/);
  }
  assert.ok(levels.draft.opts.wake.length < levels.standard.opts.wake.length);
  assert.ok(levels.draft.opts.size / 2 ** levels.draft.opts.wake.level
    > levels.standard.opts.size / 2 ** levels.standard.opts.wake.level);
});

test('drag finds a smooth path from the front to the rear of a sphere on either signed axis', async (t) => {
  const file = await sphere(t);
  for (const flow of ['+x', '-y']) {
    const { reference } = await partPlan(file, { ...setup, physics: 'drag', mount: 'float', flow });
    assert.ok(reference.smoothAftPct > 95, flow);
  }
});

test('drag finds smooth separation across a cylinder and sharp separation along its axis', async (t) => {
  const outline = Array.from({ length: 48 }, (_, i) => circlePoint(2 * Math.PI * i / 48));
  const file = await extrudedStl(t, 'cylinder', outline), options = { ...setup, physics: 'drag', mount: 'float' };
  const across = await partPlan(file, options);
  const along = await partPlan(file, { ...options, flow: '-z', up: '+x' });
  assert.ok(across.reference.smoothAftPct > 95);
  assert.equal(along.reference.smoothAftPct, 0);
});

test('drag finds little smooth separation when the nose is rounded and the rear is sharp', async (t) => {
  const nose = Array.from({ length: 25 }, (_, i) => circlePoint(Math.PI / 2 + Math.PI * i / 24));
  const file = await extrudedStl(t, 'rounded-nose', [...nose, [15, -10], [15, 10]]);
  const { reference } = await partPlan(file, { ...setup, physics: 'drag', mount: 'float' });
  assert.ok(reference.smoothAftPct < 5);
});

test('low-Re drag uses the laminar schemes and slip below a floating part', async (t) => {
  const file = await block(t);
  const { place, reference, levels } = await partPlan(file,
    { ...setup, physics: 'drag', mount: 'float', U: 0.15, W: undefined });
  const { opts, tune } = levels.standard, { meta, files } = await generalPartCase(file, opts, tune);
  assert.ok(reference.Re < 2000);
  assert.equal(tune.rans, null);
  assert.equal(meta.sink, 0);
  assert.equal(opts.floor, 'slip');
  assert.deepEqual(meta.box, place.box);
  assert.match(files['system/blockMeshDict'], /floor \{ type symmetry;/);
  assert.match(files['constant/turbulenceProperties'], /simulationType laminar;/);
  assert.match(files['system/fvSchemes'], /div\(phi,U\) bounded Gauss linearUpwindV grad\(U\);/);
  assert.doesNotMatch(files['system/fvSchemes'], /div\(phi,(k|omega)\)/);
});

test('drag warns about blockage and coarsens meshes that would exceed their budgets', async (t) => {
  const file = await block(t), options = { ...setup, physics: 'drag', U: 40 };
  const tight = await partPlan(file, { ...options, margins: { side: 0.1, top: 0.1 } });
  assert.ok(tight.reference.blockagePct > 5);
  assert.match(tight.warnings[0], /The part blocks .+% of the duct/);
  const roomy = await partPlan(file, { ...options, margins: { up: 1000, down: 1000, side: 1000, top: 1000 } });
  assert.deepEqual(roomy.warnings, []);
  for (const [name, budget] of [['draft', 300_000], ['standard', 1_500_000], ['fine', 3_000_000]]) {
    assert.ok(roomy.levels[name].cells <= budget);
    assert.ok(roomy.levels[name].surfaceCell > tight.levels[name].surfaceCell);
    assert.match(roomy.levels[name].warnings[0], /Stopped at the .+-cell budget/);
  }
});

test('drag settles early when flat, on agreeing means with no trend when it wobbles, and reports only what was checked', () => {
  const rows = (n, f) => Array.from({ length: n }, (_, k) => [k + 1, f(k + 1)]);
  const start = (i) => 10 * Math.exp(-i / 15), wobble = (i) => 0.02 * Math.sin(i / 7);
  const settles = (f, from = 1) => { for (let n = from; ; n++) { const at = dragSettledAt(rows(n, f)); if (at !== null) return at; } };
  // a smooth run is flat within 0.2% over its last 100 iterations long before two 200-iteration means exist
  const smooth = (i) => 1 + start(i);
  let at = settles(smooth);
  assert.ok(at > 200 && at < 260, `settled at ${at}`);
  assert.equal(dragAveraged(at), 100);
  // a 2% wobble is never flat: it waits for two 200-iteration means
  const wake = (i) => 1 + start(i) + wobble(i);
  assert.equal(dragSettledAt(rows(399, wake)), null);
  at = settles(wake, 400);
  assert.ok(at >= 400 && at < 520, `settled at ${at}`);
  assert.equal(dragAveraged(at), 200);
  // a hump whose two means agree while the last 200 iterations still fall by 5%
  const hump = (i) => 1 + wobble(i) + 0.05 * (1 - Math.abs(i - 200) / 200);
  const [a, b] = [[0, 200], [200, 400]].map(([i, j]) => rows(400, hump).slice(i, j).reduce((sum, r) => sum + r[1], 0) / 200);
  assert.ok(Math.abs(a - b) < 0.005 * b);
  assert.equal(dragSettledAt(rows(400, hump)), null);
  // a start-up plateau is not an answer: nothing settles in the first 200 iterations
  assert.equal(dragSettledAt(rows(199, () => 1)), null);
  assert.equal(dragSettledAt(rows(200, () => 1)), 200);
  assert.equal(dragSettledAt(rows(150, (i) => i <= 50 ? 2 : 1)), null);
  // a ramp that ends in a flat tail settles on the tail, and the reported mean is the tail's, not the ramp's
  const ramp = (i) => 1 + 0.01 * Math.max(0, 201 - i);
  at = settles(ramp);
  assert.equal(at, 300);
  const reported = rows(at, ramp).slice(-dragAveraged(at)).reduce((sum, r) => sum + r[1], 0) / dragAveraged(at);
  assert.ok(Math.abs(reported - 1) < 1e-3, `reported ${reported}`);
  // a run that never settled, or settled on its means, averages 200
  assert.equal(dragAveraged(null), 200);
  assert.equal(dragAveraged(400), 200);
});
