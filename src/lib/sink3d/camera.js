// The heat sink view's camera, as plain numbers: the canvas drawing's turn (yaw, pitch) and zoom { z, px, py }
// (hooks/useCanvas), with a mild perspective that flattens as the view nears an axis, so the front, side and top views
// are to scale. The sink's box, with room before the inlet and past the outlet for the flow, fills the view at any turn.
const D2R = Math.PI / 180;
const FOV = 18;            // the perspective of a view well off the axes, degrees
const FLAT = [5, 25];      // degrees off an axis: flat up to the first, the full perspective from the second
const TAIL = 0.42;          // room kept at each end for the flow, × the length
export const ARROW = 0.24;  // the flow arrows start this far before the inlet, × the length

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// cam { yaw, pitch } radians; w, h the view, px; pad { x, y, bottom } kept clear at the sides, at the top and
// at the bottom (as the top unless given).
// Returns { right, up, toward (unit vectors, toward: to the viewer), centre, eye, reach (half the sink's diagonal),
// distance, focal (px), ox, oy (where the centre falls), project(p) → [px, py, depth toward the viewer, mm],
// ray(px, py) → { o, d } }.
export function sinkCamera(m, { yaw, pitch }, zoom, w, h, pad = { x: 22, y: 22 }) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const toward = [cy * cp, -sy * cp, sp], right = [sy, cy, 0], up = [-cy * sp, sy * sp, cp];
  const top = m.tb + m.H, centre = [m.L / 2, m.W / 2, top / 2], reach = Math.hypot(m.L, m.W, top) / 2;
  const off = Math.acos(Math.min(1, Math.max(...toward.map(Math.abs)))) / D2R;
  const fov = Math.max(0.5, FOV * Math.min(1, Math.max(0, (off - FLAT[0]) / (FLAT[1] - FLAT[0]))));
  const distance = reach / Math.sin((fov / 2) * D2R), eye = centre.map((c, i) => c + toward[i] * distance);
  // the point's place across, up and toward the viewer from the centre
  const local = (p) => { const q = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]]; return [dot(q, right), dot(q, up), dot(q, toward)]; };
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const fit = (p) => { const [u, v, t] = local(p), k = 1 / (distance - t); x0 = Math.min(x0, u * k); x1 = Math.max(x1, u * k); y0 = Math.min(y0, v * k); y1 = Math.max(y1, v * k); };
  for (const x of [0, m.L]) for (const y of [0, m.W]) for (const z of [0, top]) fit([x, y, z]);
  for (const x of [-TAIL * m.L, (1 + TAIL) * m.L]) for (const y of [m.W * 0.2, m.W * 0.8]) fit([x, y, m.tb + m.H / 2]);
  const below = pad.bottom ?? pad.y;
  let focal = Math.min(Math.max(40, w - 2 * pad.x) / (x1 - x0), Math.max(40, h - pad.y - below) / (y1 - y0));
  let ox = w / 2 - ((x0 + x1) / 2) * focal, oy = (h + pad.y - below) / 2 + ((y0 + y1) / 2) * focal;
  if (zoom) { focal *= zoom.z; ox = w / 2 + (ox - w / 2) * zoom.z + zoom.px; oy = h / 2 + (oy - h / 2) * zoom.z + zoom.py; }
  return {
    right, up, toward, centre, eye, reach, distance, focal, ox, oy, w, h,
    project(p) { const [u, v, t] = local(p), k = focal / (distance - t); return [ox + u * k, oy - v * k, t]; },
    ray(px, py) { const a = (px - ox) / focal, b = (oy - py) / focal; return { o: eye, d: right.map((r, i) => a * r + b * up[i] - toward[i]) }; },
  };
}

// The slice as the view uses it: { a (axis index), at (moved to the nearest cell edge, as lib/draw/sink3d does), near
// (±1: the side toward the viewer, which is taken away) }, or null for no slice.
export function sliceCut(m, slice, toward) {
  if (!slice?.axis) return null;
  const a = { x: 0, y: 1, z: 2 }[slice.axis];
  const inner = (a === 0 ? [...m.xb] : a === 1 ? [...m.yb] : [...m.zb, ...[...m.zf].slice(1).map((z) => m.tb + z)]).slice(1, -1);
  if (!inner.length) return null;
  const at = inner.reduce((b, e) => (Math.abs(e - slice.at) < Math.abs(b - slice.at) ? e : b));
  return { a, at, near: toward[a] < 0 ? -1 : 1 };
}
