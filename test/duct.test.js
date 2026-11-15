// The open-sink CFD case (server/cfd/duct.js), without running it: the mesh it asks blockMesh for has a cell face on
// every fin face, the base's edge, the fin tips and the sink's ends, so cutting the fins out leaves their walls exactly
// where the solver has them; and the fins it cuts out are the solver's, in either layout. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ductCase, finsAcross } from '../server/cfd/duct.js';
import { bypassDesign, DATA } from '../validation/bypass.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';
import { finPitch } from '../src/lib/thermal/design.js';

// the multi-graded block's section ends on each axis (mm), from blockMeshDict
function sectionEnds(text, start, length) {
  const g = text.slice(text.indexOf('simpleGrading (') + 'simpleGrading '.length);
  let depth = 0, cur = '', groups = [];
  for (const ch of g) {
    if (ch === '(') { depth++; if (depth === 2) cur = ''; else if (depth > 2) cur += ch; continue; }
    if (ch === ')') { depth--; if (depth === 1) groups.push(cur); else if (depth >= 2) cur += ch; if (depth === 0) break; continue; }
    if (depth >= 2) cur += ch;
  }
  return groups.map((grp, a) => {
    const fr = [...grp.matchAll(/\(([^()]+)\)/g)].map((m) => +m[1].trim().split(/\s+/)[0]);
    const ends = [start[a]]; for (const f of fr) ends.push(ends[ends.length - 1] + f * length[a]);
    return ends;
  });
}
const near = (list, v) => list.some((e) => Math.abs(e - v) < 1e-6);

for (const [name, d] of [
  ['Butterbaugh & Kang, side and tip clearance (odd fins: the centreline through a fin)', bypassDesign(DATA.find((r) => r[0] === 'Butterbaugh & Kang')[1], [97, 78], 2)],
  ['the default sink, open (even fins: the centreline in a gap)', applyChanges(completeDesign(), [{ path: 'coolant.duct', value: 'open' }, { path: 'coolant.tip', value: 15 }, { path: 'coolant.side', value: 10 }])],
  ['the default sink, open, fins flush with the edges', applyChanges(completeDesign(), [{ path: 'coolant.duct', value: 'open' }, { path: 'coolant.tip', value: 15 }, { path: 'coolant.side', value: 10 }, { path: 'fin.layout', value: 'edge' }])],
]) {
  test(`duct case: a cell face on every wall, ${name}`, () => {
    const { files, meta } = ductCase(d, 'base', { procs: 4 });
    const [xs, ys, zs] = sectionEnds(files['system/blockMeshDict'], meta.start, meta.end.map((e, a) => e - meta.start[a]));
    for (const v of [0, meta.L]) assert.ok(near(xs, v), `x ${v}`);
    for (const v of [meta.H]) assert.ok(near(zs, v), `z ${v}`);
    assert.ok(near(ys, meta.W / 2), 'the base edge');
    for (const [y0, y1] of meta.fins) { assert.ok(near(ys, y0), `fin face ${y0}`); assert.ok(near(ys, y1), `fin face ${y1}`); }
    // the solver's fins (finPitch: the design's layout), centred on the base; those on this side of the centreline
    const N = d.fin.N, { gap } = finPitch(d), expect = N % 2 ? Math.ceil(N / 2) : N / 2, edge = d.fin.layout === 'edge';
    assert.equal(finsAcross(d, d.fin.layout).length, expect);
    assert.ok(Math.abs(meta.fins[meta.fins.length - 1][1] - (d.base.W / 2 - (edge ? 0 : gap / 2))) < 1e-9, 'the outer fin\'s face');
    assert.ok(meta.cells > 50e3 && meta.cells < 600e3, `${meta.cells} cells`);
  });
}

// Offset strips: both rows' fin faces and every row's ends on cell faces, the strips cut out the solver's (each odd
// row half a pitch across, its last strip dropped where it would hang off), symmetric about the centreline.
test('duct case, offset strips: a cell face on every strip\'s faces and ends, the solver\'s strips', async () => {
  const { stripSegments } = await import('../src/lib/thermal/geometry.js');
  const { finOfType } = await import('../src/lib/thermal/design.js');
  const d = applyChanges(completeDesign(), [{ path: 'coolant.duct', value: 'open' }, { path: 'coolant.tip', value: 5 }, { path: 'coolant.side', value: 5 }]);
  d.fin = finOfType('strip', d.fin);
  const { files, meta } = ductCase(d, 'base', { procs: 2 });
  const [xs, ys] = sectionEnds(files['system/blockMeshDict'], meta.start, meta.end.map((e, a) => e - meta.start[a]));
  for (const [x0, x1, y0, y1] of meta.strips) for (const [v, list, ax] of [[x0, xs, 'x'], [x1, xs, 'x'], [y0, ys, 'y'], [y1, ys, 'y']]) assert.ok(near(list, v), `${ax} ${v}`);
  // the solver's strips in the half from the centreline, mirrored: each full strip's footprint once
  const W = d.base.W, solver = stripSegments(d).filter((s) => s.y + d.fin.t / 2 > W / 2 + 1e-9);
  const ours = meta.strips.map(([x0, , y0, y1]) => [x0, y0 < 1e-9 ? y1 - d.fin.t / 2 : (y0 + y1) / 2]);
  assert.equal(ours.length, solver.length);
  for (const s of solver) assert.ok(ours.some(([x, c]) => Math.abs(x - s.x0) < 1e-6 && Math.abs(c - (s.y - W / 2)) < 1e-6), `strip at x ${s.x0}, y ${s.y}`);
  assert.ok(meta.cells > 500e3 && meta.cells < 1.5e6, `${meta.cells} cells`);
});

// The strip channel cell (server/cfd/channel.js): a block per row, band and layer; the even rows' strip in the first
// band, the odd rows' in the last; the probes inside the strips.
test('channel case, offset strips: the rows alternate across the cell', async () => {
  const { channelCase, stripProbes } = await import('../server/cfd/channel.js');
  const { finOfType } = await import('../src/lib/thermal/design.js');
  const d = completeDesign(); d.fin = finOfType('strip', d.fin);
  const { files, meta } = channelCase(d, 'base');
  const blocks = files['system/blockMeshDict'].split('\n').filter((l) => l.trim().startsWith('hex'));
  assert.equal(blocks.length, meta.rows * 6);
  const zone = (r, b, c) => blocks[(c * 3 + b) * meta.rows + r].match(/\) (solid|fluid) \(/)[1];
  for (let r = 0; r < meta.rows; r++) {
    for (let b = 0; b < 3; b++) assert.equal(zone(r, b, 0), 'solid', 'the base');
    assert.deepEqual([zone(r, 0, 1), zone(r, 1, 1), zone(r, 2, 1)], r % 2 ? ['fluid', 'fluid', 'solid'] : ['solid', 'fluid', 'fluid'], `row ${r}`);
  }
  const p = finPitch(d).pitch;
  for (const [[x, y], r] of stripProbes(d).map((q, n) => [q, stripProbes(d).rows[n]])) {
    assert.ok(x > r * meta.len && x < (r + 1) * meta.len, `probe in row ${r}`);
    assert.ok(r % 2 ? y > p / 2 - d.fin.t / 2 : y < d.fin.t / 2, `probe in row ${r}'s strip`);
  }
});
