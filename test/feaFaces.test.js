// Exercise face fitting, selection and revision matching with triangles made here.
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeMesh, describePart, filterFaces, matchFaces, readSurface } from '../server/fea/faces.js';

const close = (a,b,tolerance = 1e-6) => assert.ok(Math.abs(a-b) <= tolerance, a+' differs from '+b);
const mesh = () => ({ positions: [], triangles: [], faceIds: [] });

function triangle(data, tag, a,b,c) {
  const i = data.positions.length/3;
  data.positions.push(...a,...b,...c);
  data.triangles.push(i,i+1,i+2);
  data.faceIds.push(tag);
}

function rings(data, tag, point, layers, { start = 0, end = 2*Math.PI, inward = false } = {}) {
  const steps = 24;
  for (let j = 0; j < layers; j++) {
    for (let i = 0; i < steps; i++) {
      const p = (k,l) => point(start+(end-start)*k/steps, l/layers);
      const a = p(i,j), b = p(i+1,j), c = p(i+1,j+1), d = p(i,j+1);
      triangle(data,tag,a,inward ? c : b,inward ? b : c);
      triangle(data,tag,a,inward ? d : c,inward ? c : d);
    }
  }
}

function cube(data, lo, hi, tag, reverse) {
  const p = (x,y,z) => [x,y,z].map(v => v ? hi : lo);
  for (const [i, corners] of [
    [p(0,0,0),p(0,1,0),p(1,1,0),p(1,0,0)],
    [p(0,0,1),p(1,0,1),p(1,1,1),p(0,1,1)],
    [p(0,0,0),p(1,0,0),p(1,0,1),p(0,0,1)],
    [p(0,1,0),p(0,1,1),p(1,1,1),p(1,1,0)],
    [p(0,0,0),p(0,0,1),p(0,1,1),p(0,1,0)],
    [p(1,0,0),p(1,1,0),p(1,1,1),p(1,0,1)]
  ].entries()) {
    const [a,b,c,d] = reverse ? corners.reverse() : corners;
    triangle(data,tag+i,a,b,c);
    triangle(data,tag+i,a,c,d);
  }
}

test('closed shells point out of the material, including a void', () => {
  const data = mesh();
  cube(data,0,10,10,true);
  cube(data,2,4,20,false);
  const part = describeMesh(data);
  assert.deepEqual(part.problems,[]);
  assert.deepEqual(part.size,[10,10,10]);
  assert.deepEqual(part.bounds,[[0,0,0],[10,10,10]]);
  close(part.volume,992);
  assert.equal(part.faces.length,12);
  assert.deepEqual(part.faces[0].normal,[0,0,-1]);
  assert.deepEqual(part.faces[6].normal,[0,0,1]);
  assert.equal(part.faces[0].area,100);
  assert.deepEqual(part.faces[0].centre,[5,5,0]);
  const { positions, triangles, faceIds, stress, displacement } = part.surface;
  assert.ok(positions instanceof Float32Array && triangles instanceof Uint32Array && faceIds instanceof Uint32Array);
  assert.equal(positions.length,48);
  assert.equal(triangles.length,72);
  assert.equal(faceIds.length,24);
  assert.deepEqual(stress,new Float32Array(16));
  assert.deepEqual(displacement,new Float32Array(48));
  assert.deepEqual(describeMesh(data).faces,part.faces);
});

