// The heat sink in 3D on a 2D canvas, colored by temperature: the CFD's streamlines, and the solid and the coolant where
// the three.js view (lib/sink3d) cannot draw. An orbit camera and the painter's algorithm on flat patches, as the
// suspension project's 3D car. The patches are built once per mesh (sinkPatches) and colored per frame from a field,
// so playback and orbiting only project, sort and fill.
//
// show: 'solid' (the sink colored by its temperature, and where a slice cuts the coolant, its face there), 'fluid' (the
// coolant's streams as blocks filling the fin gaps, the sink a pale ghost) or 'cfd' (an open sink's CFD check:
// the sink colored by its temperature in its duct, and the streamlines the CFD traced through and around it, colored by
// the air's speed; a depth buffer of the sink's faces finds what the fins hide, drawn fainter, as seen through them).
import { fitCanvas, font } from './canvas.js';
import { drawMarks } from './marks.js';
import { HEAT_LUT, heatIndex, speedCss } from '../heat.js';
import { dims, finName, mid } from '../thermal/mesh.js';

const SIDES = 10; // a pin's faces around
const ARROW = 0.24; // the flow arrows start this far (× the length) in front of the inlet

// patches: [{ p: [[x,y,z]...], n: [nx,ny,nz], src: 'b' | 'f' | 'u', i (index into that field array), fluid?, tag }]
// tag names what a patch is for the hover readout: { part, x, z, fin }
export function sinkPatches(m) {
  const { nx, ny, nzb, nzf } = dims(m), P = [], tb = m.tb;
  const bi = (i, j, k) => (k * ny + j) * nx + i;
  const pins = m.type.startsWith('pin');
  // base top cells under a plate or strip fin are covered by it
  const covered = new Uint8Array(nx * ny);
  if (!pins) for (const f of m.fins) for (let i = f.ix0; i < f.ix1; i++) for (let j = 0; j < ny; j++) {
    const yc = mid(m.yb, j); if (yc > f.y0 && yc < f.y1) covered[j * nx + i] = 1;
  }
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const x0 = m.xb[i], x1 = m.xb[i + 1], y0 = m.yb[j], y1 = m.yb[j + 1];
    if (!covered[j * nx + i]) P.push({ p: [[x0, y0, tb], [x1, y0, tb], [x1, y1, tb], [x0, y1, tb]], n: [0, 0, 1], src: 'b', i: bi(i, j, nzb - 1), tag: { part: 'Base, top', x: (x0 + x1) / 2, y: (y0 + y1) / 2 } });
    P.push({ p: [[x0, y0, 0], [x0, y1, 0], [x1, y1, 0], [x1, y0, 0]], n: [0, 0, -1], src: 'b', i: bi(i, j, 0), tag: { part: 'Base, underside', x: (x0 + x1) / 2, y: (y0 + y1) / 2 } });
  }
  for (let k = 0; k < nzb; k++) {
    const z0 = m.zb[k], z1 = m.zb[k + 1];
    for (let i = 0; i < nx; i++) {
      const x0 = m.xb[i], x1 = m.xb[i + 1];
      P.push({ p: [[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], n: [0, -1, 0], src: 'b', i: bi(i, 0, k), tag: { part: 'Base, side', x: (x0 + x1) / 2 } });
      P.push({ p: [[x0, m.W, z0], [x0, m.W, z1], [x1, m.W, z1], [x1, m.W, z0]], n: [0, 1, 0], src: 'b', i: bi(i, ny - 1, k), tag: { part: 'Base, side', x: (x0 + x1) / 2 } });
    }
    for (let j = 0; j < ny; j++) {
      const y0 = m.yb[j], y1 = m.yb[j + 1];
      P.push({ p: [[0, y0, z0], [0, y0, z1], [0, y1, z1], [0, y1, z0]], n: [-1, 0, 0], src: 'b', i: bi(0, j, k), tag: { part: 'Base, inlet end', x: 0 } });
      P.push({ p: [[m.L, y0, z0], [m.L, y1, z0], [m.L, y1, z1], [m.L, y0, z1]], n: [1, 0, 0], src: 'b', i: bi(nx - 1, j, k), tag: { part: 'Base, outlet end', x: m.L } });
    }
  }
  const zAt = (k) => tb + m.zf[k];
  m.fins.forEach((f, n) => {
    const name = finName(m, n);
    if (pins) {
      const r = f.D / 2;
      for (let k = 0; k < nzf; k++) for (let s = 0; s < SIDES; s++) {
        const a0 = (s / SIDES) * 2 * Math.PI, a1 = ((s + 1) / SIDES) * 2 * Math.PI, am = (a0 + a1) / 2;
        const c0 = [f.x + r * Math.cos(a0), f.y + r * Math.sin(a0)], c1 = [f.x + r * Math.cos(a1), f.y + r * Math.sin(a1)];
        P.push({ p: [[...c0, zAt(k)], [...c1, zAt(k)], [...c1, zAt(k + 1)], [...c0, zAt(k + 1)]], n: [Math.cos(am), Math.sin(am), 0], src: 'f', i: f.off + k, tag: { part: name, fin: n, x: f.x, z: mid(m.zf, k) } });
      }
      const top = []; for (let s = 0; s < SIDES; s++) { const a = (s / SIDES) * 2 * Math.PI; top.push([f.x + r * Math.cos(a), f.y + r * Math.sin(a), tb + m.H]); }
      P.push({ p: top, n: [0, 0, 1], src: 'f', i: f.off + nzf - 1, tag: { part: name, fin: n, x: f.x, z: m.H } });
      return;
    }
    for (let i = f.ix0; i < f.ix1; i++) {
      const x0 = m.xb[i], x1 = m.xb[i + 1], c = (i - f.ix0) * nzf;
      for (let k = 0; k < nzf; k++) {
        const z0 = zAt(k), z1 = zAt(k + 1), tag = { part: name, fin: n, x: (x0 + x1) / 2, z: mid(m.zf, k) };
        P.push({ p: [[x0, f.y0, z0], [x1, f.y0, z0], [x1, f.y0, z1], [x0, f.y0, z1]], n: [0, -1, 0], src: 'f', i: f.off + c + k, tag });
        P.push({ p: [[x0, f.y1, z0], [x0, f.y1, z1], [x1, f.y1, z1], [x1, f.y1, z0]], n: [0, 1, 0], src: 'f', i: f.off + c + k, tag });
      }
      P.push({ p: [[x0, f.y0, tb + m.H], [x1, f.y0, tb + m.H], [x1, f.y1, tb + m.H], [x0, f.y1, tb + m.H]], n: [0, 0, 1], src: 'f', i: f.off + c + nzf - 1, tag: { part: name, fin: n, x: (x0 + x1) / 2, z: m.H } });
    }
    for (let k = 0; k < nzf; k++) {
      const z0 = zAt(k), z1 = zAt(k + 1);
      P.push({ p: [[f.x0, f.y0, z0], [f.x0, f.y0, z1], [f.x0, f.y1, z1], [f.x0, f.y1, z0]], n: [-1, 0, 0], src: 'f', i: f.off + k, tag: { part: name, fin: n, x: f.x0, z: mid(m.zf, k) } });
      P.push({ p: [[f.x1, f.y0, z0], [f.x1, f.y1, z0], [f.x1, f.y1, z1], [f.x1, f.y0, z1]], n: [1, 0, 0], src: 'f', i: f.off + (f.ix1 - f.ix0 - 1) * nzf + k, tag: { part: name, fin: n, x: f.x1, z: mid(m.zf, k) } });
    }
  });
  // the coolant: each stream a block over its width from the base to the fin tips, colored along the flow
  const zt = tb + m.H;
  m.lanes.forEach((ln, n) => {
    for (let i = 0; i < nx; i++) {
      const x0 = m.xb[i], x1 = m.xb[i + 1], tag = { part: 'Coolant', lane: n, x: (x0 + x1) / 2 };
      P.push({ p: [[x0, ln.y0, zt], [x1, ln.y0, zt], [x1, ln.y1, zt], [x0, ln.y1, zt]], n: [0, 0, 1], src: 'u', i: ln.off + i, fluid: true, tag });
    }
    const face = (x, ix, sgn) => P.push({ p: sgn < 0 ? [[x, ln.y0, tb], [x, ln.y0, zt], [x, ln.y1, zt], [x, ln.y1, tb]] : [[x, ln.y0, tb], [x, ln.y1, tb], [x, ln.y1, zt], [x, ln.y0, zt]], n: [sgn, 0, 0], src: 'u', i: ln.off + ix, fluid: true, tag: { part: sgn < 0 ? 'Coolant, inlet' : 'Coolant, outlet', lane: n, x } });
    face(0, 0, -1); face(m.L, nx - 1, 1);
  });
  return P;
}

