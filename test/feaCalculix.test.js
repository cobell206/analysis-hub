// Mesh, deck and result checks without a solver image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cornerVolume, cross, dot, jacobianCoefficients, meshScript, meshVolume, readMesh, sub, surfaceMesh } from '../server/fea/mesh.js';
import { nodalLoads, readResults, writeDeck, peaks } from '../server/fea/calculix.js';
import { chooseSolver, compareMeshes, runContainer, solvePart } from '../server/fea/solve.js';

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

// Shape functions written independently of mesh.js, with Gmsh's node order.
const edgeNodes = [[0,1], [1,2], [2,0], [0,3], [2,3], [1,3]];
function determinant(points, l) {
  const [a,b,c,d] = l;
  const dN = [];
  // Derivatives of the ten shape functions with respect to the first three barycentric coordinates, d = 1 - a - b - c eliminated.
  const corner = [[4*a-1,0,0], [0,4*b-1,0], [0,0,4*c-1], [-(4*d-1),-(4*d-1),-(4*d-1)]];
  for (const g of corner.slice(0,3)) dN.push(g);
  dN.splice(3, 0, corner[3]);
  const grad = (i, j) => {
    const e = [[1,0,0],[0,1,0],[0,0,1],[-1,-1,-1]];
    const lv = [a,b,c,d];
    return e[i].map((v,k) => 4*(v*lv[j] + lv[i]*e[j][k]));
  };
  const rows = [dN[0], dN[1], dN[2], dN[3], ...edgeNodes.map(([i,j]) => grad(i,j))];
  const J = [0,1,2].map(col => [0,1,2].map(k => rows.reduce((sum, r, n) => sum + r[col]*points[n][k], 0)));
  // The derivatives are taken with the fourth coordinate eliminated, which flips the orientation.
  return -dot(cross(J[0], J[1]), J[2]);
}
const nodeList = m => m.tets[m.tets.length-1].map(n => m.points[n]);

test('an element that folds only between the old sample points is repaired, and a curved element has its exact volume', () => {
  const text = fixture('msh').replace('6 0.5 0.5 0', '6 0.5 0.1710526315789474 0').replace('10 0.5 0 0.5', '10 0.5 0 0.1875');
  // Read it without the repair by taking the points before straightening.
  const raw = text.split('\n').filter(l => /^(\d+) [\d.-]+ [\d.-]+ [\d.-]+$/.test(l)).map(l => l.split(' ').slice(1).map(Number));
  let lowest = Infinity;
  const n = 40;
  for (let i = 0; i <= n; i++) for (let j = 0; i+j <= n; j++) for (let k = 0; i+j+k <= n; k++) {
    lowest = Math.min(lowest, determinant(raw, [i/n, j/n, k/n, (n-i-j-k)/n]));
  }
  assert.ok(lowest < 0, 'the test element does not fold: ' + lowest);
  assert.ok(Math.min(...jacobianCoefficients(raw)) < 0.05);
  const repaired = readMesh(text);
  assert.equal(repaired.straightened, 1);
  close(meshVolume(repaired), 1/6);
  // One midpoint pushed outward bulges the element: compare with integrating the Jacobian on a fine grid.
  const bulged = readMesh(fixture('msh').replace('6 0.5 0.5 0', '6 0.55 0.55 0'));
  assert.equal(bulged.straightened, 0);
  const points = nodeList(bulged);
  // Five-point rule, exact for cubics, on the Jacobian determinant.
  const rule = [[[.25,.25,.25,.25], -0.8], ...[0,1,2,3].map(i => [[0,1,2,3].map(j => j === i ? .5 : 1/6), 0.45])];
  const sum = rule.reduce((total, [l, w]) => total + w*determinant(points, l), 0);
  assert.ok(Math.abs(meshVolume(bulged) - cornerVolume(bulged)) > 1e-3);
  close(meshVolume(bulged), sum/6);
});

test('a peak that was flagged as a corner on the coarse mesh never settles, and a support peak is not the highest settled stress', () => {
  const peak = (stress, extra) => ({ at: [0,0,0], stress, ...extra });
  const result = peaks => ({ mesh: { size: 1 }, cases: [{ name: 'pull', peaks }] });
  const { peaks, highestSettledStress } = compareMeshes(result([peak(100, { sharpCorner: true })]), result([peak(101, { sharpCorner: false })])).cases[0];
  assert.equal(peaks[0].settled, false);
  assert.equal(highestSettledStress, null);
  const near = compareMeshes(result([peak(100), { at: [10,0,0], stress: 60 }]),
    result([peak(101, { nearSupport: true }), { at: [10,0,0], stress: 60 }])).cases[0];
  assert.equal(near.peaks[0].settled, true);
  assert.equal(near.highestSettledStress, 60);
});