test('two halves share one hole id, but a separate hole and a boss keep their own ids', () => {
  const data = mesh();
  const wall = (a,t) => [3.3*Math.cos(a),3.3*Math.sin(a),5*t];
  rings(data,70,wall,3,{ end: Math.PI, inward: true });
  rings(data,20,wall,3,{ start: Math.PI, inward: true });
  rings(data,90,(a,t) => [wall(a,t)[0],wall(a,t)[1],10+5*t],1,{ inward: true });
  rings(data,10,(a,t) => [10+wall(a,t)[0],wall(a,t)[1],5*t],1);
  const { faces, surface } = describeMesh(data);
  assert.equal(faces.length,3);
  const [boss,hole,other] = faces;
  assert.equal(boss.concave,false);
  assert.equal(hole.concave,true);
  assert.equal(hole.type,'cylinder');
  assert.deepEqual(hole.tags,[20,70]);
  assert.equal(hole.group,'2 holes, Ø6.6, along z');
  assert.equal(other.group,hole.group);
  close(hole.radius,3.3);
  close(hole.axis[2],1);
  assert.ok(surface.faceIds.slice(0,288).every(id => id === hole.id));
  assert.deepEqual(filterFaces(faces,{ type: 'cylinder', axis: 'z', radius: 3.305, concave: true }),[hole,other]);
  assert.deepEqual(filterFaces(faces,{ axis: 'x' }),[]);
  assert.deepEqual(filterFaces(faces,{ near: [0,0,2], within: 1, ids: [hole.id,other.id] }),[hole]);
  assert.deepEqual(filterFaces(faces,{ minArea: 200 }),[]);
});

test('a common rim does not join stacked cylinders', () => {
  const data = mesh();
  for (const tag of [1,2]) {
    rings(data, tag, (a,t) => [2*Math.cos(a),2*Math.sin(a),tag+t], 1);
  }
  const { faces } = describeMesh(data);
  assert.deepEqual(faces.map(f => f.tags),[[1],[2]]);
  assert.ok(faces.every(f => f.type === 'cylinder'));
});

test('an oblique rim keeps two pieces of a wall apart, a seam along the axis joins them', () => {
  // Both pieces of a straight wall meet on a plane tilted 45 degrees from the axis.
  const data = mesh();
  const tilt = a => 1 + Math.cos(a);
  rings(data,1,(a,t) => [2*Math.cos(a),2*Math.sin(a),t*tilt(a)],1);
  rings(data,2,(a,t) => [2*Math.cos(a),2*Math.sin(a),tilt(a)+t*(2-tilt(a))],1);
  const { faces } = describeMesh(data);
  assert.deepEqual(faces.map(f => f.tags),[[1],[2]]);
  const joined = mesh();
  const wall = (a,t) => [2*Math.cos(a),2*Math.sin(a),3*t];
  rings(joined,1,wall,3,{ end: Math.PI, inward: true });
  rings(joined,2,wall,3,{ start: Math.PI, inward: true });
  assert.deepEqual(describeMesh(joined).faces.map(f => f.tags),[[1,2]]);
});

test('seam nodes either side of a rounding boundary still join a split hole', () => {
  // 3e-7 sits on a cell edge of a 1e-8 grid and 3.05e-7 on the edge of a rounded one: a 1e-12 shift crosses either.
  for (const offset of [3e-7, 3.05e-7]) {
    const data = mesh();
    const wall = (shift,a,t) => [3.3*Math.cos(a),offset+shift+3.3*Math.sin(a),5*t];
    rings(data,70,(a,t) => wall(-1e-12,a,t),3,{ end: Math.PI, inward: true });
    rings(data,20,(a,t) => wall(1e-12,a,t),3,{ start: Math.PI, inward: true });
    const { faces } = describeMesh(data);
    assert.equal(faces.length,1);
    assert.deepEqual(faces[0].tags,[20,70]);
    assert.equal(faces[0].concave,true);
  }
});

test('a socket and a ball of one size are different spheres', () => {
  const data = mesh();
  const dome = (x,a,t) => [x+Math.cos(a)*Math.sin(t*Math.PI/2),Math.sin(a)*Math.sin(t*Math.PI/2),-Math.cos(t*Math.PI/2)];
  rings(data,1,(a,t) => dome(0,a,t),6);
  rings(data,2,(a,t) => dome(10,a,t),6,{ inward: true });
  const { faces } = describeMesh(data);
  assert.deepEqual(faces.map(f => [f.type,f.concave]),[['sphere',false],['sphere',true]]);
  assert.notEqual(faces[0].group,faces[1].group);
  assert.deepEqual(filterFaces(faces,{ type: 'sphere', concave: true }),[faces[1]]);
  assert.deepEqual(matchFaces([faces[0]],[faces[1]]),{ matched: [], missing: [faces[0]], ambiguous: [] });
});

