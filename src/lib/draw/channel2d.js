// The CFD check's section (server/cfd/channelFields.js): one channel across the flow, the solver's on the left and the
// CFD's on the right, on one temperature scale. The case is half a fin and half the gap; drawn mirrored about the
// gap's middle it reads as a channel between two fins: half a fin, the gap, half a fin, the base under them. A channel
// is far taller than it is wide, so the width is stretched (the factor is written under it).
//
// mode 'T' colors both by temperature; 'U' the coolant by its speed along the flow (the solid plain), the solver's at
// its one mean velocity.
//
//   drawChannelPair(cv, { v, section, scale, C, at, mode }) → picker (px, py) → { y, yy, z } (mm), or null: y in the unit
//     cell (from the fin's middle plane), yy across the drawn channel (both panels mark the point there)
//   channelAt(v, section, y, z, mode) → { part, solver, cfd } at a point of the unit cell (°C, or m/s in the coolant)
import { fitCanvas, font } from './canvas.js';
import { heatCss, speedCss } from '../heat.js';
import { cellOf } from '../thermal/mesh.js';

const partOf = (g, y, z) => (z < g.tb ? 'Base' : y < g.half ? 'Fin' : 'Coolant');

export function channelAt(v, s, y, z, mode = 'T') {
  const g = v.geo, part = partOf(g, y, z), ny = g.ye.length - 1;
  const j = Math.min(ny - 1, cellOf(g.ye, y)), k = Math.min(g.ze.length - 2, cellOf(g.ze, z));
  if (mode === 'U') return { part, solver: part === 'Coolant' ? v.flow.solver : NaN, cfd: part === 'Coolant' ? s.u[k * ny + j] : NaN };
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
  const m = { t: 22, b: 30, gap: Math.max(20, w * 0.07), side: 8 };
  const ph = h - m.t - m.b, sz = ph / Hmm;
  const pw = Math.min((w - 2 * m.side - m.gap) / 2, ph * 0.75), sy = pw / Wmm;
  const x0 = (w - 2 * pw - m.gap) / 2, panels = [x0, x0 + pw + m.gap];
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
  const sv = s.solver, pL = panels[0];
  box(pL, g.half, g.y2, g.tb, Hmm, sv.cool, v.flow?.solver);
  for (const [y0, y1, z0, z1, T] of sv.base) box(pL, y0, y1, z0, z1, T);
  for (const [z0, z1, T] of sv.fin) box(pL, 0, g.half, z0, z1, T);
  // the CFD: every cell
  const ny = g.ye.length - 1, nz = g.ze.length - 1, pR = panels[1];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
    const fluid = j >= g.jFin && k >= g.kBase;
    box(pR, g.ye[j], g.ye[j + 1], g.ze[k], g.ze[k + 1], s.cfd[k * ny + j], fluid ? s.u[k * ny + j] : undefined);
  }

  // the solid's outline: the base, and the fin either side
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1;
  for (const px of panels) {
    ctx.beginPath();
    ctx.moveTo(px, Y(Hmm)); ctx.lineTo(px + g.half * sy, Y(Hmm)); ctx.lineTo(px + g.half * sy, Y(g.tb));
    ctx.lineTo(px + (Wmm - g.half) * sy, Y(g.tb)); ctx.lineTo(px + (Wmm - g.half) * sy, Y(Hmm)); ctx.lineTo(px + Wmm * sy, Y(Hmm));
    ctx.lineTo(px + Wmm * sy, Y(0)); ctx.lineTo(px, Y(0)); ctx.closePath(); ctx.stroke();
    // the shroud over the tips
    ctx.beginPath(); ctx.moveTo(px, Y(Hmm) + 0.5); ctx.lineTo(px + Wmm * sy, Y(Hmm) + 0.5); ctx.stroke();
  }
  ctx.font = font(C, 'small', 500); ctx.fillStyle = C.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(speed ? 'Solver (mean only)' : 'Solver', pL + pw / 2, m.t - 8); ctx.fillText('CFD', pR + pw / 2, m.t - 8);
  ctx.font = font(C, 'caption'); ctx.fillStyle = C.muted;
  const stretch = sy / sz;
  ctx.fillText(`${(Wmm).toFixed(1)} mm across${stretch > 1.5 ? `, drawn ${stretch.toFixed(0)}× wider` : ''}`, w / 2, h - 10);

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