test('a stress beside a support on the coarser mesh does not confirm one in the open on the finer', () => {
  const result = peaks => ({ mesh: { size: 1 }, cases: [{ name: 'pull', peaks }] });
  const [peak] = compareMeshes(result([{ at: [0,0,0], stress: 100, nearSupport: true }]), result([{ at: [0,0,0], stress: 101, nearSupport: false }])).cases[0].peaks;
  assert.equal(peak.settled, false);
});

test('a load whose line of action nearly meets the reference node is not refused for rounded reactions', () => {
  // Face 14 is loaded along its own centroid direction, so the moment about node 1 is almost zero
  // while the force is not. Reactions come from solving equilibrium, then rounded to seven digits like the solver prints them.
  const load = { type: 'force', tags: [14], vector: [30,30,30.000001] };
  const job = writeDeck(mesh, { ...request, cases: [{ name: 'tilt', loads: [load] }] }, 'direct');
  const forces = job.cases[0].forces;
  const total = [0,0,0], moment = [0,0,0];
  for (const [n, f] of forces) {
    const m = cross(mesh.points[n], f);
    for (let i = 0; i < 3; i++) {
      total[i] += f[i];
      moment[i] += m[i];
    }
  }
  // Moment of the reactions at nodes 7 (0,.5,0) and 8 (0,0,.5) about node 1: x = .5(R7z - R8y), y = .5 R8x, z = -.5 R7x.
  const R8 = [-2*moment[1], 0, 0], R7 = [2*moment[2], 0, -2*moment[0]];
  const R1 = total.map((t,i) => -t - R7[i] - R8[i]);
  const fixedForce = new Map([1,3,4,7,9,8].map(n => [n, [0,0,0]]));
  fixedForce.set(1, R1);
  fixedForce.set(7, R7);
  fixedForce.set(8, R8);
  // RF at a fixed node includes the applied load there.
  for (const [n, rf] of fixedForce) {
    const applied = forces.get(n) ?? [0,0,0];
    fixedForce.set(n, rf.map((v,i) => v + applied[i]));
  }
  const dat = '     forces (fx,fy,fz) for set FIX and time  0.1000000E+01\n\n' + [...fixedForce].map(([n, f]) =>
    String(n).padStart(10) + f.map(v => (v < 0 ? ' ' : '  ') + v.toExponential(6).replace(/e([+-])(\d)$/, 'E$10$2').toUpperCase()).join('')).join('\n') + '\n';
  const result = readResults(mesh, job, fixture('frd'), dat, 0.1);
  assert.ok(result.cases[0].imbalance < 0.01, 'imbalance ' + result.cases[0].imbalance);
});

