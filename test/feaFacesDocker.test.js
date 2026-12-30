// Build a drilled STEP block with the installed Gmsh image and check its face table.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { describePart, filterFaces } from '../server/fea/faces.js';

const image = 'analysis/openfoam-gmsh';
const block = `SetFactory("OpenCASCADE");
Box(1) = {0,0,0,60,40,10};
Cylinder(2) = {10,10,-1,0,0,12,3.3};
Cylinder(3) = {10,30,-1,0,0,12,3.3};
Cylinder(4) = {30,10,-1,0,0,12,5};
Cylinder(5) = {30,30,4,0,0,7,5};
cut() = BooleanDifference{ Volume{1}; Delete; }{ Volume{2,3,4,5}; Delete; };
Cylinder(10) = {50,20,9,0,0,7,4};
part() = BooleanUnion{ Volume{cut()}; Delete; }{ Volume{10}; Delete; };
Save "source.step";
`;

test('STEP block with three through holes, a blind hole and a boss', async t => {
  const check = spawnSync('docker',['image','inspect',image],{ encoding: 'utf8', timeout: 5000 });
  if (check.status !== 0) {
    t.skip(/no such image|no such object/i.test(check.stderr) ? 'Gmsh image missing' : 'Docker unavailable');
    return;
  }
  const dir = await mkdtemp(path.join(tmpdir(),'fea-faces-'));
  t.after(() => rm(dir,{ recursive: true, force: true }));
  await writeFile(path.join(dir,'block.geo'),block);
  await promisify(execFile)('docker',['run','--rm','--pull=never','--network=none','--cpus=1','--memory=2g',
    '-v',dir+':/case','-w','/case',image,'timeout','30s','gmsh','-nt','1','-nopopup','-parse_and_exit','block.geo'],
  { timeout: 35000 });

  const part = await describePart(dir,'step');
  assert.deepEqual(part.problems,[]);
  assert.equal(part.solids,1);
  assert.deepEqual(part.size.map(x => +x.toFixed(5)),[60,40,16]);
  const volume = 60*40*10 + Math.PI*(4**2*6 - 2*3.3**2*10 - 5**2*16);
  assert.ok(Math.abs(part.volume-volume) < 0.01);
  const holes = filterFaces(part.faces,{ type: 'cylinder', axis: 'z', concave: true });
  assert.equal(holes.length,4);
  const small = filterFaces(holes,{ radius: 3.3 });
  assert.equal(small.length,2);
  assert.equal(small[0].group,'2 holes, Ø6.6, along z');
  const large = filterFaces(holes,{ radius: 5 });
  assert.equal(large.length,2);
  assert.deepEqual(large.map(f => Math.round(f.centre[2])).sort(),[5,7]);
  const bosses = filterFaces(part.faces,{ type: 'cylinder', concave: false });
  assert.equal(bosses.length,1);
  assert.ok(Math.abs(bosses[0].radius-4) < 0.001);
  const floor = filterFaces(part.faces,{ normal: [0,0,1], near: [30,30,4], within: 0.01 });
  assert.equal(floor.length,1);
  const ids = new Set(part.surface.faceIds);
  assert.deepEqual(ids,new Set(part.faces.map(f => f.id)));
  const again = await describePart(dir,'step');
  assert.deepEqual(again.faces,part.faces);
});
