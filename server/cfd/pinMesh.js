// Pin fins for blockMesh (server/cfd/channel.js, duct.js): a sheet of quadrilateral blocks in x–y around round pins,
// extruded through layers in z. All hex and conformal, no snapping, like the plate and strip cases.
//
// The building block is the half-pin cell: a rectangle SL wide along the flow and ST/2 across, with half a pin of
// radius R centred on one of its long edges (the pin edge). Around the pin, an O-grid: four fluid blocks from the
// pin's arc out to the rectangle (radial cells fine at the pin); inside it, two core blocks and four blocks out to the
// arc (the solid). The edge opposite the pin is split at its middle. Mirrored (the pin on the other edge) or with no
// pin (all its blocks fluid: a staggered row's dropped pin), the cell keeps the same splits on its edges, so cells tile
// a bank: in line (every row's pins on the same lines) or staggered (each row half a pitch across), and a cell's
// sides meet the next cell along the flow on one uniform edge.
//
//   sheet(): { point(x, y) → id, quad(ids, n, grading, zone), arc(a, b, [x, y]), points, quads, arcs }
//   halfPinCell(sh, { xc, y0, a, b, R, top, pin, n }): adds a cell: x xc ± a, y y0 … y0 + b, the pin on the bottom
//     edge (top: false) or the top one; pin: false leaves it fluid. n { a (cells per 45° of arc), r (radial, fluid),
//     c (radial, core), rr (the radial grading, last over first) }. Returns its edges' splits along x for what meets
//     the cell above and below: [[x0, x1, cells, grading], …]
//   blockMeshDict(sh, layers, patchOf, { scale }): the sheet through layers [{ z0, z1, n, grading, zone(quad) → name }]
//     (zone: the block's cell zone in that layer, or null to leave it out); patchOf(edge) → the patch of a boundary
//     edge ({ x0, y0, x1, y1 }), or null; the bottom and top faces 'zmin' and 'zmax'.
const SQ = Math.SQRT1_2;

export function sheet() {
  const ids = new Map(), points = [], quads = [], arcs = [];
  const key = (x, y) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  return {
    points, quads, arcs,
    point(x, y) {
      const k = key(x, y);
      if (!ids.has(k)) { ids.set(k, points.length); points.push([x, y]); }
      return ids.get(k);
    },
    // ids counter-clockwise seen from +z; n [cells along v0→v1, along v0→v3]; grading likewise
    quad(v, n, grading, zone) { quads.push({ v, n, grading, zone }); },
    arc(a, b, mid) { if (!arcs.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a))) arcs.push({ a, b, mid }); },
  };
}

