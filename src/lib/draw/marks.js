// Marks over a temperature drawing, at canvas points: the hottest and coolest points (a dot and a tag with the value,
// the hottest's tag up and right, the coolest's down and left, turned back in where the canvas ends) and the probes
// (a pin with a numbered head in the probe's color). marks: [{ x, y, kind: 'hi' | 'lo' | 'probe', T, n, color }].
// Probes go over the tags, so a probe at the hottest point still shows. box { x0, y0, x1, y1 }: where the tags stay
// (a drawing's own area, so a tag doesn't cover its labels), else the canvas.
import { font } from './canvas.js';
import { fmt } from '../format.js';

const LEAD = 14, TAG_H = 20, PAD = 7, HEAD = 9, STEM = 15;

export function drawMarks(ctx, C, w, h, marks, box = { x0: 4, y0: 4, x1: w - 4, y1: h - 4 }) {
  ctx.save();
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineCap = 'round'; ctx.setLineDash([]); ctx.globalAlpha = 1;
  for (const mk of marks) if (mk.kind !== 'probe') extreme(ctx, C, box, mk);
  for (const mk of marks) if (mk.kind === 'probe') probe(ctx, C, mk);
  ctx.restore();
}

function dot(ctx, C, x, y) {
  ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 7); ctx.fillStyle = C.bg; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fillStyle = C.ink; ctx.fill();
}

// the tag is the charts' pill (docs/design/charts.md)
function extreme(ctx, C, box, { x, y, kind, T }) {
  const text = `${kind === 'hi' ? 'Max' : 'Min'} ${fmt(T, 1)} °C`;
  ctx.font = font(C, 'small', 600);
  const tw = ctx.measureText(text).width + 2 * PAD;
  // the hottest's tag up and right, the coolest's down and left, each turned back in at the box's edges
  let sx = kind === 'hi' ? 1 : -1, sy = kind === 'hi' ? -1 : 1;
  if (x + sx * (LEAD + tw) > box.x1 || x + sx * (LEAD + tw) < box.x0) sx = -sx;
  if (y + sy * (LEAD + TAG_H) > box.y1 || y + sy * (LEAD + TAG_H) < box.y0) sy = -sy;
  const ex = x + sx * LEAD, ey = y + sy * LEAD, tx = sx > 0 ? ex : ex - tw, ty = ey - TAG_H / 2;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey);
  ctx.strokeStyle = C.bg; ctx.lineWidth = 3.5; ctx.stroke();
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.stroke();
  dot(ctx, C, x, y);
  ctx.beginPath(); ctx.roundRect(tx, ty, tw, TAG_H, TAG_H / 2);
  ctx.fillStyle = C.surface; ctx.fill();
  ctx.strokeStyle = C.axis; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = C.ink; ctx.fillText(text, tx + PAD, ey + 0.5);
}

function probe(ctx, C, { x, y, n, color }) {
  // the head above the point, or below it at the canvas' top
  const sy = y - STEM - HEAD < 2 ? 1 : -1, hy = y + sy * STEM;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, hy - sy * HEAD);
  ctx.strokeStyle = C.bg; ctx.lineWidth = 4; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  dot(ctx, C, x, y);
  ctx.beginPath(); ctx.arc(x, hy, HEAD, 0, 7);
  ctx.fillStyle = C.surface; ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.stroke();
  ctx.font = font(C, 'caption', 700); ctx.textAlign = 'center'; ctx.fillStyle = C.ink;
  ctx.fillText(String(n), x, hy + 0.5);
  ctx.textAlign = 'left';
}