// A slice through the sink: the patches with the part between the plane and the camera taken away, and the cut faced
// with the cells there (the base's, the fins', and the coolant's as flagged cap patches, shown when the coolant is).
// slice { axis: 'x' | 'y' | 'z', at (mm) }, the plane moved to the nearest cell edge; toward: the direction toward
// the camera (world), which picks the side cut away. Pins the plane crosses go with the side cut away.
export function slicePatches(patches, m, slice, toward) {
  const a = { x: 0, y: 1, z: 2 }[slice.axis], near = toward[a] < 0 ? -1 : 1, { nx, ny, nzf } = dims(m), tb = m.tb;
  const edges = a === 0 ? m.xb : a === 1 ? m.yb : [...m.zb, ...m.zf.slice(1).map((z) => tb + z)];
  const inner = edges.slice(1, -1), c = inner.reduce((b, e) => (Math.abs(e - slice.at) < Math.abs(b - slice.at) ? e : b), inner[0]);
  const eps = 1e-6, kept = patches.filter((pa) => pa.p.every((v) => (v[a] - c) * near <= eps));
  const bi = (i, j, k) => (k * ny + j) * nx + i, n = [0, 0, 0]; n[a] = near;
  const caps = [];
  // a rectangle on the plane over u0..u1 × v0..v1 (the other two axes, in order)
  const rect = (u0, u1, v0, v1, cell, tag, fluid) => {
    const at = (u, v) => { const q = [0, 0, 0], [iu, iv] = a === 0 ? [1, 2] : a === 1 ? [0, 2] : [0, 1]; q[a] = c; q[iu] = u; q[iv] = v; return q; };
    caps.push({ p: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], n, src: cell.src, i: cell.i, cap: true, ...(fluid ? { fluid: true } : {}), tag });
  };
  const cell = (edgesOf, v) => { const k = edgesOf.indexOf(v); return near > 0 ? k - 1 : k; };
  const pins = m.type.startsWith('pin'), zt = tb + m.H;
  if (a === 0) {
    const ic = cell(m.xb, c);
    for (let j = 0; j < ny; j++) for (let k = 0; k < m.zb.length - 1; k++) rect(m.yb[j], m.yb[j + 1], m.zb[k], m.zb[k + 1], { src: 'b', i: bi(ic, j, k) }, { part: 'Base, cut', x: c, z: mid(m.zb, k) });
    if (!pins) m.fins.forEach((f, fn) => {
      if (ic < f.ix0 || ic >= f.ix1) return;
      for (let k = 0; k < nzf; k++) rect(f.y0, f.y1, tb + m.zf[k], tb + m.zf[k + 1], { src: 'f', i: f.off + (ic - f.ix0) * nzf + k }, { part: finName(m, fn), fin: fn, x: c, z: mid(m.zf, k) });
    });
    m.lanes.forEach((ln, l) => rect(ln.y0, ln.y1, tb, zt, { src: 'u', i: ln.off + ic }, { part: 'Coolant', lane: l, x: c }, true));
  } else if (a === 1) {
    const jc = cell(m.yb, c), yc = mid(m.yb, jc);
    for (let i = 0; i < nx; i++) for (let k = 0; k < m.zb.length - 1; k++) rect(m.xb[i], m.xb[i + 1], m.zb[k], m.zb[k + 1], { src: 'b', i: bi(i, jc, k) }, { part: 'Base, cut', x: mid(m.xb, i), z: mid(m.zb, k) });
    if (!pins) m.fins.forEach((f, fn) => {
      if (!(yc > f.y0 && yc < f.y1)) return;
      for (let i = f.ix0; i < f.ix1; i++) for (let k = 0; k < nzf; k++) rect(m.xb[i], m.xb[i + 1], tb + m.zf[k], tb + m.zf[k + 1], { src: 'f', i: f.off + (i - f.ix0) * nzf + k }, { part: finName(m, fn), fin: fn, x: mid(m.xb, i), z: mid(m.zf, k) });
    });
    m.lanes.forEach((ln, l) => {
      if (!(yc > ln.y0 && yc < ln.y1)) return;
      for (let i = 0; i < nx; i++) rect(m.xb[i], m.xb[i + 1], tb, zt, { src: 'u', i: ln.off + i }, { part: 'Coolant', lane: l, x: mid(m.xb, i) }, true);
    });
  } else if (c <= tb + eps) {
    const kc = cell(m.zb, c);
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) rect(m.xb[i], m.xb[i + 1], m.yb[j], m.yb[j + 1], { src: 'b', i: bi(i, j, kc) }, { part: 'Base, cut', x: mid(m.xb, i), z: c });
  } else {
    const kf = cell(m.zf.map((z) => tb + z), c);
    m.fins.forEach((f, fn) => {
      const tag = { part: finName(m, fn), fin: fn, z: c - tb };
      if (pins) {
        const r = f.D / 2, ring = Array.from({ length: SIDES }, (_, q) => { const t = (q / SIDES) * 2 * Math.PI; return [f.x + r * Math.cos(t), f.y + r * Math.sin(t), c]; });
        caps.push({ p: ring, n, src: 'f', i: f.off + kf, cap: true, tag: { ...tag, x: f.x } });
        return;
      }
      for (let i = f.ix0; i < f.ix1; i++) rect(m.xb[i], m.xb[i + 1], f.y0, f.y1, { src: 'f', i: f.off + (i - f.ix0) * nzf + kf }, { ...tag, x: mid(m.xb, i) });
    });
    m.lanes.forEach((ln, l) => { for (let i = 0; i < nx; i++) rect(m.xb[i], m.xb[i + 1], ln.y0, ln.y1, { src: 'u', i: ln.off + i }, { part: 'Coolant', lane: l, x: mid(m.xb, i) }, true); });
  }
  return { patches: [...kept, ...caps], at: c };
}

