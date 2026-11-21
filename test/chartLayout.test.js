// Empty charts keep the outer frame and label only the ranges supplied by the caller.
import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutChart } from '../src/lib/chartLayout.js';

const frame = ({ W, H, minH, T, B }) => [W, H, minH, T, B];

test('empty plots keep the populated chart frame at natural and stretched heights', () => {
  const plot = { yUnit: 'K', zero: true, minSpan: 10 };
  const populated = { ...plot, series: [{ pts: [[2, 30], [5, 45]] }] };
  for (const sizing of [{}, { fillH: 260 }, { fillH: 260, xAxis: false, gutter: 58 }]) {
    const cfg = { ...sizing, height: 120, yTitle: true };
    const ready = layoutChart({ ...cfg, plot: populated }, 480);
    for (const empty of [undefined, plot, { ...plot, series: [] }, { ...plot, series: [{}, { pts: [] }] }]) {
      const layout = layoutChart({ ...cfg, plot: empty }, 480);
      assert.equal(layout.empty, true);
      assert.deepEqual(frame(layout), frame(ready));
      assert.equal(layout.B - layout.T, cfg.height + layout.H - layout.minH);
      assert.deepEqual([layout.x0, layout.x1, layout.y0, layout.y1], [0, 1, 0, 1]);
      assert.deepEqual(layout.xt.ticks, []);
      assert.deepEqual(layout.yt.ticks, []);
      assert.ok(Object.values(layout).filter((v) => typeof v === 'number').every(Number.isFinite));
      assert.deepEqual([layout.X(0), layout.X(1), layout.Y(0), layout.Y(1)], [layout.L, layout.R, layout.B, layout.T]);
    }
  }
});

test('an empty plot keeps fixed domains and their ticks as samples arrive', () => {
  const cfg = { height: 150, fixedX: [3, 19], fixedY: [-6, 6], yTitle: true };
  const layout = layoutChart({ ...cfg, plot: { series: [] } }, 480);
  const ready = layoutChart({ ...cfg, plot: { series: [{ pts: [[5, -1], [15, 2]] }] } }, 480);
  assert.equal(ready.empty, false);
  assert.deepEqual(frame(layout), frame(ready));
  assert.deepEqual([layout.L, layout.R], [ready.L, ready.R]);
  assert.deepEqual([layout.x0, layout.x1, layout.y0, layout.y1], [3, 19, -6, 6]);
  assert.deepEqual(layout.xt, ready.xt);
  assert.deepEqual(layout.yt, ready.yt);
  assert.ok(layout.xt.ticks.length > 0 && layout.yt.ticks.length > 0);
  assert.deepEqual(layoutChart({ fixedX: cfg.fixedX }, 480).yt.ticks, []);
  assert.deepEqual(layoutChart({ fixedY: cfg.fixedY }, 480).xt.ticks, []);
});

test('gap-only plots reserve the second axis without ticks or result annotations', () => {
  const plot = {
    right: { yUnit: 'Pa' },
    series: [{ right: true, pts: [[10, NaN], [20, NaN]] }],
    marks: [{ x: 10, y: 80, label: 'Peak' }],
    refs: [{ y: 60 }],
  };
  const layout = layoutChart({ plot, yTitleR: true }, 480);
  assert.equal(layout.empty, true);
  assert.deepEqual([layout.x0, layout.x1, layout.y0, layout.y1], [0, 1, 0, 1]);
  assert.deepEqual(layout.labels, []);
  assert.deepEqual(layout.ytr.ticks, []);
  assert.deepEqual([layout.ytr.Y(0), layout.ytr.Y(1)], [layout.B, layout.T]);
  assert.ok(layout.R < layout.yTitleXR && layout.yTitleXR < layout.W);
});
