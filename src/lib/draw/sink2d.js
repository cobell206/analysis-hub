// The heat sink's two flat views, colored on the same temperature scale as the 3D view and shaded smoothly between
// the solver's cells (draw/field.js):
//   drawSection: a cut across the flow at x, looking downstream (the flow goes into the page): the base through its
//     thickness, the fins (or the row of pins nearest the cut) up their height, and the coolant between them at its
//     bulk temperature there, muted so the solid reads first. Dimension lines give the base, the fins and the width;
//     the source under the base at this x is named with its power; the fin the charts follow is outlined and named.
//   drawUnderside: the base's underside seen from below, where the sources sit (each named with its power and its
//     peak), with isotherms, the fins' footprints faint over it and mm ticks on both sides; the flow left to right.
// align { l, r } (beside the 3D view, over a chart): those side margins, the drawing as tall as its width needs at true
// scale (so the underside's length lines up with the chart under it), else fitted into the canvas.
// Both return a picker: (px, py) → { part, T, cell, ... } for the hover readout and the probes, or null. marks: { ext
// (mark the hottest and coolest of what the view shows), probes: [{ cell, n, color }] (each drawn where the view shows
// its cell) }; their tags stay inside the drawing.
import { fitCanvas, font } from './canvas.js';
import { paintField } from './field.js';
import { drawMarks } from './marks.js';
import { heatRgb } from '../heat.js';
import { fmt, niceTicks, tickFmt } from '../format.js';
import { baseAt, cellOf, dims, finName, mid } from '../thermal/mesh.js';

// world (mm) to canvas: fit w × h (mm) into the canvas with margins; y down on screen
function frame(w, h, W, H, m) {
  const s = Math.min((W - m.l - m.r) / w, (H - m.t - m.b) / h);
  const ox = m.l + ((W - m.l - m.r) - w * s) / 2, oy = m.t + ((H - m.t - m.b) - h * s) / 2 + h * s;
  return { s, X: (x) => ox + x * s, Y: (y) => oy - y * s, ox, oy };
}
// The canvas and frame for a view w × h (mm) with margins m: fitted into the canvas, or (align) the width across
// between align's side margins and the canvas as tall as that scale needs
function canvasFor(cv, w, h, m, align) {
  if (!align) { const c = fitCanvas(cv, 0.62, 0.9); return { ...c, F: frame(w, h, c.w, c.h, m) }; }
  const cw = cv.clientWidth || cv.parentElement.clientWidth, s = (cw - align.l - align.r) / w;
  const c = fitCanvas(cv, 0, 0, m.t + h * s + m.b);
  return { ...c, F: { s, X: (x) => align.l + x * s, Y: (y) => m.t + (h - y) * s } };
}

// The marks over a view, from the cells it drew: [{ x, y (canvas, the cell's centre), cell, T }]. box: the drawing,
// which their tags stay inside; noSourceHi: leave out the hottest's tag when it is a source's (its label says it).
function overlay(ctx, C, w, h, cells, marks, box, noSourceHi) {
  if (!marks) return;
  const out = [];
  if (marks.ext && cells.length) {
    let lo = cells[0], hi = cells[0];
    for (const c of cells) { if (c.T < lo.T) lo = c; if (c.T > hi.T) hi = c; }
    if (!(noSourceHi && hi.cell.src === 'p')) out.push({ ...hi, kind: 'hi' });
    out.push({ ...lo, kind: 'lo' });
  }
  for (const pr of marks.probes || []) {
    const c = cells.find((q) => q.cell.src === pr.cell.src && q.cell.i === pr.cell.i);
    if (c) out.push({ x: c.x, y: c.y, kind: 'probe', n: pr.n, color: pr.color });
  }
  drawMarks(ctx, C, w, h, out, box);
}
const centres = (boxes) => boxes.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, cell: b.info.cell, T: b.info.T }));
const inBox = (b, px, py) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;