// Draws the sink. cam { yaw, pitch } (radians); zoom { z, px, py }; field, scale [lo, hi]; pick: the fin or pin to
// outline; flow (show 'cfd'): the duct check's visual (server/cfd/ductFields.js: geo, uMax, lines3d); marks: the
// hottest and coolest points and the probes, at points in the sink (draw/marks.js, each with p [x, y, z] for its x, y),
// drawn over everything wherever they are; slice { axis, at }: the sink cut there (slicePatches); pad { x, y,
// bottom }: room (px) kept clear at the sides, at the top and at the bottom (as the top unless given), for what
// overlays the drawing. Returns the drawn polygons
// front to back, for picking: [{ pts, k }] (k: index into .patches, the patches drawn), and with flow, .flow: the
// streamlines' points in sight on screen [{ px, py, s, x, z }].
export function drawSink(cv, { patches: all, mesh: m, field, scale, show, cam, zoom, C, pick, flow, marks, slice, pad: room }) {
  const { ctx, w, h } = fitCanvas(cv, 0.62, 0.9);
  ctx.clearRect(0, 0, w, h);
  const [lo, hi] = scale, cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const xc = m.L / 2, yc = m.W / 2, zc = (m.tb + m.H) / 2;
  const rot = (x, y, z) => { const qx = x * cy - y * sy, qy = x * sy + y * cy; return [qy, z * cp - qx * sp, qx * cp + z * sp]; };
  // fit the sink's box and the flow arrows' tails in front of its inlet
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const fit = (x, y, z) => { const r = rot(x - xc, y - yc, z - zc); minX = Math.min(minX, r[0]); maxX = Math.max(maxX, r[0]); minY = Math.min(minY, r[1]); maxY = Math.max(maxY, r[1]); };
  const duct = show === 'cfd' && flow ? ductBox(m, flow) : null;
  for (const x of [0, m.L]) for (const y of [0, m.W]) for (const z of [0, m.tb + m.H]) fit(x, y, z);
  if (duct) for (const x of [duct.x0, duct.x1]) for (const y of [duct.y0, duct.y1]) for (const z of [duct.z0, duct.z1]) fit(x, y, z);
  else for (const y of [m.W * 0.2, m.W * 0.8]) fit(-m.L * ARROW, y, m.tb + m.H);
  const padX = room?.x ?? 22, padY = room?.y ?? 22, below = room?.bottom ?? padY;
  let sc = Math.min((w - 2 * padX) / (maxX - minX), (h - padY - below) / (maxY - minY));
  let ox = w / 2 - ((minX + maxX) / 2) * sc, oy = (h + padY - below) / 2 + ((minY + maxY) / 2) * sc;
  if (zoom) { sc *= zoom.z; ox = w / 2 + (ox - w / 2) * zoom.z + zoom.px; oy = h / 2 + (oy - h / 2) * zoom.z + zoom.py; }
  const P = (p) => { const r = rot(p[0] - xc, p[1] - yc, p[2] - zc); return [ox + r[0] * sc, oy - r[1] * sc, r[2]]; };

  const src = { b: field.base, f: field.fin, u: field.fluid };
  // the slice: the side toward the camera taken away (toward: the world direction that comes nearer on screen)
  const patches = slice?.axis ? slicePatches(all, m, slice, [cy * cp, -sy * cp, sp]).patches : all;
  const solid = show !== 'fluid';
  if (duct) ductFloor(ctx, P, duct, C);
  const items = [];
  for (let k = 0; k < patches.length; k++) {
    const pa = patches[k];
    // the coolant: its blocks on their own; with the sink, only its faces on a slice's cut
    if (pa.fluid && solid && !pa.cap) continue;
    const nd = rot(pa.n[0], pa.n[1], pa.n[2]);
    if (nd[2] < -1e-6) continue; // facing away
    const pts = pa.p.map(P);
    let d = 0; for (const q of pts) d += q[2]; d /= pts.length;
    // light from the upper left, mild so the color still reads as its temperature
    const lit = 0.8 + 0.22 * Math.max(0, nd[2] * 0.6 + nd[1] * 0.5 - nd[0] * 0.2);
    items.push({ k, pts, d: d + (pa.fluid ? 0.02 : 0), lit });
  }
  items.sort((a, b) => a.d - b.d);
  ctx.lineJoin = 'round';
  for (const it of items) {
    const pa = patches[it.k], v = src[pa.src][pa.i];
    ctx.beginPath(); ctx.moveTo(it.pts[0][0], it.pts[0][1]);
    for (let q = 1; q < it.pts.length; q++) ctx.lineTo(it.pts[q][0], it.pts[q][1]);
    ctx.closePath();
    if (!solid && !pa.fluid) {
      // the ghost: the sink as a pale outline, so the coolant reads on its own
      ctx.globalAlpha = 0.16; ctx.fillStyle = C.frame; ctx.fill(); ctx.globalAlpha = 1;
      continue;
    }
    const [r, g, b] = HEAT_LUT[heatIndex(v, lo, hi)], f = it.lit;
    const col = `rgb(${Math.min(255, r * f) | 0},${Math.min(255, g * f) | 0},${Math.min(255, b * f) | 0})`;
    ctx.fillStyle = col; ctx.fill();
    // the same color as a hairline closes the seams between patches
    ctx.strokeStyle = col; ctx.lineWidth = 0.6; ctx.stroke();
  }
  // the picked fin or pin: outlined
  if (pick !== null && pick !== undefined) {
    ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5;
    for (const it of items) {
      const pa = patches[it.k];
      if (pa.tag.fin !== pick || pa.fluid) continue;
      ctx.beginPath(); ctx.moveTo(it.pts[0][0], it.pts[0][1]);
      for (let q = 1; q < it.pts.length; q++) ctx.lineTo(it.pts[q][0], it.pts[q][1]);
      ctx.closePath(); ctx.stroke();
    }
  }
  const out = items.reverse();
  out.patches = patches;
  if (duct) {
    // what the sink hides: its faces' nearest depth per pixel; a point is in sight within about a pixel's depth of it
    const zb = zBuffer(items, w, h), tol = 1.5 / sc + 0.05;
    const seen = (q) => q[2] >= zb(q[0], q[1]) - tol;
    ductEdges(ctx, P, duct, C, seen);
    out.flow = cfdLines(ctx, P, m, flow, C, seen);
  } else flowArrows(ctx, P, m, C, sc);
  if (marks?.length) drawMarks(ctx, C, w, h, marks.map((mk) => { const q = P(mk.p); return { ...mk, x: q[0], y: q[1] }; }));
  return out;
}

