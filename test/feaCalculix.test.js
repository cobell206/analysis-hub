// Mesh, deck and result checks without a solver image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cross, dot, meshScript, readMesh, sub, surfaceMesh } from '../server/fea/mesh.js';
import { nodalLoads, readResults, writeDeck } from '../server/fea/calculix.js';
import { chooseSolver, compareMeshes, solvePart } from '../server/fea/solve.js';

const fixture = ext => readFileSync(new URL('./fixtures/fea/part.' + ext, import.meta.url), 'utf8');
const mesh = readMesh(fixture('msh'));
const request = {
  material: { name: 'steel\n*STEP', E: 200000, nu: 0.3 },
  supports: [{ name: 'base', type: 'fixed', tags: [13] }],
  cases: [{ name: 'pull\n*END STEP', loads: [{ type: 'force', tags: [14], vector: [30,0,0] }] }],
};
const close = (actual, expected) => assert.ok(Math.abs(actual-expected) < 1e-9, actual + ' expected ' + expected);
const closeVector = (a,b) => a.forEach((v,i) => close(v,b[i]));

function totals(forces, about) {
  const force = [0,0,0], moment = [0,0,0];
  for (const [n,f] of forces) {
    const m = cross(sub(mesh.points[n], about), f);
    for (let i = 0; i < 3; i++) {
      force[i] += f[i];
      moment[i] += m[i];
    }
  }
  return { force, moment };
}

test('the mesh uses Delaunay and repairs folded edges before splitting outward faces', () => {
  const geo = meshScript({ size: 2, minSize: 1 });
  assert.match(geo, /Mesh.Algorithm3D = 1;/);
  assert.match(geo, /Mesh.ElementOrder = 2;/);
  assert.throws(() => meshScript({ size: '1; Exit;', minSize: 1 }), /meshing failed/);
  const repaired = readMesh(fixture('msh').replace('5 0.5 0 0', '5 1.5 0 0'));
  assert.equal(repaired.straightened, 1);
  assert.deepEqual(repaired.points, mesh.points);
  const { positions, triangles, faceIds } = surfaceMesh(mesh);
  assert.equal(faceIds.length, 16);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a,b,c] = Array.from(triangles.slice(i,i+3), n => positions.slice(n*3,n*3+3));
    assert.ok(dot(cross(sub(b,a),sub(c,a)),sub(a,[0.25,0.25,0.25])) > 0);
  }
});

test('a uniform force goes to the midpoints in proportion to face area', () => {
  const forces = nodalLoads(mesh, [{ type: 'force', tags: [11,14], vector: [12,6,-3] }]);
  const fraction = 1/(1+Math.sqrt(3));
  closeVector(forces.get(1), [0,0,0]);
  closeVector(forces.get(5), [4,2,-1].map(v => v*fraction));
  closeVector(forces.get(6), [4,2,-1]);
  closeVector(totals(forces, [0,0,0]).force, [12,6,-3]);
});

test('pressure points into the solid and follows a curved face', () => {
  const load = { type: 'pressure', tags: [11], value: 10 };
  const forces = nodalLoads(mesh, [load]);
  closeVector(totals(forces, [0,0,0]).force, [0,0,5]);
  const curved = readMesh(fixture('msh').replace('5 0.5 0 0', '5 0.5 0 -0.1'));
  const result = totals(nodalLoads(curved, [load]), [0,0,0]);
  closeVector(result.force, [0,-2/3,5]);
});

test('a couple has zero resultant and the requested moment about an offset point', () => {
  const about = [7,-4,15], vector = [3,-2,8];
  const forces = nodalLoads(mesh, [{ type: 'moment', tags: [11,12], vector, about }]);
  const result = totals(forces, about);
  closeVector(result.force, [0,0,0]);
  closeVector(result.moment, vector);
});