// A dimension line from a to b (canvas), ticks across its ends and its text beside it on the page's color.
function dimension(ctx, C, [ax, ay], [bx, by], text) {
  const vertical = Math.abs(bx - ax) < Math.abs(by - ay);
  ctx.save();
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  if (vertical) { ctx.moveTo(ax - 4, ay); ctx.lineTo(ax + 4, ay); ctx.moveTo(bx - 4, by); ctx.lineTo(bx + 4, by); }
  else { ctx.moveTo(ax, ay - 4); ctx.lineTo(ax, ay + 4); ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by + 4); }
  ctx.stroke();
  ctx.font = font(C, 'caption'); ctx.fillStyle = C['ink-2'];
  if (vertical) { ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(text, ax - 7, (ay + by) / 2); }
  else {
    const tw = ctx.measureText(text).width + 10, mx = (ax + bx) / 2;
    ctx.fillStyle = C.bg; ctx.fillRect(mx - tw / 2, ay - 7, tw, 14);
    ctx.fillStyle = C['ink-2']; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, mx, ay);
  }
  ctx.restore();
}

// The flow's direction, at x, y: into the page (a circle with a cross, as an arrow's tail) or along it (an arrow)
function flowGlyph(ctx, C, x, y, into) {
  ctx.save();
  ctx.strokeStyle = C['ink-2']; ctx.fillStyle = C['ink-2']; ctx.lineWidth = 1.25;
  ctx.font = font(C, 'caption'); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  if (into) {
    ctx.beginPath(); ctx.arc(x + 6, y, 6, 0, 7); ctx.moveTo(x + 2, y - 4); ctx.lineTo(x + 10, y + 4); ctx.moveTo(x + 10, y - 4); ctx.lineTo(x + 2, y + 4); ctx.stroke();
    ctx.fillText('Flow into the page', x + 17, y);
  } else {
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 26, y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 30, y); ctx.lineTo(x + 23, y - 4); ctx.lineTo(x + 23, y + 4); ctx.closePath(); ctx.fill();
    ctx.fillText('Flow', x + 36, y);
  }
  ctx.restore();
}

