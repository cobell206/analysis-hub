// The CFD check's section (server/cfd/channelFields.js): one channel across the flow, the solver's on the left and the
// CFD's on the right, on one temperature scale. The case is half a fin and half the gap; drawn mirrored about the
// gap's middle it reads as a channel between two fins: half a fin, the gap, half a fin, the base under them. The
// solver's as its nodes hold it (one bulk coolant value, the fin's nodes up its height); the CFD's shaded smoothly
// between its cells. A channel is far taller than it is wide, so the width is stretched: the height has its mm axis
// up the left, the width its dimension (and the stretch) under each panel.
//
// mode 'T' colors both by temperature; 'U' the coolant by its speed along the flow (the solid plain), the solver's at
// its one mean velocity.
//
//   drawChannelPair(cv, { v, section, scale, C, at, mode }) → picker (px, py) → { y, yy, z } (mm), or null: y in the unit
//     cell (from the fin's middle plane), yy across the drawn channel (both panels mark the point there)
//   channelAt(v, section, y, z, mode) → { part, solver, cfd } at a point of the unit cell (°C, or m/s in the coolant)
import { fitCanvas, font } from './canvas.js';
import { hexRgb, paintField } from './field.js';
import { heatCss, heatRgb, speedCss, speedRgb } from '../heat.js';
import { fmt, niceTicks, tickFmt } from '../format.js';
import { cellOf } from '../thermal/mesh.js';

// the fin's span across the cell at a section: offset strips have it where that row's strip is (server/cfd/channelFields)
const finSpan = (g, s) => s.solver.finY || [0, g.half];
const partOf = (g, s, y, z) => { const [a, b] = finSpan(g, s); return z < g.tb ? 'Base' : y >= a - 1e-9 && y <= b + 1e-9 ? 'Fin' : 'Coolant'; };

export function channelAt(v, s, y, z, mode = 'T') {
  const g = v.geo, part = partOf(g, s, y, z), ny = g.ye.length - 1;
  const j = Math.min(ny - 1, cellOf(g.ye, y)), k = Math.min(g.ze.length - 2, cellOf(g.ze, z));
  if (mode === 'U') return { part, solver: part === 'Coolant' ? v.flow.solver : NaN, cfd: part === 'Coolant' ? s.u[k * ny + j] ?? NaN : NaN };
  const cfd = s.cfd[k * ny + j];
  const solver = part === 'Base' ? s.solver.base.find((b) => y >= b[0] && y <= b[1] && z >= b[2] && z <= b[3])?.[4] ?? NaN
    : part === 'Fin' ? s.solver.fin.find((b) => z >= b[0] && z <= b[1])?.[2] ?? NaN
      : s.solver.cool;
  return { part, solver, cfd };
}

