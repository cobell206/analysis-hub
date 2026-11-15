// The open-sink CFD check's flow (server/cfd/ductFields.js ductVisual), in two flat views on one x scale, the flow
// left to right, so the side view over the top view line up along the duct:
//   side: a plane along the middle of the channel next to the centreline, the floor at the bottom and the base under
//     it; the fins stand either side of the plane, outlined
//   top: a plane at the fins' mid-height, mirrored about the centreline to the duct's full width; the fins cut
//     through it, solid
// Each shows the air's speed smoothly (the speed ramp), with the streamlines that enter at the inlet traced through
// the CFD's 3D velocity field as they project on the view: thin and dark, a small chevron now and then. Heights at
// true scale, unless that leaves the side view too thin to read (then stretched, and it says so). y ticks on each; the
// x axis, mm from the sink's front, under the view given axis. Given share (the CFD's share of the air through the
// fins), the top view marks the split in the middle of the sink.
//
//   drawDuctView(cv, { v, view, C, uMax, at, axis, share }) → picker (px, py) → { x, h, speed } (mm, mm, m/s), or null
import { fitCanvas, font } from './canvas.js';
import { hexRgb, paintField } from './field.js';
import { speedRgb } from '../heat.js';
import { fmt, niceTicks, tickFmt } from '../format.js';
import { cellOf } from '../thermal/mesh.js';

const LINE = 'rgba(8, 14, 28, 0.55)';
// each view's painted speed field, by the view's data, for the size and colors it was painted at
const painted = new WeakMap();