export function drawSection(cv, { mesh: m, field, scale, xmm, C, follow, marks, align }) {
  const { ctx, w, h, F } = canvasFor(cv, m.W, m.tb + m.H, { l: 64, r: 16, t: 34, b: 50 }, align && { l: 64, r: 16 });
  ctx.clearRect(0, 0, w, h);
  const [lo, hi] = scale, { nx, ny, nzb, nzf } = dims(m), ix = cellOf(m.xb, Math.min(m.L - 1e-6, Math.max(0, xmm)));
  const boxes = [], rgb = (T) => heatRgb(T, lo, hi);
  const box = (y0, z0, y1, z1, info) => boxes.push({ x: F.X(y0), y: F.Y(z1), w: (y1 - y0) * F.s, h: (z1 - z0) * F.s, info });
  const rect = (y0, z0, y1, z1) => ({ x: F.X(y0), y: F.Y(z1), w: (y1 - y0) * F.s, h: (z1 - z0) * F.s });

  // the coolant between the fins, muted under the solid
  m.lanes.forEach((ln, n) => {
    const T = field.fluid[ln.off + ix], r = rect(ln.y0, m.tb, ln.y1, m.tb + m.H);
    ctx.globalAlpha = 0.42; ctx.fillStyle = `rgb(${rgb(T).join(',')})`; ctx.fillRect(r.x, r.y, r.w + 0.5, r.h + 0.5); ctx.globalAlpha = 1;
    box(ln.y0, m.tb, ln.y1, m.tb + m.H, { part: 'Coolant', lane: n, T, cell: { src: 'u', i: ln.off + ix } });
  });
  // the base through its thickness
  paintField(ctx, rect(0, 0, m.W, m.tb), m.yb, m.zb, (j, k) => baseAt(m, field, ix, j, k), rgb);
  for (let j = 0; j < ny; j++) for (let k = 0; k < nzb; k++) box(m.yb[j], m.zb[k], m.yb[j + 1], m.zb[k + 1], { part: 'Base', y: mid(m.yb, j), z: mid(m.zb, k), T: baseAt(m, field, ix, j, k), cell: { src: 'b', i: (k * ny + j) * nx + ix } });
  // the fins (or the pins of the row the cut goes through) up their height
  const pins = m.type.startsWith('pin'), cut = [], zf = m.zf.map((z) => z + m.tb);
  m.fins.forEach((f, n) => {
    let y0, y1, off;
    if (pins) {
      if (Math.abs(f.x - mid(m.xb, ix)) > (m.xb[ix + 1] - m.xb[ix]) / 2 + f.D / 2) return;
      [y0, y1, off] = [f.y - f.D / 2, f.y + f.D / 2, f.off];
    } else {
      if (ix < f.ix0 || ix >= f.ix1) return;
      [y0, y1, off] = [f.y0, f.y1, f.off + (ix - f.ix0) * nzf];
    }
    paintField(ctx, rect(y0, m.tb, y1, m.tb + m.H), [y0, y1], zf, (_, k) => field.fin[off + k], rgb, { res: 1 });
    for (let k = 0; k < nzf; k++) box(y0, zf[k], y1, zf[k + 1], { part: finName(m, n), fin: n, z: mid(m.zf, k), T: field.fin[off + k], cell: { src: 'f', i: off + k } });
    cut.push([y0, y1, n]);
  });
  // outlines: the solid's edge, the fin the charts follow in the accent with its name over it
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1;
  ctx.strokeRect(F.X(0), F.Y(m.tb), m.W * F.s, m.tb * F.s);
  for (const [y0, y1, n] of cut) if (n !== follow) ctx.strokeRect(F.X(y0), F.Y(m.tb + m.H), (y1 - y0) * F.s, m.H * F.s);
  const fol = cut.find((c) => c[2] === follow);
  if (fol) {
    ctx.strokeStyle = C.accent; ctx.lineWidth = 2;
    ctx.strokeRect(F.X(fol[0]), F.Y(m.tb + m.H), (fol[1] - fol[0]) * F.s, m.H * F.s);
    ctx.font = font(C, 'caption', 600); ctx.fillStyle = C.accent; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(finName(m, follow), F.X((fol[0] + fol[1]) / 2), F.Y(m.tb + m.H) - 4);
  }
  // the sources under the base at this x, each named with its power
  ctx.font = font(C, 'caption', 500); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const s of m.sources) if (xmm >= s.x0 && xmm <= s.x1) {
    ctx.fillStyle = C.ink; ctx.fillRect(F.X(s.y0), F.Y(0) + 2, (s.y1 - s.y0) * F.s, 4);
    ctx.fillText(`${s.name} · ${fmt(s.P, 0)} W`, F.X((s.y0 + s.y1) / 2), F.Y(0) + 9);
  }
  // dimensions: the base and the fins up the left, the width under it all
  dimension(ctx, C, [F.X(0) - 14, F.Y(0)], [F.X(0) - 14, F.Y(m.tb)], `${fmt(m.tb, 1)}`);
  dimension(ctx, C, [F.X(0) - 14, F.Y(m.tb)], [F.X(0) - 14, F.Y(m.tb + m.H)], `${fmt(m.H, 1)} mm`);
  dimension(ctx, C, [F.X(0), F.Y(0) + 34], [F.X(m.W), F.Y(0) + 34], `${fmt(m.W, 0)} mm across the flow`);
  flowGlyph(ctx, C, F.X(0), 14, true);

  const plot = { x0: F.X(0), y0: F.Y(m.tb + m.H), x1: F.X(m.W), y1: F.Y(0) };
  overlay(ctx, C, w, h, centres(boxes), marks, plot);
  return (px, py) => {
    for (let q = boxes.length - 1; q >= 0; q--) if (inBox(boxes[q], px, py)) return boxes[q].info;
    return null;
  };
}

