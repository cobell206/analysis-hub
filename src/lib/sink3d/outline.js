// The picked fin's or pin's outline over the heat sink view: the edges of the faces turned to the viewer, on what a
// slice leaves of it, as line pieces in canvas px [[ax, ay, bx, by]...]. A round pin shows its ends and its two sides.
const SIDES = 32;

// polygon pts [[x, y]...] kept where g · (p[a] - at) <= 0
function clip(pts, a, at, g) {
  const out = [];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length], dp = g * (p[a] - at), dq = g * (q[a] - at);
    if (dp <= 0) out.push(p);
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) { const t = dp / (dp - dq); out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]); }
  });
  return out;
}

export function finOutline(m, n, cut, camera) {
  const f = m.fins[n];
  if (!f) return [];
  let pts = m.type.startsWith('pin')
    ? Array.from({ length: SIDES }, (_, s) => { const t = (s / SIDES) * 2 * Math.PI; return [f.x + (f.D / 2) * Math.cos(t), f.y + (f.D / 2) * Math.sin(t)]; })
    : [[f.x0, f.y0], [f.x1, f.y0], [f.x1, f.y1], [f.x0, f.y1]];
  let z0 = m.tb, z1 = m.tb + m.H;
  if (cut?.a === 2) { if (cut.near > 0) z1 = Math.min(z1, cut.at); else z0 = Math.max(z0, cut.at); } else if (cut) pts = clip(pts, cut.a, cut.at, cut.near);
  if (pts.length < 3 || z1 <= z0) return [];
  const { eye, project } = camera, N = pts.length, out = [];
  const line = (a, za, b, zb) => { const p = project([...a, za]), q = project([...b, zb]); out.push([p[0], p[1], q[0], q[1]]); };
  const sides = pts.map((p, i) => { const q = pts[(i + 1) % N], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, u = [(q[1] - p[1]) / l, (p[0] - q[0]) / l]; return { u, front: u[0] * (eye[0] - p[0]) + u[1] * (eye[1] - p[1]) > 0 }; });
  const top = eye[2] > z1, bottom = eye[2] < z0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % N], s = sides[i], before = sides[(i + N - 1) % N];
    if (top || s.front) line(p, z1, q, z1);
    if (bottom || s.front) line(p, z0, q, z0);
    const sharp = s.u[0] * before.u[0] + s.u[1] * before.u[1] < 0.77;
    if (s.front !== before.front || (sharp && s.front)) line(p, z0, p, z1);
  });
  return out;
}