// The nearest depth (the camera's axis, mm, larger nearer) of the drawn faces at each pixel of a w × h canvas, the
// faces split into triangles from their first corner. Returns depth(x, y): the nearest of the pixel and its four
// neighbours (so a seam between faces doesn't let a hidden line through), -Infinity where no face is.
function zBuffer(items, w, h) {
  const W = Math.ceil(w), H = Math.ceil(h), z = new Float32Array(W * H).fill(-Infinity);
  const tri = (a, b, c) => {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-6) return;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const wa = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
        const wb = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
        const wc = 1 - wa - wb;
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
        const d = wa * a[2] + wb * b[2] + wc * c[2], n = y * W + x;
        if (d > z[n]) z[n] = d;
      }
    }
  };
  for (const it of items) for (let t = 1; t + 1 < it.pts.length; t++) tri(it.pts[0], it.pts[t], it.pts[t + 1]);
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -Infinity : z[y * W + x]);
  return (px, py) => { const x = Math.floor(px), y = Math.floor(py); return Math.max(at(x, y), at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)); };
}

// The duct around an open sink in the sink's frame (mm): the CFD's floor is the base's top, its half width from the
// centreline; along the flow, as far as its streamlines reach.
function ductBox(m, flow) {
  const g = flow.geo;
  let x0 = 0, x1 = m.L;
  for (const l of flow.lines3d) for (const p of l) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); }
  return { x0, x1, y0: m.W / 2 - g.Wd, y1: m.W / 2 + g.Wd, z0: m.tb, z1: m.tb + g.Hd };
}