// Lines of equal value through a grid of values at points xs × ys (marching squares), at each level: [[ax, ay, bx,
// by], …] in the grid's units.
function isolines(xs, ys, value, levels) {
  const segs = [];
  for (const lv of levels) for (let j = 0; j + 1 < ys.length; j++) for (let i = 0; i + 1 < xs.length; i++) {
    const v = [value(i, j), value(i + 1, j), value(i + 1, j + 1), value(i, j + 1)];
    const p = [[xs[i], ys[j]], [xs[i + 1], ys[j]], [xs[i + 1], ys[j + 1]], [xs[i], ys[j + 1]]];
    const hits = [];
    for (let e = 0; e < 4; e++) {
      const a = v[e], b = v[(e + 1) % 4];
      if ((a < lv) !== (b < lv)) { const t = (lv - a) / (b - a), A = p[e], B = p[(e + 1) % 4]; hits.push([A[0] + t * (B[0] - A[0]), A[1] + t * (B[1] - A[1])]); }
    }
    if (hits.length === 2) segs.push([...hits[0], ...hits[1]]);
    else if (hits.length === 4) segs.push([...hits[0], ...hits[1]], [...hits[2], ...hits[3]]);
  }
  return segs;
}

export function drawUnderside(cv, { mesh: m, field, scale, C, marks, align }) {
  // the flow left to right, the width up the screen
  const { ctx, w, h, F } = canvasFor(cv, m.L, m.W, { l: 54, r: 16, t: 40, b: 46 }, align);
  ctx.clearRect(0, 0, w, h);
  const [lo, hi] = scale, { nx, ny } = dims(m), rgb = (T) => heatRgb(T, lo, hi), boxes = [];
  const T = (i, j) => baseAt(m, field, i, j, 0);
  paintField(ctx, { x: F.X(0), y: F.Y(m.W), w: m.L * F.s, h: m.W * F.s }, m.xb, m.yb, T, rgb);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    boxes.push({ x: F.X(m.xb[i]), y: F.Y(m.yb[j + 1]), w: (m.xb[i + 1] - m.xb[i]) * F.s, h: (m.yb[j + 1] - m.yb[j]) * F.s, info: { part: 'Base, underside', x: mid(m.xb, i), y: mid(m.yb, j), T: T(i, j), cell: { src: 'b', i: j * nx + i } } });
  }
  // isotherms at round temperatures, about six across what the underside spans
  let tlo = Infinity, thi = -Infinity;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) { tlo = Math.min(tlo, T(i, j)); thi = Math.max(thi, T(i, j)); }
  if (thi - tlo > 0.2) {
    const levels = niceTicks(tlo, thi, 6).ticks.filter((t) => t > tlo && t < thi);
    const cx = Array.from({ length: nx }, (_, i) => mid(m.xb, i)), cy = Array.from({ length: ny }, (_, j) => mid(m.yb, j));
    ctx.strokeStyle = 'rgba(10, 14, 28, 0.38)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [ax, ay, bx, by] of isolines(cx, cy, T, levels)) { ctx.moveTo(F.X(ax), F.Y(ay)); ctx.lineTo(F.X(bx), F.Y(by)); }
    ctx.stroke();
  }
  // the fins' footprints on the other side of the base, faint
  ctx.strokeStyle = C.ink; ctx.globalAlpha = 0.16; ctx.lineWidth = 1;
  for (const f of m.fins) {
    ctx.beginPath();
    if (m.type.startsWith('pin')) ctx.arc(F.X(f.x), F.Y(f.y), (f.D / 2) * F.s, 0, 7);
    else ctx.rect(F.X(f.x0), F.Y(f.y1), (f.x1 - f.x0) * F.s, Math.max(1, (f.y1 - f.y0) * F.s));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = C['ink-2']; ctx.lineWidth = 1; ctx.strokeRect(F.X(0), F.Y(m.W), m.L * F.s, m.W * F.s);
  // the sources: outlined, each named with its power and its peak over it
  ctx.setLineDash([5, 4]); ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
  ctx.font = font(C, 'small', 600); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  m.sources.forEach((s, n) => {
    ctx.strokeRect(F.X(s.x0), F.Y(s.y1), (s.x1 - s.x0) * F.s, (s.y1 - s.y0) * F.s);
    const Tp = field.peak[n], text = `${s.name} · ${fmt(s.P, 0)} W${Number.isFinite(Tp) ? ` · ${fmt(Tp, 1)} °C` : ''}`;
    const tw = ctx.measureText(text).width + 12, x = F.X((s.x0 + s.x1) / 2), y = F.Y(s.y1) - 6;
    ctx.setLineDash([]); ctx.fillStyle = C.surface; ctx.globalAlpha = 0.9; ctx.beginPath(); ctx.roundRect(x - tw / 2, y - 18, tw, 18, 9); ctx.fill(); ctx.globalAlpha = 1;
    ctx.fillStyle = C.ink; ctx.fillText(text, x, y - 3); ctx.setLineDash([5, 4]);
  });
  ctx.setLineDash([]);
  // mm along the flow under it, across up the left, and the flow's direction over the inlet edge
  ctx.font = font(C, 'caption'); ctx.fillStyle = C['ink-2']; ctx.strokeStyle = C.axis; ctx.lineWidth = 1;
  const xt = niceTicks(0, m.L, Math.max(3, Math.round((m.L * F.s) / 90))), yt = niceTicks(0, m.W, Math.max(3, Math.round((m.W * F.s) / 70)));
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const t of xt.ticks.filter((t) => t >= -1e-9 && t <= m.L + 1e-9)) { ctx.beginPath(); ctx.moveTo(F.X(t), F.Y(0)); ctx.lineTo(F.X(t), F.Y(0) + 5); ctx.stroke(); ctx.fillText(tickFmt(t, xt.step), F.X(t), F.Y(0) + 8); }
  ctx.fillText('mm along the flow', F.X(m.L / 2), F.Y(0) + 24);
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const t of yt.ticks.filter((t) => t >= -1e-9 && t <= m.W + 1e-9)) { ctx.beginPath(); ctx.moveTo(F.X(0) - 5, F.Y(t)); ctx.lineTo(F.X(0), F.Y(t)); ctx.stroke(); ctx.fillText(tickFmt(t, yt.step), F.X(0) - 8, F.Y(t)); }
  ctx.save(); ctx.translate(F.X(0) - 40, F.Y(m.W / 2)); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillText('mm across', 0, 0); ctx.restore();
  flowGlyph(ctx, C, F.X(0), F.Y(m.W) - 22, false);
  // the sources' surfaces, at their centres, then the underside's cells
  const srcCells = m.sources.map((s, n) => ({ x: F.X((s.x0 + s.x1) / 2), y: F.Y((s.y0 + s.y1) / 2), cell: { src: 'p', i: n }, T: field.peak[n] })).filter((c) => Number.isFinite(c.T));
  overlay(ctx, C, w, h, [...srcCells, ...centres(boxes)], marks, { x0: F.X(0), y0: F.Y(m.W), x1: F.X(m.L), y1: F.Y(0) }, true);
  return (px, py) => {
    for (const s of m.sources) if (px >= F.X(s.x0) && px <= F.X(s.x1) && py >= F.Y(s.y1) && py <= F.Y(s.y0)) {
      const n = m.sources.indexOf(s); return { part: `${s.name}, its surface`, T: field.peak[n], cell: { src: 'p', i: n } };
    }
    for (const b of boxes) if (inBox(b, px, py)) return b.info;
    return null;
  };
}
