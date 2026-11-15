// The open-sink CFD check's flow (server/cfd/ductFields.js ductVisual), in two flat views at true scale, the flow left
// to right:
//   side: a plane along the middle of the channel next to the centreline, the floor at the bottom; the sink's fins
//     stand either side of the plane, outlined
//   top: a plane at the fins' mid-height, mirrored about the centreline to the duct's full width; the fins cut through
// Each colored by the air's speed (the speed ramp), with streamlines traced through the CFD's 3D velocity field and
// drawn as they project on the view (a line from upstream that turns to pass beside the sink still shows, from the
// side, where it went). A dark halo under a pale line, so a streamline reads on slow and fast air alike.
//
//   drawDuctView(cv, { v, view, C, uMax, at }) → picker (px, py) → { x, h, speed } (mm, mm, m/s), or null
import { fitCanvas, font } from './canvas.js';
import { speedCss } from '../heat.js';
import { cellOf } from '../thermal/mesh.js';

export function drawDuctView(cv, { v, view, C, uMax, at }) {
  const g = v.geo, side = view === 'side', V = side ? v.side : v.top;
  const he = side ? V.ze : V.ye, hLo = side ? 0 : -g.Wd, hHi = side ? g.Hd : g.Wd, spanX = g.x1 - g.x0, spanH = hHi - hLo;
  const m = { l: 10, r: 10, t: 10, b: 26 };
  const cw = cv.clientWidth || cv.parentElement.clientWidth, inner = Math.max(1, cw - m.l - m.r);
  // true scale, unless that leaves the view too thin to read: then taller (the factor is written under it)
  const minH = side ? 170 : 200, stretch = Math.max(1, minH / ((spanH / spanX) * inner));
  const { ctx, w, h } = fitCanvas(cv, Math.min(0.9, (stretch * spanH / spanX) * (inner / cw)) + (m.t + m.b) / Math.max(cw, 1), 0.6);
  ctx.clearRect(0, 0, w, h);
  const s = Math.min((w - m.l - m.r) / spanX, (h - m.t - m.b) / (spanH * stretch)), sv = s * stretch;
  const ox = m.l + ((w - m.l - m.r) - spanX * s) / 2, oy = m.t + ((h - m.t - m.b) - spanH * sv) / 2;
  const X = (x) => ox + (x - g.x0) * s, Y = (y) => oy + (hHi - y) * sv;
  const nx = v.xe.length - 1, nh = he.length - 1;

  // the speed, cell by cell (top: both halves); a fin's cells solid
  for (let k = 0; k < nh; k++) for (let i = 0; i < nx; i++) {
    const u = V.speed[k * nx + i], x0 = X(v.xe[i]), ww = (v.xe[i + 1] - v.xe[i]) * s + 0.6, hh = (he[k + 1] - he[k]) * sv + 0.6;
    ctx.fillStyle = u === null ? C['ink-2'] : speedCss(u, 0, uMax);
    ctx.fillRect(x0, Y(he[k + 1]), ww, hh);
    if (!side) ctx.fillRect(x0, Y(-he[k]), ww, hh);
  }
  // the walls, and the sink's outline
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
  const hline = (y) => { ctx.beginPath(); ctx.moveTo(X(g.x0), Y(y)); ctx.lineTo(X(g.x1), Y(y)); ctx.stroke(); };
  if (side) { hline(0); hline(g.Hd); } else { hline(g.Wd); hline(-g.Wd); }
  // the sink: its fins either side of the side view's plane (a faint veil and a solid edge); from above, the base's
  // outline under the cut fins
  ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink;
  if (side) { ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fillRect(X(0), Y(g.H), g.L * s, g.H * sv); ctx.strokeRect(X(0), Y(g.H), g.L * s, g.H * sv); }
  else { ctx.setLineDash([5, 3]); ctx.strokeRect(X(0), Y(g.W / 2), g.L * s, g.W * sv); ctx.setLineDash([]); }

  // streamlines: halo, then the line, with a chevron every so often along it
  const lines = side ? V.lines : [...V.lines, ...V.lines.map((l) => l.map(([x, y, sp]) => [x, -y, sp]))];
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.35)'; ctx.lineWidth = pass ? 1.1 : 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const l of lines) {
      ctx.beginPath();
      l.forEach(([x, y], n) => (n ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
      ctx.stroke();
    }
  }
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  // a chevron every 160 px along each line, each line's first at its own offset so they don't line up in columns
  lines.forEach((l, li) => {
    let run = 160 - ((li * 53) % 160);
    for (let n = 1; n < l.length; n++) {
      const ax = X(l[n - 1][0]), ay = Y(l[n - 1][1]), bx = X(l[n][0]), by = Y(l[n][1]), d = Math.hypot(bx - ax, by - ay);
      run += d;
      if (run < 160 || d < 1e-6) continue;
      run = 0;
      const ux = (bx - ax) / d, uy = (by - ay) / d;
      ctx.beginPath(); ctx.moveTo(bx + ux * 4, by + uy * 4); ctx.lineTo(bx - ux * 3 - uy * 3, by - uy * 3 + ux * 3); ctx.lineTo(bx - ux * 3 + uy * 3, by - uy * 3 - ux * 3); ctx.closePath(); ctx.fill();
    }
  });
  if (at) {
    ctx.beginPath(); ctx.arc(X(at.x), Y(at.h), 5, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = C.surface; ctx.stroke();
    ctx.beginPath(); ctx.arc(X(at.x), Y(at.h), 5, 0, 7); ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink; ctx.stroke();
  }
  ctx.font = font(C, 'caption'); ctx.fillStyle = C.muted; ctx.textAlign = 'center';
  const tall = stretch > 1.05 ? ` · drawn ${stretch.toFixed(stretch < 3 ? 1 : 0)}× ${side ? 'taller' : 'wider'} than it is` : '';
  ctx.fillText(side
    ? `${Math.round(spanX)} mm along the duct · ${Math.round(g.Hd)} mm from the floor to the top${tall} · through the channel ${g.yPlane.toFixed(1)} mm from the centreline`
    : `${Math.round(spanX)} mm along the duct · ${Math.round(2 * g.Wd)} mm across${tall} · at ${g.zPlane.toFixed(0)} mm above the floor, the fins' mid-height`, w / 2, h - 8);

  return (px, py) => {
    const x = g.x0 + (px - ox) / s, y = hHi - (py - oy) / sv;
    if (x < g.x0 || x > g.x1 || y < hLo || y > hHi) return null;
    const i = Math.min(nx - 1, cellOf(v.xe, x)), k = Math.min(nh - 1, cellOf(he, side ? y : Math.abs(y)));
    return { x, h: y, speed: V.speed[k * nx + i] };
  };
}
