// The heat sink's two flat views, colored on the same temperature scale as the 3D view:
//   drawSection: a cut across the flow at x, looking downstream: the base through its thickness, the fins (or the row
//     of pins nearest the cut) up their height, and the coolant between them at its bulk temperature there.
//   drawUnderside: the base's underside seen from below, where the sources sit, with their outlines.
// Both return a picker: (px, py) → { part, T, cell, ... } for the hover readout and the probes, or null. marks: { ext
// (mark the hottest and coolest of what the view shows), probes: [{ cell, n, color }] (each drawn where the view shows
// its cell) }.
import { fitCanvas, font } from './canvas.js';
import { drawMarks } from './marks.js';
import { heatCss } from '../heat.js';
import { baseAt, cellOf, dims, finName, mid } from '../thermal/mesh.js';

// world (mm) to canvas: fit w × h (mm) into the canvas with margins; y down on screen
function frame(w, h, W, H, m = { l: 44, r: 16, t: 16, b: 34 }) {
  const s = Math.min((W - m.l - m.r) / w, (H - m.t - m.b) / h);
  const ox = m.l + ((W - m.l - m.r) - w * s) / 2, oy = m.t + ((H - m.t - m.b) - h * s) / 2 + h * s;
  return { s, X: (x) => ox + x * s, Y: (y) => oy - y * s, ox, oy };
}

// The marks over a view, from the cells it drew: [{ x, y (canvas, the cell's centre), cell, T }]
function overlay(ctx, C, w, h, cells, marks) {
  if (!marks) return;
  const out = [];
  if (marks.ext && cells.length) {
    let lo = cells[0], hi = cells[0];
    for (const c of cells) { if (c.T < lo.T) lo = c; if (c.T > hi.T) hi = c; }
    out.push({ ...hi, kind: 'hi' }, { ...lo, kind: 'lo' });
  }
  for (const pr of marks.probes || []) {
    const c = cells.find((q) => q.cell.src === pr.cell.src && q.cell.i === pr.cell.i);
    if (c) out.push({ x: c.x, y: c.y, kind: 'probe', n: pr.n, color: pr.color });
  }
  drawMarks(ctx, C, w, h, out);
}
const centres = (boxes) => boxes.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, cell: b.info.cell, T: b.info.T }));

function axisNote(ctx, C, text, x, y, align = 'center') {
  ctx.font = font(C, 'caption'); ctx.fillStyle = C.muted; ctx.textAlign = align; ctx.fillText(text, x, y);
}

export function drawSection(cv, { mesh: m, field, scale, xmm, C, pick, marks }) {
  const { ctx, w, h } = fitCanvas(cv, 0.62, 0.9);
  ctx.clearRect(0, 0, w, h);
  const [lo, hi] = scale, { nx, ny, nzb, nzf } = dims(m), ix = cellOf(m.xb, Math.min(m.L - 1e-6, Math.max(0, xmm)));
  const F = frame(m.W, m.tb + m.H, w, h), boxes = [];
  const rect = (y0, z0, y1, z1, T, info) => {
    const x = F.X(y0), y = F.Y(z1), ww = (y1 - y0) * F.s, hh = (z1 - z0) * F.s;
    ctx.fillStyle = heatCss(T, lo, hi); ctx.fillRect(x, y, ww + 0.5, hh + 0.5);
    boxes.push({ x, y, w: ww, h: hh, info: { ...info, T } });
  };
  // coolant first, then the solid over it
  m.lanes.forEach((ln, n) => rect(ln.y0, m.tb, ln.y1, m.tb + m.H, field.fluid[ln.off + ix], { part: 'Coolant', lane: n, cell: { src: 'u', i: ln.off + ix } }));
  for (let j = 0; j < ny; j++) for (let k = 0; k < nzb; k++) rect(m.yb[j], m.zb[k], m.yb[j + 1], m.zb[k + 1], baseAt(m, field, ix, j, k), { part: 'Base', y: mid(m.yb, j), z: mid(m.zb, k), cell: { src: 'b', i: (k * ny + j) * nx + ix } });
  const pins = m.type.startsWith('pin');
  const cut = [];
  m.fins.forEach((f, n) => {
    if (pins) {
      // the pins of the row the cut goes through
      if (Math.abs(f.x - mid(m.xb, ix)) > (m.xb[ix + 1] - m.xb[ix]) / 2 + f.D / 2) return;
      for (let k = 0; k < nzf; k++) rect(f.y - f.D / 2, m.tb + m.zf[k], f.y + f.D / 2, m.tb + m.zf[k + 1], field.fin[f.off + k], { part: finName(m, n), fin: n, z: mid(m.zf, k), cell: { src: 'f', i: f.off + k } });
      cut.push([f.y - f.D / 2, f.y + f.D / 2, n]);
      return;
    }
    if (ix < f.ix0 || ix >= f.ix1) return;
    for (let k = 0; k < nzf; k++) rect(f.y0, m.tb + m.zf[k], f.y1, m.tb + m.zf[k + 1], field.fin[f.off + (ix - f.ix0) * nzf + k], { part: finName(m, n), fin: n, z: mid(m.zf, k), cell: { src: 'f', i: f.off + (ix - f.ix0) * nzf + k } });
    cut.push([f.y0, f.y1, n]);
  });
  // outlines: the solid's edge in ink, the picked fin in the accent
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1;
  ctx.strokeRect(F.X(0), F.Y(m.tb), m.W * F.s, m.tb * F.s);
  for (const [y0, y1, n] of cut) {
    ctx.strokeStyle = n === pick ? C.accent : C['ink-2']; ctx.lineWidth = n === pick ? 2 : 1;
    ctx.strokeRect(F.X(y0), F.Y(m.tb + m.H), (y1 - y0) * F.s, m.H * F.s);
  }
  // the sources under the base at this x
  ctx.fillStyle = C.ink;
  for (const s of m.sources) if (xmm >= s.x0 && xmm <= s.x1) ctx.fillRect(F.X(s.y0), F.Y(0) + 2, (s.y1 - s.y0) * F.s, 4);
  axisNote(ctx, C, `Across the flow, ${m.W} mm`, F.X(m.W / 2), F.Y(0) + 22);
  ctx.save(); ctx.translate(F.X(0) - 12, F.Y((m.tb + m.H) / 2)); ctx.rotate(-Math.PI / 2); axisNote(ctx, C, `${m.tb + m.H} mm tall`, 0, 0); ctx.restore();
  overlay(ctx, C, w, h, centres(boxes), marks);
  return (px, py) => {
    for (let q = boxes.length - 1; q >= 0; q--) { const b = boxes[q]; if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.info; }
    return null;
  };
}

