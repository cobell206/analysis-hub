// Place callouts on visible samples, leaving room for the other labels and their anchors.
import { rect, text } from './pictureInk.js';

function visibleCentres({ owner, stride, faceIds }, labels) {
  const centres = new Map();
  for (const { faceId, at } of labels)
    if (!at && faceId !== undefined) centres.set(faceId, { x: 0, y: 0, count: 0, distance: Infinity });
  if (!centres.size) return centres;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i]) continue;
    const centre = centres.get(faceIds[owner[i] - 1]);
    if (!centre) continue;
    centre.x += i % stride;
    centre.y += Math.floor(i / stride);
    centre.count++;
  }
  // A concave or partly hidden face can have its centre outside the visible part.
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i]) continue;
    const centre = centres.get(faceIds[owner[i] - 1]);
    if (!centre) continue;
    const x = i % stride, y = Math.floor(i / stride);
    const distance = (x - centre.x / centre.count) ** 2 + (y - centre.y / centre.count) ** 2;
    if (distance < centre.distance) {
      centre.distance = distance;
      centre.point = [x >> 1, y >> 1];
    }
  }
  return centres;
}

function visiblePoint({ stride, owner, depth, normals, faceIds }, [x, y, z], faceId, reach) {
  const matches = (i) => owner[i] && (faceId === undefined || faceIds[owner[i] - 1] === faceId);
  const col = Math.floor(x), row = Math.floor(y), i = row * stride + col;
  if (col >= 0 && col < stride && matches(i)) {
    const j = 3 * (owner[i] - 1);
    // Compare with the triangle's plane at the exact point, even on a steep slope.
    const offset = normals[j] * (x - col - 0.5) + normals[j + 1] * (y - row - 0.5) + normals[j + 2] * (z - depth[i]);
    if (Math.abs(offset) < 0.01) return [col >> 1, row >> 1];
  }
  // Otherwise take the nearest visible sample of the face within reach.
  const rows = owner.length / stride;
  let best = reach * reach, found;
  for (let r = Math.max(0, Math.floor(y - reach)); r <= Math.min(rows - 1, Math.ceil(y + reach)); r++) {
    for (let c = Math.max(0, Math.floor(x - reach)); c <= Math.min(stride - 1, Math.ceil(x + reach)); c++) {
      const k = r * stride + c;
      if (!matches(k)) continue;
      const distance = (c + 0.5 - x) ** 2 + (r + 0.5 - y) ** 2 + (depth[k] - z) ** 2;
      if (distance <= best) { best = distance; found = [c >> 1, r >> 1]; }
    }
  }
  return found;
}

function place(image, anchor, value, occupied) {
  const [x, y] = anchor, { width, size, start, end } = image;
  const w = (value.length * 6 + 3) * size, h = 11 * size;
  if (w > width || h > end - start) return;
  const directions = [[1,-1], [-1,-1], [1,1], [-1,1], [0,-1], [0,1], [1,0], [-1,0]];
  for (let gap = 9 * size; gap < Math.max(width, end - start); gap += 6 * size) {
    for (const [dx, dy] of directions) {
      const left = Math.round(x + dx * gap - w * (1 - dx) / 2);
      const top = Math.round(y + dy * gap - h * (1 - dy) / 2);
      if (left < 1 || top <= start || left + w >= width || top + h >= end) continue;
      if (occupied.some((box) => left < box.right + 3 && left + w > box.left - 3 &&
          top < box.bottom + 3 && top + h > box.top - 3)) continue;
      return { left, top, right: left + w, bottom: top + h, w, h, anchor, value };
    }
  }
}

function leader(image, { anchor: [x, y], left, top, right, bottom }, border) {
  const dx = Math.max(left, Math.min(x, right)) - x, dy = Math.max(top, Math.min(y, bottom)) - y;
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  for (let i = 0; i <= steps; i++) {
    const px = x + Math.round(dx * i / steps), py = y + Math.round(dy * i / steps);
    if (border) rect(image, px - 1, py - 1, 3, 3, image.paper);
    else rect(image, px, py, 1, 1, image.ink);
  }
  if (border) rect(image, x - 2, y - 2, 5, 5, image.paper);
  else rect(image, x - 1, y - 1, 3, 3, image.ink);
}

export function drawLabels(image, samples, { at: project, reach }, labels) {
  const centres = visibleCentres(samples, labels), visible = [];
  for (const { faceId, at, text: value } of labels) {
    if (!value) continue;
    const anchor = at ? visiblePoint(samples, project(at), faceId, reach) : centres.get(faceId)?.point;
    if (anchor) visible.push({ anchor, value });
  }
  const occupied = visible.map(({ anchor: [x, y] }) => ({ left: x - 2, right: x + 2, top: y - 2, bottom: y + 2 }));
  const boxes = [];
  for (const { anchor, value } of visible) {
    const box = place(image, anchor, value, occupied);
    if (box) {
      occupied.push(box);
      boxes.push(box);
    }
  }
  for (const box of boxes) leader(image, box, true);
  for (const box of boxes) leader(image, box, false);
  for (const { left, top, w, h, value } of boxes) {
    rect(image, left - 1, top - 1, w + 2, h + 2, image.ink);
    rect(image, left, top, w, h, image.paper);
    text(image, left + 2 * image.size, top + 2 * image.size, value);
  }
}
