// A bolt pattern: the joint's loads, applied at one point, shared among the bolts as by a rigid plate (Shigley,
// section 8-12, for the forces in the pattern's plane; the same idea for the ones that tip it).
//   In the plane. The transverse load is shared equally, and its moment about the bolts' centroid, Mz, turns the plate
//     about it: each bolt takes Mz·r / Σr², at right angles to its radius. A bolt's shear is the two added as vectors.
//   Along the bolts. The axial load is shared equally, and the moments that tip the plate (the axial load off the
//     centroid, the transverse load above the joint's face) load each bolt in proportion to its distance from the
//     centroid's axes: Mx·y / Σy² and My·x / Σx². A bolt this would push on carries nothing: the members do.
// Plain JavaScript with no dependencies. Lengths mm, forces N.

// The bolts' positions [[x, y]] by the pattern's layout: a grid of nx by ny at spacings sx and sy, n on a circle of
// diameter D (the first on the x axis), or the points themselves.
export function patternBolts(p) {
  if (p.layout === 'circle') return Array.from({ length: p.n }, (_, i) => { const a = 2 * Math.PI * i / p.n; return [p.D / 2 * Math.cos(a), p.D / 2 * Math.sin(a)]; });
  if (p.layout === 'custom') return (p.points || []).map(([x, y]) => [x, y]);
  const out = [];
  for (let j = 0; j < p.ny; j++) for (let i = 0; i < p.nx; i++) out.push([(i - (p.nx - 1) / 2) * p.sx, (j - (p.ny - 1) / 2) * p.sy]);
  return out;
}

// p: design.bolt.pattern (the loads act at p.x, p.y in the bolts' own coordinates; the transverse load at p.angle,
// degrees from the x axis, and p.h above the joint's face). axial, shear: the joint's loads, N. Returns
//   bolts: [{ x, y, axial (N, tension; never negative), shear (N), vx, vy (its components) }], centre [x, y],
//   moments { Mx, My, Mz } (N·mm, about the centroid), worst { axial, shear, axialAt, shearAt (the bolts' numbers) },
//   line (true when the bolts can't resist a moment that acts on them: they are in a line, or there is only one).
export function patternLoads(p, axial, shear) {
  const pts = patternBolts(p), n = pts.length, cx = pts.reduce((s, q) => s + q[0], 0) / n, cy = pts.reduce((s, q) => s + q[1], 0) / n;
  const rel = pts.map(([x, y]) => [x - cx, y - cy]), Sxx = rel.reduce((s, q) => s + q[0] * q[0], 0), Syy = rel.reduce((s, q) => s + q[1] * q[1], 0), J = Sxx + Syy;
  const a = (p.angle || 0) * Math.PI / 180, Fx = shear * Math.cos(a), Fy = shear * Math.sin(a), ex = p.x - cx, ey = p.y - cy, h = p.h || 0;
  // the moment of the loads about the centroid: r × F with r = (ex, ey, h), F = (Fx, Fy, axial)
  const Mx = ey * axial - h * Fy, My = h * Fx - ex * axial, Mz = ex * Fy - ey * Fx;
  const tiny = 1e-9 * Math.max(1, J), eps = 1e-9 * Math.max(Math.abs(axial), Math.abs(shear), 1);
  const share = (M, S) => (S > tiny ? M / S : 0);
  const line = (Math.abs(Mx) > eps && Syy <= tiny) || (Math.abs(My) > eps && Sxx <= tiny) || (Math.abs(Mz) > eps && J <= tiny);
  const bolts = rel.map(([x, y], i) => {
    const vx = Fx / n - share(Mz, J) * y, vy = Fy / n + share(Mz, J) * x;
    return { x: pts[i][0], y: pts[i][1], axial: Math.max(0, axial / n + share(Mx, Syy) * y - share(My, Sxx) * x), shear: Math.hypot(vx, vy), vx, vy };
  });
  const most = (k) => bolts.reduce((b, q, i) => (q[k] > bolts[b][k] ? i : b), 0);
  const ia = most('axial'), is = most('shear');
  return { bolts, centre: [cx, cy], moments: { Mx, My, Mz }, worst: { axial: bolts[ia].axial, shear: bolts[is].shear, axialAt: ia + 1, shearAt: is + 1 }, line };
}