// The duct's floor, faintly filled under the sink, so the clearances read
function ductFloor(ctx, P, d, C) {
  const fl = [[d.x0, d.y0], [d.x1, d.y0], [d.x1, d.y1], [d.x0, d.y1]].map(([x, y]) => P([x, y, d.z0]));
  ctx.beginPath(); fl.forEach((q, n) => (n ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
  ctx.globalAlpha = 0.07; ctx.fillStyle = C.frame; ctx.fill(); ctx.globalAlpha = 1;
}

// The duct's edges as a faint dashed frame over the sink, each edge in short pieces left out where the sink hides them
function ductEdges(ctx, P, d, C, seen) {
  ctx.strokeStyle = C.axis || C.muted; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
  ctx.beginPath();
  const edge = (a, b) => {
    let on = false;
    for (let n = 0; n <= 80; n++) {
      const f = n / 80, q = P([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])]);
      if (!seen(q)) { on = false; continue; }
      if (on) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]);
      on = true;
    }
  };
  for (const x of [d.x0, d.x1]) for (const [ya, za, yb, zb] of [[d.y0, d.z0, d.y1, d.z0], [d.y1, d.z0, d.y1, d.z1], [d.y1, d.z1, d.y0, d.z1], [d.y0, d.z1, d.y0, d.z0]]) edge([x, ya, za], [x, yb, zb]);
  for (const y of [d.y0, d.y1]) for (const z of [d.z0, d.z1]) edge([d.x0, y, z], [d.x1, y, z]);
  ctx.stroke();
  ctx.setLineDash([]);
}