test('a cone with its taper reversed is not the same face', () => {
  const taper = (from,to) => {
    const data = mesh();
    rings(data,1,(a,t) => [(from+(to-from)*t)*Math.cos(a),(from+(to-from)*t)*Math.sin(a),t],4);
    return describeMesh(data).faces[0];
  };
  const [wide,again,narrow] = [taper(4,5),taper(4,5),taper(5,4)];
  assert.equal(wide.type,'cone');
  assert.ok(wide.slope * narrow.slope < 0);
  assert.equal(matchFaces([wide],[again]).matched.length,1);
  const result = matchFaces([wide],[narrow]);
  assert.deepEqual(result,{ matched: [], missing: [wide], ambiguous: [] });
});

test('a part far from the origin is reported, one near it is not', () => {
  const far = at => {
    const data = mesh();
    cube(data,at,at+100,1,false);
    return describeMesh(data).problems;
  };
  assert.deepEqual(far(100_000),[]);
  assert.ok(far(1e7).some(p => p.includes('far from the origin')));
  const thin = mesh();
  cube(thin,1e8,1e8+1,1,false);
  assert.ok(describeMesh(thin).problems.some(p => p.includes('far from the origin')));
});

test('fit a tilted cylinder, a cone and a sphere, and reject an oval', () => {
  const data = mesh();
  const q = Math.SQRT1_2;
  rings(data,1,(a,t) => [500+q*(4*t+2*Math.cos(a)),2*Math.sin(a),q*(4*t-2*Math.cos(a))],4);
  rings(data,2,(a,t) => [(2+t)*Math.cos(a),(2+t)*Math.sin(a),4*t],4);
  rings(data,3,(a,t) => [Math.cos(a)*Math.sin(t*Math.PI),Math.sin(a)*Math.sin(t*Math.PI),-Math.cos(t*Math.PI)],8);
  rings(data,4,(a,t) => [4*Math.cos(a),2*Math.sin(a),t],3);
  const { faces } = describeMesh(data);
  assert.deepEqual(faces.map(f => f.type),['cylinder','cone','sphere','other']);
  close(faces[0].axis[0],q);
  close(faces[0].axis[2],q);
  close(faces[0].radius,2);
  close(faces[1].slope,0.25);
  close(faces[2].radius,1);
});

test('filter by signed normal and match by geometry across changed ids', () => {
  const data = mesh();
  cube(data,0,10,1,false);
  const { faces } = describeMesh(data);
  assert.deepEqual(filterFaces(faces,{ normal: [0,0,-3] }),[faces[0]]);
  const [a,b,c] = faces;
  const moved = { ...a, id: 99, centre: [5.01,5,0] };
  const copy = { ...b, id: 100 };
  const result = matchFaces([a,b,c],[moved,copy,b]);
  assert.deepEqual(result.matched,[{ saved: a, face: moved }]);
  assert.deepEqual(result.missing,[c]);
  assert.deepEqual(result.ambiguous,[{ saved: b, candidates: [copy,b] }]);
  const shared = matchFaces([a,moved],[a]);
  assert.equal(shared.ambiguous.length,2);
  assert.equal(shared.matched.length,0);
});

