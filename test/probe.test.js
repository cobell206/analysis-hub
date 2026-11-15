// The probes and the hottest / coolest marks (lib/thermal/probe): every cell of every part found again from its own
// centre, on every fin type, and the marks' values the field's range. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveHeatSink } from '../src/engine/thermal/index.js';
import { DEFAULT_DESIGN, FIN_DEFAULTS } from '../src/lib/thermal/design.js';
import { dims, fieldRange } from '../src/lib/thermal/mesh.js';
import { cellNear, cellWhere, extremes, valueOf } from '../src/lib/thermal/probe.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const solve = (type) => {
  const d = clone(DEFAULT_DESIGN);
  Object.assign(d, { fin: { type, ...FIN_DEFAULTS[type] }, solver: { ...d.solver, res: 'coarse' } });
  d.load.kind = 'steady';
  return solveHeatSink(d);
};

for (const type of Object.keys(FIN_DEFAULTS)) {
  test(`${type}: each cell is the one nearest its own centre, and the marks are the field's range`, () => {
    const { mesh: m, steady: f } = solve(type);
    for (const src of ['b', 'f', 'u', 'p']) {
      const n = { b: f.base, f: f.fin, u: f.fluid, p: f.peak }[src].length;
      assert.ok(n > 0, `${src} has cells`);
      for (let i = 0; i < n; i++) {
        const w = cellWhere(m, { src, i });
        assert.ok(w.p.every(Number.isFinite) && w.part, `${src} ${i} has a place`);
        assert.deepEqual(cellNear(m, src, w.p), { src, i }, `${src} ${i} at ${w.p}`);
      }
    }
    // a point off the part goes to the nearest of it: past the outlet, above the tips
    const far = cellNear(m, 'f', [m.L + 50, m.W / 2, m.tb + m.H + 50]);
    assert.ok(far && cellWhere(m, far).p[2] > m.tb + m.H / 2, 'above the tips reads a fin\'s top');
    const all = extremes(f, ['b', 'f', 'u']), [lo, hi] = fieldRange(f, 'all');
    assert.equal(all.lo.T, lo); assert.equal(all.hi.T, hi);
    const { nx, ny } = dims(m), under = extremes(f, ['b', 'p'], nx * ny), [ulo, uhi] = fieldRange(f, 'under', nx * ny);
    assert.equal(under.lo.T, ulo); assert.equal(under.hi.T, uhi);
    assert.equal(valueOf(f, all.hi), hi);
  });
}
