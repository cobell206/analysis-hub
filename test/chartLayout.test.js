// Empty charts reserve the frame so the plot has room when samples arrive.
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

test('an empty plot keeps its fixed x range and ticks as samples arrive', () => {
  const cfg = { height: 150, fixedX: [3, 19], yTitle: true };
  const layout = layoutChart({ ...cfg, plot: { series: [] } }, 480);
  const ready = layoutChart({ ...cfg, plot: { series: [{ pts: [[5, -1], [15, 2]] }] } }, 480);
  assert.equal(ready.empty, false);
  assert.deepEqual(frame(layout), frame(ready));
  assert.deepEqual([layout.x0, layout.x1, layout.y0, layout.y1], [3, 19, 0, 1]);
  assert.deepEqual(layout.xt, ready.xt);
  assert.ok(layout.xt.ticks.length > 0);
  assert.deepEqual(layout.yt.ticks, []);
});

test('empty plots reserve the second axis without ticks or result annotations', () => {
  const plot = {
    right: { yUnit: 'Pa' },
    series: [{ right: true, pts: [] }],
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

test('plots with points keep the layout from origin/main', () => {
  const cases = [
    ['plain', { plot: { series: [{ pts: [[2, -5], [5, 12], [9, 4]] }] } }, {
      W: 480, H: 206, L: 21, R: 468, T: 26, B: 166, x0: 2, x1: 9, y0: -6.7, y1: 13.7,
      xt: [2, 3, 4, 5, 6, 7, 8, 9], yt: [-5, 0, 5, 10], ytr: null, labels: [],
    }],
    ['right axis and marks', {
      fixedX: [3, 19], fillH: 260, xAxis: false, gutter: 58, yTitle: true, yTitleR: true,
      plot: {
        right: { zero: true },
        series: [{ pts: [[5, -1], [10, 6], [15, 2]] }, { right: true, pts: [[5, 20], [10, 95], [15, 70]] }],
        marks: [{ x: 10, y: 8, label: 'Peak', pill: true }],
      },
    }, {
      W: 480, H: 260, L: 58, R: 434, T: 26, B: 254, x0: 3, x1: 19, y0: -1.9, y1: 8.9,
      xt: [5, 10, 15], yt: [0, 2, 4, 6, 8], ytr: [0, 25, 50, 75, 100],
      labels: [{ x: 222.5, y: 35.00000000000001, anchor: 'middle', text: 'Peak', pill: true, w: 43 }],
    }],
    ['all-NaN with a reference line', {
      yTitleR: true,
      plot: {
        right: { yUnit: 'Pa' },
        series: [{ right: true, pts: [[10, NaN], [20, NaN]] }],
        marks: [{ x: 10, y: 80, label: 'Peak' }],
        refs: [{ y: 60 }],
      },
    }, {
      W: 480, H: 206, L: 21, R: 468, T: 26, B: 166, x0: 10, x1: 20, y0: 58, y1: 82,
      xt: [10, 12, 14, 16, 18, 20], yt: [60, 70, 80], ytr: null,
      labels: [{ x: 27, y: 55.66666666666667, anchor: 'start', text: 'Peak' }],
    }],
  ];
  for (const [name, cfg, expected] of cases) {
    const { empty, W, H, L, R, T, B, x0, x1, y0, y1, xt, yt, ytr, labels } = layoutChart(cfg, 480);
    assert.equal(empty, false, name);
    assert.deepEqual({ W, H, L, R, T, B, x0, x1, y0, y1, xt: xt.ticks, yt: yt.ticks, ytr: ytr?.ticks ?? null, labels }, expected, name);
  }
});