test('read tagged midpoints, keep CAD measurements and report missing faces', () => {
  const data = readSurface(`$Nodes
7
10 2 2 0
1 0 0 0
8 2 0 0
9 0 2 0
2 1 0 0
3 1 1 0
4 0 1 0
$EndNodes
$Elements
3
1 1 2 0 3 1 8
2 9 2 0 25 1 8 9 2 3 4
3 2 2 0 26 8 10 9
$EndElements`);
  const metrics = new Map([[25,{ area: 2.01, centre: [0.7,0.7,0] }],[30,{ area: 1, centre: [0,0,0] }]]);
  const part = describeMesh(data,{ solids: 0, metrics });
  assert.deepEqual(part.faces[0].tags,[25]);
  assert.equal(part.faces[0].area,2.01);
  assert.deepEqual(part.faces[0].centre,[0.7,0.7,0]);
  assert.deepEqual(Array.from(part.surface.faceIds),[1,1,1,1,2]);
  assert.deepEqual(part.faces.map(f => f.tags),[[25],[26]]);
  assert.ok(part.problems.some(p => p.includes('No solid')));
  assert.ok(part.problems.some(p => p.includes('Face 30')));
  assert.ok(describeMesh(mesh(),{ solids: 2 }).problems.some(p => p.includes('more than one solid')));
});

test('refuse a malformed mesh', () => {
  const ok = `$Nodes
3
1 0 0 0
2 1 0 0
3 0 1 0
$EndNodes
$Elements
1
1 2 2 0 7 1 2 3
$EndElements`;
  assert.deepEqual(readSurface(ok).faceIds,[7]);
  assert.throws(() => readSurface(ok.replace('$EndNodes\n','')),/STEP mesh/);
  assert.throws(() => readSurface(ok.replace('1 2 3\n','1 2 9\n')),/STEP triangles/);
  assert.throws(() => readSurface(ok.replace('0 7','0 0')),/STEP triangles/);
});

test('reject STL and a cancelled request before starting Docker', async () => {
  await assert.rejects(describePart('.', 'stl'),/STL.*STEP/);
  await assert.rejects(describePart('.', 'step', { signal: AbortSignal.abort() }),{ name: 'AbortError' });
});

// A stand-in docker that fills the output buffer or runs slowly, to reach the error paths.
async function withFakeDocker(mode, run) {
  const dir = await mkdtemp(path.join(tmpdir(),'fea-fake-'));
  const old = { PATH: process.env.PATH, mode: process.env.FAKE_DOCKER };
  try {
    await writeFile(path.join(dir,'docker'),`#!/bin/sh
[ "$1" = run ] || exit 0
case "$FAKE_DOCKER" in
  big) head -c 9000000 /dev/zero | tr '\\0' x ;;
  slow) sleep 2; exit 1 ;;
esac
`);
    await chmod(path.join(dir,'docker'),0o755);
    await writeFile(path.join(dir,'source.step'),'');
    process.env.PATH = dir+path.delimiter+old.PATH;
    process.env.FAKE_DOCKER = mode;
    await run(dir);
  } finally {
    process.env.PATH = old.PATH;
    if (old.mode === undefined) delete process.env.FAKE_DOCKER; else process.env.FAKE_DOCKER = old.mode;
    await rm(dir,{ recursive: true, force: true });
  }
}

test('say what is wrong when the part is missing or has too many faces', async () => {
  const empty = await mkdtemp(path.join(tmpdir(),'fea-empty-'));
  try {
    await assert.rejects(describePart(empty,'step'),/source\.step/);
  } finally {
    await rm(empty,{ recursive: true, force: true });
  }
  await withFakeDocker('big', dir => assert.rejects(describePart(dir,'STEP'),/too many faces/));
});

test('a request cancelled in the queue answers at once', async () => {
  await withFakeDocker('slow', async dir => {
    const first = describePart(dir,'step');
    const stop = new AbortController(), began = Date.now();
    const second = describePart(dir,'step',{ signal: stop.signal });
    setTimeout(() => stop.abort(),50);
    await assert.rejects(second,{ name: 'AbortError' });
    assert.ok(Date.now()-began < 1000);
    await assert.rejects(first,/Could not mesh/);
  });
});