// The CFD's streamlines, the half duct's and their mirror images (a line seeded on the centreline isn't doubled),
// resampled to STEP px on screen and each piece tested against the sink (seen). In sight: a rim in the ink color under
// each (so the slow, dark end of the ramp reads on a dark page and the pale end on a light one), a gap in the page's
// color (so the line reads over any temperature on the sink), the line in its speed's color, and a chevron every so
// often along it. Behind the sink (most of the air through the gaps, from any but the top view): seen through it,
// thinner and fainter, in its speed's color over a faint rim in the page's color, so the flow through the fins reads
// across them unbroken.
const STEP = 2.5;
function cfdLines(ctx, P, m, flow, C, seen) {
  const uMax = flow.uMax, lines = [], pickPts = [];
  for (const l of flow.lines3d) for (const sgn of Math.abs(l[0][1]) < 0.03 * m.W ? [1] : [1, -1]) {
    const out = [];
    let prev = null;
    for (const [x, y, z, s] of l) {
      const q = P([x, m.W / 2 + sgn * y, m.tb + z]), cur = [q[0], q[1], q[2], s, x, z];
      if (prev) {
        const k = Math.ceil(Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) / STEP);
        for (let n = 1; n < k; n++) out.push(prev.map((v, j) => v + (n / k) * (cur[j] - v)));
      }
      out.push(cur);
      prev = cur;
    }
    for (const q of out) q.push(seen(q));
    lines.push(out);
  }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  // a piece is in sight when both its ends are
  const path = (want) => {
    ctx.beginPath();
    for (const l of lines) {
      let on = false;
      for (let n = 1; n < l.length; n++) {
        if ((l[n - 1][6] && l[n][6]) !== want) { on = false; continue; }
        if (!on) ctx.moveTo(l[n - 1][0], l[n - 1][1]);
        ctx.lineTo(l[n][0], l[n][1]);
        on = true;
      }
    }
  };
  // behind the sink, seen through it: thinner, in the speed's color over a faint rim, so the air through the gaps runs
  // unbroken from the inlet to the outlet across the fins
  path(false);
  ctx.globalAlpha = 0.5; ctx.strokeStyle = C.bg; ctx.lineWidth = 3.4; ctx.stroke();
  ctx.globalAlpha = 0.85; ctx.lineWidth = 1.5;
  for (const [col, sg] of bin(lines, false, uMax)) {
    ctx.beginPath();
    for (let n = 0; n < sg.length; n += 2) { ctx.moveTo(sg[n][0], sg[n][1]); ctx.lineTo(sg[n + 1][0], sg[n + 1][1]); }
    ctx.strokeStyle = col; ctx.stroke();
  }
  ctx.globalAlpha = 1;
  path(true);
  ctx.globalAlpha = 0.22; ctx.strokeStyle = C.ink; ctx.lineWidth = 5; ctx.stroke();
  ctx.globalAlpha = 1; ctx.strokeStyle = C.bg; ctx.lineWidth = 3.5; ctx.stroke();
  ctx.lineWidth = 2;
  for (const [col, sg] of bin(lines, true, uMax)) {
    ctx.beginPath();
    for (let n = 0; n < sg.length; n += 2) { ctx.moveTo(sg[n][0], sg[n][1]); ctx.lineTo(sg[n + 1][0], sg[n + 1][1]); }
    ctx.strokeStyle = col; ctx.stroke();
  }
  // chevrons: one every 170 px along each line where it is in sight, offset line by line so they don't fall in columns
  lines.forEach((l, li) => {
    let run = 170 - ((li * 61) % 170);
    for (let n = 1; n < l.length; n++) {
      const [ax, ay] = l[n - 1], [bx, by] = l[n], d = Math.hypot(bx - ax, by - ay);
      run += d;
      if (run < 170 || d < 1e-6 || !(l[n - 1][6] && l[n][6])) continue;
      run = 0;
      const ux = (bx - ax) / d, uy = (by - ay) / d;
      ctx.beginPath(); ctx.moveTo(bx + ux * 4, by + uy * 4); ctx.lineTo(bx - ux * 2.5 - uy * 3, by - uy * 2.5 + ux * 3); ctx.lineTo(bx - ux * 2.5 + uy * 3, by - uy * 2.5 - ux * 3); ctx.closePath();
      ctx.fillStyle = speedCss(l[n][3], 0, uMax); ctx.strokeStyle = C.ink; ctx.lineWidth = 1; ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1; ctx.fill();
    }
  });
  for (const l of lines) for (const q of l) if (q[6]) pickPts.push({ px: q[0], py: q[1], s: q[3], x: q[4], z: q[5] });
  return pickPts;
}