test('the deck swaps the last edges, isolates steps and rejects unsafe numbers and free parts', () => {
  const { deck, fixed } = writeDeck(mesh, { ...request, cases: [...request.cases, ...request.cases] }, 'direct');
  assert.match(deck, /\*ELEMENT, TYPE=C3D10, ELSET=BODY\n1, 1, 2, 3, 4, 5, 6, 7, 8, 10, 9/);
  assert.equal(deck.match(/^\*CLOAD, OP=NEW$/gm).length, 2);
  assert.equal(deck.match(/^\*END STEP$/gm).length, 2);
  assert.match(deck, /NAME=MAT_steel__STEP/);
  assert.equal(fixed.size, 6);
  assert.throws(() => writeDeck(mesh, { ...request, supports: [] }, 'direct'), /free to move/);
  assert.throws(() => writeDeck(mesh, { ...request, material: { E: '1\n*STEP', nu: 0.3 } }, 'direct'), /invalid material/);
  assert.throws(() => nodalLoads(mesh, [{ type: 'force', tags: [11,99], vector: [1,2,3] }]), /surface not found/);
});

test('fixed-width results retain each case and account for a load on a fixed node', () => {
  const job = writeDeck(mesh, { ...request, cases: [...request.cases, ...request.cases] }, 'iterative');
  const frd = fixture('frd'), dat = fixture('dat');
  const { cases, surface } = readResults(mesh, job, frd+frd, dat + '\n                        S T E P       2\n\n                                INCREMENT     1\n\n' + dat, 0.1);
  assert.equal(cases.length, 2);
  assert.equal(surface.cases.length, 2);
  assert.equal(surface.positions.length, 30);
  assert.ok(surface.triangles instanceof Uint32Array);
  assert.ok(surface.faceIds instanceof Uint32Array);
  assert.ok(surface.cases[0].stress instanceof Float32Array);
  assert.ok(surface.cases[1].displacement instanceof Float32Array);
  close(cases[0].maxStress, Math.sqrt(1200));
  close(cases[0].maxDisplacement, 0.001);
  closeVector(cases[0].reactions, [-30,0,0]);
  closeVector(cases[0].applied, [30,0,0]);
  assert.ok(cases[0].peaks[0].nearSupport);
  assert.throws(() => readResults(mesh, job, frd, dat, 0.1), /missing solver results/);
  assert.throws(() => readResults(mesh, job, frd, dat.replace('-1.000000E+01', '-1.100000E+01'), 0.1), /balance/);
});

test('a pure moment must balance even when the net force is zero', () => {
  const job = writeDeck(mesh, { ...request, cases: [{ name: 'twist', loads: [
    { type: 'moment', tags: [11], vector: [0,0,10], about: [0,0,0] },
  ] }] }, 'direct');
  const dat = fixture('dat').replaceAll('-1.000000E+01', '0.000000E+00');
  assert.throws(() => readResults(mesh, job, fixture('frd'), dat, 0.1), /balance/);
});

test('a climbing corner does not hide the highest settled stress', () => {
  const result = (corner, other) => ({ mesh: { size: 1 }, cases: [{ name: 'pull', peaks: [
    { at: [0,0,0], stress: corner }, { at: [10,0,0], stress: other },
  ] }] });
  const first = compareMeshes(result(150,100), result(156,101));
  assert.equal(first.cases[0].highestSettledStress, 156);
  const { peaks, highestSettledStress } = compareMeshes(result(156,101), result(188,102)).cases[0];
  assert.deepEqual(peaks.map(p => p.settled), [false,true]);
  assert.equal(peaks[0].climbing, true);
  assert.equal(highestSettledStress, 102);
});

test('auto reserves memory and cancellation works before starting Docker', async () => {
  assert.equal(chooseSolver('auto', 527000), 'direct');
  assert.equal(chooseSolver('auto', 812000), 'direct');
  assert.equal(chooseSolver('auto', 1375000), 'iterative');
  await assert.rejects(solvePart('.', request, { signal: AbortSignal.abort() }), /cancelled/);
});