export function drawDuctView(cv, { v, view, C, uMax, at, axis, share }) {
  const g = v.geo, side = view === 'side', V = side ? v.side : v.top;
  const he = side ? V.ze : V.ye, hLo = side ? 0 : -g.Wd, hHi = side ? g.Hd : g.Wd, spanX = g.x1 - g.x0, spanH = hHi - hLo;
  const m = { l: 34, r: 10, t: 6, b: axis ? 38 : side ? 12 : 6 };
  const cw = cv.clientWidth || cv.parentElement.clientWidth;
  // one x scale for both views (the same width and margins); heights true to it, or stretched to a readable height
  const s = Math.max(0.05, (cw - m.l - m.r) / spanX), stretch = Math.max(1, (side ? 120 : 160) / (spanH * s)), sv = s * stretch;
  const { ctx, w, h } = fitCanvas(cv, 0, 0, m.t + spanH * sv + m.b);
  ctx.clearRect(0, 0, w, h);
  const X = (x) => m.l + (x - g.x0) * s, Y = (y) => m.t + (hHi - y) * sv;
  const nx = v.xe.length - 1, nh = he.length - 1;

  // the speed (top: the half the CFD solved and its mirror); a fin's cells solid. Painted once for this size and
  // kept, so pointing at the view only redraws what goes over it.
  const key = `${w}x${h}|${uMax}|${C.frame}`;
  let layer = painted.get(V);
  if (layer?.key !== key) {
    const dpr = window.devicePixelRatio || 1, off = document.createElement('canvas');
    off.width = Math.round(w * dpr); off.height = Math.round(h * dpr);
    const oc = off.getContext('2d'); oc.setTransform(dpr, 0, 0, dpr, 0, 0);
    const val = (i, k) => V.speed[k * nx + i], rgb = (u) => speedRgb(u, 0, uMax), solid = hexRgb(C.frame);
    if (side) paintField(oc, { x: X(g.x0), y: Y(g.Hd), w: spanX * s, h: g.Hd * sv }, v.xe, he, val, rgb, { solid });
    else {
      paintField(oc, { x: X(g.x0), y: Y(g.Wd), w: spanX * s, h: g.Wd * sv }, v.xe, he, val, rgb, { solid });
      paintField(oc, { x: X(g.x0), y: Y(0), w: spanX * s, h: g.Wd * sv }, v.xe, he, val, rgb, { solid, down: true });
    }
    layer = { key, canvas: off };
    painted.set(V, layer);
  }
  ctx.drawImage(layer.canvas, 0, 0, w, h);
  // the walls; the sink: from the side its fins either side of the plane, outlined, and the base under the floor;
  // from above the base's outline under the cut fins
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
  const hline = (y) => { ctx.beginPath(); ctx.moveTo(X(g.x0), Y(y)); ctx.lineTo(X(g.x1), Y(y)); ctx.stroke(); };
  if (side) { hline(0); hline(g.Hd); } else { hline(g.Wd); hline(-g.Wd); }
  ctx.lineWidth = 1.25; ctx.strokeStyle = C.ink;
  if (side) {
    ctx.strokeRect(X(0), Y(g.H), g.L * s, g.H * sv);
    ctx.fillStyle = C.frame; ctx.fillRect(X(0), Y(0) + 1, g.L * s, 6);
  } else {
    ctx.globalAlpha = 0.7; ctx.strokeRect(X(0), Y(g.W / 2), g.L * s, g.W * sv); ctx.globalAlpha = 1;
  }

  // the streamlines that come in at the inlet (half of them, every other one), thin and dark
  const inlet = V.lines.filter((l) => l.length > 1 && l[0][0] < g.x0 + 0.05 * spanX).filter((_, n) => n % 2 === 0);
  const lines = side ? inlet : [...inlet, ...inlet.map((l) => l.map(([x, y, sp]) => [x, -y, sp]))];
  ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const l of lines) {
    ctx.beginPath();
    l.forEach(([x, y], n) => (n ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.stroke();
  }
  // a small chevron every 220 px along each line, each line's first at its own offset so they don't form columns
  ctx.fillStyle = LINE;
  lines.forEach((l, li) => {
    let run = 220 - ((li * 67) % 220);
    for (let n = 1; n < l.length; n++) {
      const ax = X(l[n - 1][0]), ay = Y(l[n - 1][1]), bx = X(l[n][0]), by = Y(l[n][1]), d = Math.hypot(bx - ax, by - ay);
      run += d;
      if (run < 220 || d < 1e-6) continue;
      run = 0;
      const ux = (bx - ax) / d, uy = (by - ay) / d;
      ctx.beginPath(); ctx.moveTo(bx + ux * 3, by + uy * 3); ctx.lineTo(bx - ux * 2.5 - uy * 2.5, by - uy * 2.5 + ux * 2.5); ctx.lineTo(bx - ux * 2.5 + uy * 2.5, by - uy * 2.5 - ux * 2.5); ctx.closePath(); ctx.fill();
    }
  });
  if (!side && Number.isFinite(share)) {
    const pct = Math.round(share * 100);
    pill(ctx, C, `${pct}% of the air through the fins, ${100 - pct}% around them`, X(g.L / 2), Y(0));
  }
  if (at) {
    ctx.beginPath(); ctx.arc(X(at.x), Y(at.h), 5, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = C.surface; ctx.stroke();
    ctx.beginPath(); ctx.arc(X(at.x), Y(at.h), 5, 0, 7); ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink; ctx.stroke();
  }

  // the axes: the height (mm) up the left; the stretch, when there is one; mm from the sink's front under the last
  ctx.font = font(C, 'caption'); ctx.fillStyle = C['ink-2']; ctx.strokeStyle = C.axis; ctx.lineWidth = 1;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const yt = niceTicks(hLo, hHi, side ? 3 : 4);
  for (const t of yt.ticks.filter((t) => t >= hLo - 1e-9 && t <= hHi + 1e-9)) {
    ctx.fillText(tickFmt(t, yt.step), m.l - 8, Y(t));
    ctx.beginPath(); ctx.moveTo(m.l - 5, Y(t)); ctx.lineTo(m.l, Y(t)); ctx.stroke();
  }
  if (stretch > 1.05) { ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.fillText(`vertical scale ×${fmt(stretch, stretch < 3 ? 1 : 0)}`, w - m.r - 4, m.t + 4); }
  if (axis) {
    const xt = niceTicks(g.x0, g.x1, Math.max(4, Math.round((w - m.l - m.r) / 120)));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const t of xt.ticks.filter((t) => t >= g.x0 - 1e-9 && t <= g.x1 + 1e-9)) {
      ctx.beginPath(); ctx.moveTo(X(t), Y(hLo)); ctx.lineTo(X(t), Y(hLo) + 5); ctx.stroke();
      ctx.fillText(tickFmt(t, xt.step), X(t), Y(hLo) + 8);
    }
    ctx.fillText('x from sink leading edge, mm', m.l + (w - m.l - m.r) / 2, Y(hLo) + 23);
  }
  ctx.textBaseline = 'alphabetic';

  return (px, py) => {
    const x = g.x0 + (px - m.l) / s, y = hHi - (py - m.t) / sv;
    if (x < g.x0 || x > g.x1 || y < hLo || y > hHi) return null;
    const i = Math.min(nx - 1, cellOf(v.xe, x)), k = Math.min(nh - 1, cellOf(he, side ? y : Math.abs(y)));
    return { x, h: y, speed: V.speed[k * nx + i] };
  };
}

// a label on a frosted pill, centred on (x, y)
function pill(ctx, C, text, x, y) {
  ctx.font = font(C, 'small', 600);
  const w = ctx.measureText(text).width + 16, h = 22;
  ctx.globalAlpha = 0.88; ctx.fillStyle = C.surface;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = C.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
}
