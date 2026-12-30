// Exercise face fitting, selection and revision matching with triangles made here.
import assert from 'node:assert/strict';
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
6
1 0 0 0
8 2 0 0
9 0 2 0
2 1 0 0
3 1 1 0
4 0 1 0
$EndNodes
$Elements
2
1 1 2 0 3 1 8
2 9 2 0 25 1 8 9 2 3 4
$EndElements`);
  const metrics = new Map([[25,{ area: 2.01, centre: [0.7,0.7,0] }],[30,{ area: 1, centre: [0,0,0] }]]);
  const part = describeMesh(data,{ solids: 0, metrics });
  assert.deepEqual(part.faces[0].tags,[25]);
  assert.equal(part.faces[0].area,2.01);
  assert.deepEqual(part.faces[0].centre,[0.7,0.7,0]);
  assert.deepEqual(Array.from(part.surface.faceIds),[1,1,1,1]);
  assert.ok(part.problems.some(p => p.includes('No solid')));
  assert.ok(part.problems.some(p => p.includes('Face 30')));
  assert.ok(describeMesh(mesh(),{ solids: 2 }).problems.some(p => p.includes('more than one solid')));
});

test('reject STL and a cancelled request before starting Docker', async () => {
  await assert.rejects(describePart('.', 'stl'),/STL.*STEP/);
  await assert.rejects(describePart('.', 'step', { signal: AbortSignal.abort() }),{ name: 'AbortError' });
});