// The lines' pieces in sight (seen true) or behind the sink, gathered by their speed's color so each color is one
// stroke: Map color → [a, b, a, b, …].
function bin(lines, seen, uMax) {
  const bins = new Map();
  for (const l of lines) for (let n = 1; n < l.length; n++) {
    if (!!(l[n - 1][6] && l[n][6]) !== seen) continue;
    const col = speedCss((l[n - 1][3] + l[n][3]) / 2, 0, uMax);
    if (!bins.has(col)) bins.set(col, []);
    bins.get(col).push(l[n - 1], l[n]);
  }
  return bins;
}

// Three arrows in front of the inlet, level with the fin tips so they don't cross the sink seen from above, pointing
// along the flow, and the word "Flow".
function flowArrows(ctx, P, m, C, sc) {
  const z = m.tb + m.H, x0 = -m.L * ARROW, x1 = -m.L * 0.03;
  ctx.strokeStyle = C['ink-2']; ctx.fillStyle = C['ink-2']; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
  for (const y of [m.W * 0.2, m.W * 0.5, m.W * 0.8]) {
    const a = P([x0, y, z]), b = P([x1, y, z]), ang = Math.atan2(b[1] - a[1], b[0] - a[0]), hl = Math.max(5, Math.min(9, sc * 2));
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(b[0], b[1]);
    ctx.lineTo(b[0] - hl * Math.cos(ang - 0.45), b[1] - hl * Math.sin(ang - 0.45));
    ctx.lineTo(b[0] - hl * Math.cos(ang + 0.45), b[1] - hl * Math.sin(ang + 0.45));
    ctx.closePath(); ctx.fill();
  }
  // the word beside the first arrow's tail: before it, or after it where the window's edge is too near
  const t = P([x0, m.W * 0.2, z]);
  ctx.font = font(C, 'small', 500); ctx.textBaseline = 'middle';
  const before = t[0] - 8 - ctx.measureText('Flow').width >= 4;
  ctx.textAlign = before ? 'right' : 'left'; ctx.fillText('Flow', t[0] + (before ? -8 : 8), t[1]);
}

// The patch under canvas point (x, y): the front-most drawn polygon that holds it.
export function patchAt(drawn, x, y) {
  for (const it of drawn) {
    const p = it.pts; let inside = false;
    if (p.length < 3) continue;
    for (let a = 0, b = p.length - 1; a < p.length; b = a++) {
      if ((p[a][1] > y) !== (p[b][1] > y) && x < ((p[b][0] - p[a][0]) * (y - p[a][1])) / (p[b][1] - p[a][1]) + p[a][0]) inside = !inside;
    }
    if (inside) return it.k;
  }
  return null;
}