export function drawChannelPair(cv, { v, section: s, scale, C, at, mode = 'T' }) {
  const { ctx, w, h } = fitCanvas(cv, 0.72, 1);
  ctx.clearRect(0, 0, w, h);
  const g = v.geo, [lo, hi] = scale, Wmm = 2 * g.y2, Hmm = g.tb + g.H;
  const m = { t: 22, b: 34, gap: Math.max(20, w * 0.07), l: 34, r: 8 };
  const ph = h - m.t - m.b, sz = ph / Hmm;
  const pw = Math.min((w - m.l - m.r - m.gap) / 2, ph * 0.75), sy = pw / Wmm;
  const x0 = m.l + (w - m.l - m.r - 2 * pw - m.gap) / 2, panels = [x0, x0 + pw + m.gap];
  const Y = (z) => m.t + ph - z * sz;
  // a box of the unit cell, and its mirror across the gap's middle
  const speed = mode === 'U', uMax = v.flow?.max || 1;
  const box = (px, y0, y1, z0, z1, T, u) => {
    ctx.fillStyle = !speed ? heatCss(T, lo, hi) : u === undefined ? C.line : speedCss(u, 0, uMax);
    const top = Y(z1), ht = (z1 - z0) * sz + 0.5;
    ctx.fillRect(px + y0 * sy, top, (y1 - y0) * sy + 0.5, ht);
    ctx.fillRect(px + (Wmm - y1) * sy, top, (y1 - y0) * sy + 0.5, ht);
  };
  // the solver: its base cells, the fin's nodes up its height, the coolant stream as one temperature
  const sv = s.solver, pL = panels[0], [fa, fb] = finSpan(g, s);
  box(pL, 0, g.y2, g.tb, Hmm, sv.cool, v.flow?.solver);
  for (const [y0, y1, z0, z1, T] of sv.base) box(pL, y0, y1, z0, z1, T);
  for (const [z0, z1, T] of sv.fin) box(pL, fa, fb, z0, z1, T);
  // the CFD: its cells shaded smoothly, the half cell and its mirror (by speed: the solid plain)
  const ny = g.ye.length - 1, pR = panels[1];
  // (the solid: null in the section's velocities; results from before strips have 0 there and the fin's cells first)
  const val = speed ? (j, k) => (j >= g.jFin && k >= g.kBase ? s.u[k * ny + j] : null) : (j, k) => s.cfd[k * ny + j];
  const rgb = speed ? (u) => speedRgb(u, 0, uMax) : (T) => heatRgb(T, lo, hi), solid = hexRgb(C.line);
  paintField(ctx, { x: pR, y: Y(Hmm), w: g.y2 * sy, h: Hmm * sz }, g.ye, g.ze, val, rgb, { solid, res: 1 });
  paintField(ctx, { x: pR + g.y2 * sy - 0.5, y: Y(Hmm), w: g.y2 * sy + 0.5, h: Hmm * sz }, g.ye, g.ze, val, rgb, { solid, res: 1, mirror: true });

  // the solid's outline: the base, and the fin and its mirror (a plate's either side; an odd row's strip in the middle)
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1;
  for (const px of panels) {
    ctx.strokeRect(px, Y(g.tb), Wmm * sy, g.tb * sz);
    for (const [a, b] of [[fa, fb], [Wmm - fb, Wmm - fa]]) ctx.strokeRect(px + a * sy, Y(Hmm), (b - a) * sy, (Hmm - g.tb) * sz);
    // the shroud over the tips
    ctx.beginPath(); ctx.moveTo(px, Y(Hmm) + 0.5); ctx.lineTo(px + Wmm * sy, Y(Hmm) + 0.5); ctx.stroke();
  }
  ctx.font = font(C, 'small', 500); ctx.fillStyle = C.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(speed ? 'Solver (mean only)' : 'Solver', pL + pw / 2, m.t - 8); ctx.fillText('CFD', pR + pw / 2, m.t - 8);
  // the height up the left, in mm; the width under each panel, with the stretch
  ctx.font = font(C, 'caption'); ctx.fillStyle = C['ink-2']; ctx.strokeStyle = C.axis; ctx.lineWidth = 1;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const zt = niceTicks(0, Hmm, 4);
  for (const t of zt.ticks.filter((t) => t >= -1e-9 && t <= Hmm + 1e-9)) {
    ctx.beginPath(); ctx.moveTo(panels[0] - 5, Y(t)); ctx.lineTo(panels[0], Y(t)); ctx.stroke();
    ctx.fillText(tickFmt(t, zt.step), panels[0] - 8, Y(t));
  }
  ctx.save(); ctx.translate(7, m.t + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillText('mm', 0, 0); ctx.restore();
  const stretch = sy / sz, wide = `${fmt(Wmm, 1)} mm${stretch > 1.5 ? `, horizontal scale ×${stretch.toFixed(0)}` : ''}`;
  ctx.strokeStyle = C['ink-2']; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const px of panels) {
    const yy = Y(0) + 10;
    ctx.beginPath(); ctx.moveTo(px, yy); ctx.lineTo(px + pw, yy); ctx.moveTo(px, yy - 4); ctx.lineTo(px, yy + 4); ctx.moveTo(px + pw, yy - 4); ctx.lineTo(px + pw, yy + 4); ctx.stroke();
    ctx.fillText(wide, px + pw / 2, yy + 6);
  }

  // the point being read, on both
  if (at) {
    for (const px of panels) {
      const cx = px + at.yy * sy, cy = Y(at.z);
      ctx.beginPath(); ctx.arc(cx, cy, 5, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = C.surface; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 5, 0, 7); ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink; ctx.stroke();
    }
  }

  return (px, py) => {
    const z = (m.t + ph - py) / sz;
    if (z < 0 || z > Hmm) return null;
    for (const p of panels) {
      if (px < p || px > p + pw) continue;
      const yy = (px - p) / sy, y = yy > g.y2 ? Wmm - yy : yy;
      return { y: Math.max(0, Math.min(g.y2, y)), yy, z };
    }
    return null;
  };
}
