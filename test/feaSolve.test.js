// Textbook checks on STEP parts built and solved inside the local image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cornerVolume, meshScript, meshVolume, readMesh } from '../server/fea/mesh.js';
import { compareMeshes, runContainer, solvePart } from '../server/fea/solve.js';

const image = process.env.FEA_IMAGE || 'analysis/fea';
const probe = spawnSync('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], { encoding: 'utf8' });
const skip = probe.status === 0 ? false : probe.error ? 'Docker unavailable' :
  /permission denied|cannot connect/i.test(probe.stderr) ? 'Docker socket unavailable' : 'Missing image ' + image;
const material = { name: 'steel', E: 200000, nu: 0.3, yield: 250, density: 7.85e-6 };
const box = (x,y,z) => `Box(1) = {0,0,0,${x},${y},${z}};`;
const end = (x,y,z) => [x,0,0,x,y,z];
const disk = (z,r) => [-r,-r,z,r,r,z];

// Reimport the STEP before selecting faces because the export can renumber them.
async function part(t, shape, base, loaded, mesh, loads, onStress, extra = {}) {
  const dir = await mkdtemp('fea-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const geo = async (name, script) => {
    await writeFile(join(dir, name), 'SetFactory("OpenCASCADE");\n' + script);
    const { code, log } = await runContainer(dir, ['gmsh','-nopopup','-v','4','-parse_and_exit',name], { image });
    assert.equal(code, 0, log);
    return log;
  };
  await geo('build.geo', shape + '\nSave "source.step";\n');
  const select = (name, bounds) => {
    const limits = bounds.map((x,i) => x + (i < 3 ? -0.05 : 0.05));
    return `${name}() = Surface In BoundingBox{${limits.join(',')}};
For i In {0:#${name}()-1}
  Printf("${name} %g", ${name}(i));
EndFor`;
  };
  const log = await geo('faces.geo', `Geometry.OCCTargetUnit = "MM";
v() = ShapeFromFile("source.step");
${select('base', base)}
${select('loaded', loaded)}`);
  const tags = name => Array.from(log.matchAll(new RegExp(name + ' (\\d+)', 'g')), m => Number(m[1]));
  const fixed = tags('base'), selected = tags('loaded');
  assert.ok(fixed.length && selected.length, log);
  const request = {
    source: 'source.step', material, mesh, solver: 'auto',
    supports: [{ name: 'base', type: 'fixed', tags: fixed }],
    cases: loads.map((load,i) => ({ name: 'case ' + i, loads: [{ ...load, tags: selected }] })),
    ...extra.request,
  };
  return solvePart(dir, request, { image, onStress, ...extra.options });
}

function samples(result, index, measure) {
  const { positions, cases } = result.surface;
  const { stress, displacement } = cases[index];
  const values = [];
  for (let i = 0; i < stress.length; i++) {
    const p = positions.subarray(3*i, 3*i+3);
    const value = measure(p, stress[i], displacement.subarray(3*i, 3*i+3));
    if (value !== undefined) values.push(value);
  }
  return values;
}

function mean(values) {
  assert.ok(values.length, 'no points in the measurement region');
  return values.reduce((sum,v) => sum+v, 0)/values.length;
}

function check(t, label, actual, expected, tolerance) {
  t.diagnostic(label + ' measured ' + actual + ' expected ' + expected);
  assert.ok(Math.abs(actual/expected - 1) <= tolerance, label + ' outside ' + 100*tolerance + '%');
}

test('bar in tension', { skip }, async t => {
  const L = 100, A = 100, F = 1000;
  const result = await part(t, box(L,10,10), end(0,10,10), end(L,10,10), { size: 2, minSize: 2 },
    [F, F/2].map(f => ({ type: 'force', vector: [f,0,0] })));
  for (const [index, force] of [F,F/2].entries()) {
    const stress = samples(result, index, ([x], s) => x > 40 && x < 60 ? s : undefined);
    const extension = samples(result, index, ([x], s, u) => x > L-0.01 ? u[0] : undefined);
    check(t, 'stress MPa', mean(stress), force/A, 0.01);
    check(t, 'extension mm', mean(extension), force*L/(A*material.E), 0.01);
  }
});

test('slender cantilever', { skip }, async t => {
  const L = 200, F = 100, I = 10**4/12;
  const result = await part(t, box(L,10,10), end(0,10,10), end(L,10,10), { size: 2, minSize: 2 },
    [{ type: 'force', vector: [0,0,-F] }]);
  const tip = samples(result, 0, ([x], s, u) => x > L-0.01 ? -u[2] : undefined);
  const bending = samples(result, 0, ([x,,z], s) =>
    Math.abs(x-L/2) < 2 && (z < 0.01 || z > 9.99) ? s*(L/2)/(L-x) : undefined);
  check(t, 'tip deflection mm', mean(tip), F*L**3/(3*material.E*I), 0.02);
  check(t, 'mid-span stress MPa', mean(bending), F*(L/2)*5/I, 0.03);
});

test('plate with a central hole', { skip }, async t => {
  const L = 300, W = 100, h = 2, radius = 10, remote = 10;
  const shape = `${box(L,W,h)}
Cylinder(2) = {${L/2},${W/2},-1,0,0,${h+2},${radius}};
BooleanDifference{ Volume{1}; Delete; }{ Volume{2}; Delete; }`;
  const result = await part(t, shape, end(0,W,h), end(L,W,h), { size: 2, minSize: 0.5 },
    [{ type: 'force', vector: [remote*W*h,0,0] }]);
  const bore = samples(result, 0, ([x,y], s) =>
    Math.abs(Math.hypot(x-L/2,y-W/2)-radius) < 0.02 ? s : undefined);
  check(t, 'peak over gross remote stress', Math.max(...bore)/remote, 3.14, 0.05);
});

test('thick cylinder under internal pressure', { skip }, async t => {
  const r = 10, R = 20, L = 80, pressure = 100;
  const shape = `Cylinder(1) = {0,0,0,0,0,${L},${R}};
Cylinder(2) = {0,0,-1,0,0,${L+2},${r}};
BooleanDifference{ Volume{1}; Delete; }{ Volume{2}; Delete; }`;
  const hoop = [];
  const measure = ([x,y,z], [xx,yy,,xy]) => {
    const radius = Math.hypot(x,y);
    if (Math.abs(radius-r) < 0.01 && Math.abs(z-L/2) < 5) {
      hoop.push((y*y*xx + x*x*yy - 2*x*y*xy)/radius**2);
    }
  };
  await part(t, shape, disk(0,R), [-r,-r,0,r,r,L], { size: 2, minSize: 1 },
    [{ type: 'pressure', value: pressure }], measure);
  check(t, 'bore hoop stress MPa', mean(hoop), pressure*(R**2+r**2)/(R**2-r**2), 0.03);
});

test('shaft under an end moment', { skip }, async t => {
  const d = 20, L = 100, T = 10000;
  const result = await part(t, `Cylinder(1) = {0,0,0,0,0,${L},${d/2}};`, disk(0,d/2), disk(L,d/2),
    { size: 2, minSize: 1 }, [{ type: 'moment', vector: [0,0,T], about: [0,0,L] }]);
  const shear = samples(result, 0, ([x,y,z], s) =>
    Math.abs(z-L/2) < 5 && Math.abs(Math.hypot(x,y)-d/2) < 0.01 ? s/Math.sqrt(3) : undefined);
  check(t, 'torsion shear stress MPa', mean(shear), 16*T/(Math.PI*d**3), 0.03);
});

// The same bracket with a sharp and a rounded inside corner. Only the rounded one has a stress to report.
test('a sharp inside corner is flagged, a rounded one settles', { skip }, async t => {
  const legs = 'Box(1) = {0,0,0,100,10,20}; Box(2) = {0,0,0,10,60,20};\n';
  const sharp = legs + 'BooleanUnion{ Volume{1}; Delete; }{ Volume{2}; Delete; }';
  const rounded = legs + `Box(3) = {9,9,0,7,7,20}; Cylinder(4) = {16,16,-1,0,0,22,6};
BooleanDifference(5) = { Volume{3}; Delete; }{ Volume{4}; Delete; };
BooleanUnion{ Volume{1}; Delete; }{ Volume{2,5}; Delete; }`;
  const solve = (shape, size) => part(t, shape, [0,60,0,10,60,20], [100,0,0,100,10,20], { size, minSize: size/4 },
    [{ type: 'force', vector: [0,-200,0] }]);
  const inCorner = ({ cases: [{ peaks }] }) => peaks.find(p => Math.hypot(p.at[0]-11, p.at[1]-11) < 5);
  const [a, b] = [await solve(sharp, 5), await solve(sharp, 2.5)];
  t.diagnostic('sharp corner MPa ' + inCorner(a).stress + ' then ' + inCorner(b).stress);
  assert.ok(inCorner(b).stress > 1.1*inCorner(a).stress);
  assert.equal(inCorner(b).sharpCorner, true);
  assert.equal(compareMeshes(a, b).cases[0].peaks.find(p => p.sharpCorner).settled, false);
  const [c, d] = [await solve(rounded, 5), await solve(rounded, 2.5)];
  t.diagnostic('rounded corner MPa ' + inCorner(c).stress + ' then ' + inCorner(d).stress);
  assert.equal(inCorner(d).sharpCorner, false);
  assert.ok(Math.abs(inCorner(d).stress/inCorner(c).stress - 1) < 0.05);
});

// A coarse disk is a 14-sided polygon to the corner nodes, 3% short, but the curved elements fill it.
test('a coarse round part passes the volume check by its curved volume only', { skip }, async t => {
  const dir = await mkdtemp('fea-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'build.geo'), 'SetFactory("OpenCASCADE");\nCylinder(1) = {0,0,0,0,0,10,10};\nSave "source.step";\n');
  await runContainer(dir, ['gmsh','-nopopup','-parse_and_exit','build.geo'], { image });
  await writeFile(join(dir, 'part.geo'), meshScript({ size: 12, minSize: 6 }));
  const { log } = await runContainer(dir, ['gmsh','-nt','1','-nopopup','-v','4','-parse_and_exit','part.geo'], { image });
  const mesh = readMesh(await readFile(join(dir, 'part.msh'), 'utf8'));
  const cad = Number(log.match(/CAD volume ([\d.eE+-]+)/)[1]);
  t.diagnostic('corner volume ' + cornerVolume(mesh)/cad + ' curved volume ' + meshVolume(mesh)/cad + ' of CAD');
  assert.ok(Math.abs(cornerVolume(mesh)/cad - 1) > 0.01);
  assert.ok(Math.abs(meshVolume(mesh)/cad - 1) <= 0.01);
});

// RF at a fixed node includes the load applied there, so a load face that shares edge nodes with the support must still balance.
test('a loaded face that touches the support still balances', { skip }, async t => {
  const F = 1000;
  // The top face and the fixed end share an edge, a large share of a 10 mm cube's nodes.
  const result = await part(t, box(10,10,10), [0,0,0,0,10,10], [0,0,10,10,10,10], { size: 2, minSize: 2 },
    [{ type: 'force', vector: [0,0,-F] }]);
  const [{ imbalance, reactions, applied }] = result.cases;
  t.diagnostic('imbalance ' + imbalance + ' reactions ' + reactions);
  assert.ok(imbalance < 1e-4);
  assert.ok(Math.abs(reactions[2]/F - 1) < 1e-4 && Math.abs(applied[2]/F + 1) < 1e-6);
});

test('the iterative solver reports its iterations, and a short limit stops the job', { skip }, async t => {
  const lines = [];
  const result = await part(t, box(100,10,10), end(0,10,10), end(100,10,10), { size: 2, minSize: 2 },
    [{ type: 'force', vector: [1000,0,0] }], undefined,
    { request: { solver: 'iterative' }, options: { onProgress: line => lines.push(line) } });
  assert.equal(result.solver, 'iterative');
  assert.ok(lines.filter(l => /^iteration= \d+/.test(l)).length > 3, lines.slice(0, 5).join('|'));
  await assert.rejects(part(t, box(100,10,10), end(0,10,10), end(100,10,10), { size: 0.7, minSize: 0.7 },
    [{ type: 'force', vector: [1000,0,0] }], undefined, { request: { limitSeconds: 2 } }),
  /passed its time limit: use a coarser mesh/);
});

// Abort a running container the way a cancelled job does and check it is gone, not left running.
test('aborting a running solve removes its container', { skip }, async t => {
  const dir = await mkdtemp('fea-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Docker reports the mount source as a path of its own, so find the container by its unique command.
  const sleep = String(100000 + Math.floor(Math.random()*900000));
  const running = () => spawnSync('docker', ['ps', '--no-trunc', '--filter', 'ancestor=' + image, '--format', '{{.ID}} {{.Command}}'],
    { encoding: 'utf8' }).stdout.split('\n').filter(line => line.includes('sleep ' + sleep)).join('');
  const wait = async (until, ms) => {
    for (const end = Date.now() + ms; !until() && Date.now() < end;) await new Promise(r => setTimeout(r, 200));
  };
  const control = new AbortController();
  // The same wrapper the solver uses, so the signal has to get through /usr/bin/time too.
  const run = runContainer(dir, ['/usr/bin/time','-v','sleep',sleep], { image, signal: control.signal });
  const settled = assert.rejects(run, /cancelled/);
  try {
    await wait(running, 30000);
    assert.ok(running(), 'the container never started');
    const start = Date.now();
    control.abort();
    await settled;
    await wait(() => !running(), 30000);
    t.diagnostic('container gone ' + (Date.now() - start) + ' ms after the abort');
    assert.equal(running(), '', 'the container is still running after the abort');
  } finally {
    control.abort();
    await settled.catch(() => {});
  }
});
