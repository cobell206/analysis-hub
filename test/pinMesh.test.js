// The pin cells for blockMesh (server/cfd/pinMesh.js), without running it: a bank of half-pin cells, in line or
// staggered, is conformal (every inner edge two blocks', with the same cells along it), each block turns
// counter-clockwise (blockMesh needs right-handed blocks), only the bank's outline is left open, and the pins' area
// is what round pins have. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { halfPinCell, sheet } from '../server/cfd/pinMesh.js';

const N = { a: 5, r: 10, c: 3, rr: 6 };
function bank({ cols, bands, staggered }) {
  const sh = sheet(), SL = 10, b = 5, R = 2;
  for (let i = 0; i < cols; i++) for (let k = 0; k < bands; k++) {
    // the pin on the band's lower edge when that edge is on the row's pin lines (in line: every other band)
    const onLow = (k + (staggered && i % 2 ? 1 : 0)) % 2 === 0;
    halfPinCell(sh, { xc: (i + 0.5) * SL, y0: k * b, a: SL / 2, b, R, top: !onLow, n: N });
  }
  return { sh, W: cols * SL, H: bands * b, R };
}
const area = (sh, q) => { let s = 0; for (let i = 0; i < 4; i++) { const [x0, y0] = sh.points[q.v[i]], [x1, y1] = sh.points[q.v[(i + 1) % 4]]; s += x0 * y1 - x1 * y0; } return s / 2; };

for (const staggered of [false, true]) {
  test(`pin cells, ${staggered ? 'staggered' : 'in line'}: conformal, right-handed, closed but for the outline`, () => {
    const { sh, W, H, R } = bank({ cols: 4, bands: 4, staggered });
    const edges = new Map();
    for (const q of sh.quads) {
      assert.ok(area(sh, q) > 0, 'counter-clockwise');
      for (let s = 0; s < 4; s++) {
        const p = q.v[s], r = q.v[(s + 1) % 4], k = p < r ? `${p}-${r}` : `${r}-${p}`, cells = q.n[s % 2 === 0 ? 0 : 1];
        const e = edges.get(k) || { n: 0, cells: [] }; e.n++; e.cells.push(cells); edges.set(k, e);
      }
    }
    for (const [k, e] of edges) {
      assert.ok(e.n <= 2, `edge ${k} in ${e.n} blocks`);
      if (e.n === 2) assert.equal(e.cells[0], e.cells[1], `edge ${k}: ${e.cells}`);
      else {
        const [p, r] = k.split('-').map(Number), [x0, y0] = sh.points[p], [x1, y1] = sh.points[r];
        const onOutline = (Math.abs(x0 - x1) < 1e-9 && (Math.abs(x0) < 1e-9 || Math.abs(x0 - W) < 1e-9)) || (Math.abs(y0 - y1) < 1e-9 && (Math.abs(y0) < 1e-9 || Math.abs(y0 - H) < 1e-9));
        assert.ok(onOutline, `open edge ${k} at (${x0}, ${y0})–(${x1}, ${y1})`);
      }
    }
    // the pins' blocks: their straight-sided area a little under the circles' (arcs drawn as chords here)
    const pinArea = sh.quads.filter((q) => q.zone === 'pin').reduce((s, q) => s + area(sh, q), 0), half = (Math.PI * R * R) / 2;
    const halves = 4 * 4;
    assert.ok(pinArea < halves * half && pinArea > 0.9 * halves * half, `${pinArea} vs ${halves * half}`);
  });
}

// The pin channel case (server/cfd/channel.js): its patches, the pins solid up their height, the base solid under all.
test('channel case, pins: the column of half-pin cells, its patches and zones', async () => {
  const { channelCase } = await import('../server/cfd/channel.js');
  const { completeDesign } = await import('../src/lib/thermal/settings.js');
  const { finOfType } = await import('../src/lib/thermal/design.js');
  for (const type of ['pin-inline', 'pin-staggered']) {
    const d = completeDesign(); d.fin = finOfType(type, d.fin);
    const t = channelCase(d, 'base').files['system/blockMeshDict'];
    for (const p of ['inlet', 'outlet', 'solidEnds', 'top', 'bottom', 'symFin', 'symGap']) assert.match(t, new RegExp(`\\n    ${p}\\n`), `${type}: patch ${p}`);
    const hexes = t.split('\n').filter((l) => l.trim().startsWith('hex')), solid = hexes.filter((l) => / solid \(/.test(l)).length;
    // ten blocks a cell, a cell a pin; the base's all solid, the fin layer's six a pin
    assert.equal(hexes.length, 2 * 10 * d.fin.nx, type);
    assert.equal(solid, 10 * d.fin.nx + 6 * d.fin.nx, type);
  }
});