export function drawUnderside(cv, { mesh: m, field, scale, C, marks }) {
  const { ctx, w, h } = fitCanvas(cv, 0.62, 0.9);
  ctx.clearRect(0, 0, w, h);
  const [lo, hi] = scale, { nx, ny } = dims(m);
  // the flow left to right, the width up the screen
  const F = frame(m.L, m.W, w, h), boxes = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const T = baseAt(m, field, i, j, 0), x = F.X(m.xb[i]), y = F.Y(m.yb[j + 1]), ww = (m.xb[i + 1] - m.xb[i]) * F.s, hh = (m.yb[j + 1] - m.yb[j]) * F.s;
    ctx.fillStyle = heatCss(T, lo, hi); ctx.fillRect(x, y, ww + 0.5, hh + 0.5);
    boxes.push({ x, y, w: ww, h: hh, info: { part: 'Base, underside', x: mid(m.xb, i), y: mid(m.yb, j), T, cell: { src: 'b', i: j * nx + i } } });
  }
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1; ctx.strokeRect(F.X(0), F.Y(m.W), m.L * F.s, m.W * F.s);
  ctx.setLineDash([5, 4]); ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
  ctx.font = font(C, 'small', 500); ctx.textAlign = 'center'; ctx.fillStyle = C.ink;
  m.sources.forEach((s, n) => {
    ctx.strokeRect(F.X(s.x0), F.Y(s.y1), (s.x1 - s.x0) * F.s, (s.y1 - s.y0) * F.s);
    const T = field.peak[n];
    if (Number.isFinite(T)) ctx.fillText(s.name, F.X((s.x0 + s.x1) / 2), F.Y(s.y1) - 6);
  });
  ctx.setLineDash([]);
  axisNote(ctx, C, `Along the flow, ${m.L} mm  →`, F.X(m.L / 2), F.Y(0) + 22);
  // the sources' surfaces, at their centres, then the underside's cells
  const srcCells = m.sources.map((s, n) => ({ x: F.X((s.x0 + s.x1) / 2), y: F.Y((s.y0 + s.y1) / 2), cell: { src: 'p', i: n }, T: field.peak[n] })).filter((c) => Number.isFinite(c.T));
  overlay(ctx, C, w, h, [...srcCells, ...centres(boxes)], marks);
  return (px, py) => {
    for (const s of m.sources) if (px >= F.X(s.x0) && px <= F.X(s.x1) && py >= F.Y(s.y1) && py <= F.Y(s.y0)) {
      const n = m.sources.indexOf(s); return { part: `${s.name}, its surface`, T: field.peak[n], cell: { src: 'p', i: n } };
    }
    for (const b of boxes) if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.info;
    return null;
  };
}