export function halfPinCell(sh, { xc, y0, a, b, R, top = false, pin = true, n }) {
  const c = 0.45 * R;
  // local (u along the flow from the cell's middle, w from the pin edge) to x, y
  const P = (u, w) => sh.point(xc + u, top ? y0 + b - w : y0 + w);
  const XY = (u, w) => [xc + u, top ? y0 + b - w : y0 + w];
  const K5 = P(0, 0), K0 = P(c, 0), K1 = P(c, c), K2 = P(0, c), K3 = P(-c, c), K4 = P(-c, 0);
  const C0 = P(R, 0), C45 = P(R * SQ, R * SQ), C90 = P(0, R), C135 = P(-R * SQ, R * SQ), C180 = P(-R, 0);
  const P0 = P(a, 0), P1 = P(a, b), P2 = P(0, b), P3 = P(-a, b), P4 = P(-a, 0);
  const at = (deg) => XY(R * Math.cos((deg * Math.PI) / 180), R * Math.sin((deg * Math.PI) / 180));
  sh.arc(C0, C45, at(22.5)); sh.arc(C45, C90, at(67.5)); sh.arc(C90, C135, at(112.5)); sh.arc(C135, C180, at(157.5));
  const inside = pin ? 'pin' : 'fluid';
  // mirrored, the order turns clockwise: reverse it (v0, v3, v2, v1), which swaps the two directions
  const add = (v, nn, g, zone) => (top ? sh.quad([v[0], v[3], v[2], v[1]], [nn[1], nn[0]], [g[1], g[0]], zone) : sh.quad(v, nn, g, zone));
  add([K5, K0, K1, K2], [n.a, n.a], [1, 1], inside);
  add([K4, K5, K2, K3], [n.a, n.a], [1, 1], inside);
  add([K0, C0, C45, K1], [n.c, n.a], [1, 1], inside);
  add([K1, C45, C90, K2], [n.c, n.a], [1, 1], inside);
  add([K2, C90, C135, K3], [n.c, n.a], [1, 1], inside);
  add([K3, C135, C180, K4], [n.c, n.a], [1, 1], inside);
  add([C0, P0, P1, C45], [n.r, n.a], [n.rr, 1], 'fluid');
  add([C45, P1, P2, C90], [n.r, n.a], [n.rr, 1], 'fluid');
  add([C90, P2, P3, C135], [n.r, n.a], [n.rr, 1], 'fluid');
  add([C135, P3, P4, C180], [n.r, n.a], [n.rr, 1], 'fluid');
  // the two edges' splits along x (grading: last cell over first, going +x)
  const pinEdge = [[-a, -R, n.r, 1 / n.rr], [-R, -c, n.c, 1], [-c, 0, n.a, 1], [0, c, n.a, 1], [c, R, n.c, 1], [R, a, n.r, n.rr]];
  const plain = [[-a, 0, n.a, 1], [0, a, n.a, 1]];
  const shift = (list) => list.map(([u0, u1, cells, g]) => [xc + u0, xc + u1, cells, g]);
  return top ? { below: shift(plain), above: shift(pinEdge) } : { below: shift(pinEdge), above: shift(plain) };
}

const fmt = (v) => +v.toFixed(9);

export function blockMeshDict(sh, layers, patchOf, { scale = 0.001 } = {}) {
  const zs = [layers[0].z0, ...layers.map((l) => l.z1)], np = sh.points.length;
  const id = (p, level) => p + level * np;
  const verts = [];
  for (const z of zs) for (const [x, y] of sh.points) verts.push(`(${fmt(x)} ${fmt(y)} ${fmt(z)})`);
  const blocks = [], faces = {};
  const face = (name, f) => { (faces[name] ||= []).push(`(${f.join(' ')})`); };
  // a boundary edge: one quad's side that no other quad has
  const count = new Map(), ek = (p, q) => (p < q ? `${p}-${q}` : `${q}-${p}`);
  for (const q of sh.quads) for (let s = 0; s < 4; s++) { const k = ek(q.v[s], q.v[(s + 1) % 4]); count.set(k, (count.get(k) || 0) + 1); }
  layers.forEach((l, li) => {
    for (const q of sh.quads) {
      const zone = l.zone(q);
      if (!zone) continue;
      const lo = q.v.map((p) => id(p, li)), hi = q.v.map((p) => id(p, li + 1));
      blocks.push(`hex (${[...lo, ...hi].join(' ')}) ${zone} (${q.n[0]} ${q.n[1]} ${l.n}) simpleGrading (${q.grading[0]} ${q.grading[1]} ${l.grading})`);
      if (li === 0) face('zmin', [lo[0], lo[3], lo[2], lo[1]]);
      if (li === layers.length - 1) face('zmax', hi);
      for (let s = 0; s < 4; s++) {
        const p = q.v[s], r = q.v[(s + 1) % 4];
        if (count.get(ek(p, r)) !== 1) continue;
        const [x0, y0] = sh.points[p], [x1, y1] = sh.points[r], name = patchOf({ x0, y0, x1, y1, layer: li, zone });
        if (name) face(name, [id(p, li), id(r, li), id(r, li + 1), id(p, li + 1)]);
      }
    }
  });
  const edges = [];
  zs.forEach((z, level) => { for (const e of sh.arcs) edges.push(`arc ${id(e.a, level)} ${id(e.b, level)} (${fmt(e.mid[0])} ${fmt(e.mid[1])} ${fmt(z)})`); });
  return { verts, blocks, edges, faces, scale };
}