// A stand-in for the docker command, so queueing, limits and fallbacks are tested without an image.
// The body gets `job(options, changes)`, which runs a solve on a throwaway STEP file.
function withStub(script, body) {
  const dir = mkdtempSync(join(tmpdir(), 'fea-stub-'));
  writeFileSync(join(dir, 'docker'), '#!/bin/sh\n' + script);
  chmodSync(join(dir, 'docker'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = dir + ':' + path;
  const folders = [dir];
  const job = (options = {}, changes = {}) => {
    const work = mkdtempSync(join(tmpdir(), 'fea-work-'));
    folders.push(work);
    writeFileSync(join(work, 'source.step'), 'ISO-10303-21;');
    return solvePart(work, { ...stubRequest, ...changes }, options);
  };
  return Promise.resolve(body(job)).finally(() => {
    process.env.PATH = path;
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });
}
const fixtureDir = new URL('./fixtures/fea/', import.meta.url).pathname;
// Plays Gmsh (a mesh of the fixture part) or CalculiX (the fixture results, after $FIRST_FAILS direct runs).
const solverStub = `all="$*"; dir=""
while [ $# -gt 0 ]; do case "$1" in -v) [ -z "$dir" ] && dir="\${2%%:*}"; shift;; esac; shift; done
case "$all" in
  *gmsh*) echo "Solids 1"; echo "CAD volume 0.1666666666666667"; cp "${fixtureDir}part.msh" "$dir/part.msh" ;;
  *ccx*) echo " STEP 1"; echo "iteration= 1, error= 1.0e-02, limit=1.0e-05"
    if grep -q SPOOLES "$dir/part.inp"; then exit 137; fi
    cp "${fixtureDir}part.frd" "$dir/part.frd"; cp "${fixtureDir}part.dat" "$dir/part.dat"
    echo "Maximum resident set size (kbytes): 1048576" >&2 ;;
esac
`;
const stubRequest = { ...request, source: 'source.step', mesh: { size: 1, minSize: 0.5 }, solver: 'auto' };

test('onProgress gets whole lines, however the output is chunked', { skip: process.platform === 'win32' }, () => withStub(
  'printf "a\\nb"; sleep 0.1; printf "c\\nd\\n"; printf "last"', async () => {
    const lines = [];
    await runContainer('.', ['x'], { image: 'any', onProgress: line => lines.push(line) });
    assert.deepEqual(lines, ['a', 'bc', 'd', 'last']);
  }));

test('auto retries iteratively when the direct solver runs out of memory, and streams the results file', { skip: process.platform === 'win32' }, () => withStub(solverStub, async job => {
  const lines = [];
  const result = await job({ onProgress: line => lines.push(line) });
  assert.equal(result.solver, 'iterative');
  assert.equal(result.fellBack, true);
  assert.equal(result.cases.length, 1);
  assert.ok(lines.includes('Solving') && lines.some(l => /^iteration= 1/.test(l)));
  assert.ok(!lines.some(l => /^CAD volume/.test(l)));
}));

test('a refused balance is retried once and the retry is reported', { skip: process.platform === 'win32' }, () => withStub(
  // The first run prints a wrong reaction; the marker file next to the stub makes the second one right.
  solverStub.replace(`cp "${fixtureDir}part.dat" "$dir/part.dat"`, `if [ -e "$(dirname "$0")/tried" ]; then cp "${fixtureDir}part.dat" "$dir/part.dat"
    else touch "$(dirname "$0")/tried"; sed 's/-1.000000E+01/-1.100000E+01/' "${fixtureDir}part.dat" > "$dir/part.dat"; fi`)
    .replace('if grep -q SPOOLES "$dir/part.inp"; then exit 137; fi', ''), async job => {
    const result = await job({}, { solver: 'direct' });
    assert.equal(result.retry.reason, 'reactions do not balance the loads');
    assert.ok(result.retry.imbalance > 0.01);
    assert.equal(result.fellBack, false);
    assert.ok(result.cases[0].imbalance < 0.01);
  }));

test('a mesh missing its volume reaches the caller as an incomplete mesh', { skip: process.platform === 'win32' }, () => withStub(
  solverStub.replace('0.1666666666666667', '0.5'), async job => {
    await assert.rejects(job(), /incomplete mesh/);
  }));

test('a part the quick surface mesher fails on is meshed by the slower one', { skip: process.platform === 'win32' }, () => withStub(
  solverStub.replace('*gmsh*) echo', '*gmsh*) grep -q "Mesh.Algorithm = 1;" "$dir/part.geo" || exit 1; echo')
    .replace('if grep -q SPOOLES "$dir/part.inp"; then exit 137; fi', ''), async job => {
    assert.equal((await job()).mesh.adapted, true);
  }));

test('supports take three places among the peaks at most, and hide their own neighbours', () => {
  // points 10 mm apart: eight supported ones on top, then a neighbour of the last, then six in the open
  const line = Array.from({ length: 15 }, (_, i) => [10*i, 0, 0]);
  line[8] = [71, 0, 0];
  const found = peaks({ points: [null, ...line], tets: [] }, [0, ...line.map((_,i) => 100 - i)], new Set([1,2,3,4,5,6,7,8]), 1, new Set());
  assert.deepEqual(found.map(p => p.stress), [100,99,98,91,90,89,88,87]);
  assert.deepEqual(found.map(p => p.nearSupport), [true,true,true,false,false,false,false,false]);
  assert.ok(!('listed' in found[0]));
});

test('a job past its time limit is stopped and says to use a coarser mesh', { skip: process.platform === 'win32' }, () => withStub('exec sleep 30', async job => {
  const start = Date.now();
  await assert.rejects(job({}, { limitSeconds: 0.3 }), /passed its time limit: use a coarser mesh/);
  assert.ok(Date.now() - start < 5000);
  await assert.rejects(job({}, { limitSeconds: 0 }), /invalid time limit/);
}));

test('a queued job is cancelled at once, not when the jobs ahead of it finish', { skip: process.platform === 'win32' }, () => withStub('exec sleep 30', async job => {
  const first = new AbortController(), second = new AbortController();
  const ahead = job({ signal: first.signal });
  const waiting = job({ signal: second.signal });
  await new Promise(r => setTimeout(r, 500));
  const start = Date.now();
  second.abort();
  await assert.rejects(waiting, /cancelled/);
  assert.ok(Date.now() - start < 200, 'took ' + (Date.now() - start) + ' ms');
  first.abort();
  await assert.rejects(ahead, /cancelled/);
}));
