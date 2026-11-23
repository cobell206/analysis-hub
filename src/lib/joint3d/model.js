// The fastened joint as three.js objects, to scale in mm, for the fasteners view (lib/joint3d/viewport.js).
// Scene axes: y up the bolt or pin from under the head, x the way the transverse load pulls the last part, z toward the
// default camera; the joint's own axes (x, y across, z along the fastener) are ductToWorld of these, as in the CFD view.
// The parts are cut away by the quarter x > 0, z > 0 so the hole, the thread and the pressure cone show on two section
// faces; the fastener stays whole, as drawings leave fasteners unsectioned. Every check has a place: objects that light
// up when its row is picked, and the parts to see through to reach them.
import {
  BoxGeometry, BufferGeometry, CanvasTexture, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide,
  EdgesGeometry, ExtrudeGeometry, Float32BufferAttribute, Group, LatheGeometry, LineBasicMaterial, LineSegments, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, Path, PlaneGeometry, RingGeometry, Shape, ShapeGeometry, SRGBColorSpace,
  Vector2, Vector3,
} from 'three';
import { partNames } from '../joint/design.js';

const TAN30 = Math.tan(Math.PI / 6);
const V = (x, y, z) => new Vector3(x, y, z);

// ---- colours: the tokens, read by the view (features/joint/JointView.jsx) ----
// colors: { steel, body, edge, hatch, cone, cut (0..1: how far a section face is lifted toward white), ink, surface,
// load, tones: [plate 1, plate 2], tapped }

// A section face: the part's colour lifted, hatched at 45°, with the pressure cone's region (r0 to cone(y)) lightened
// and its edge dashed. r runs along the face from r0 to r1, y down it from yTop to yBot (mm). 24 px per mm, fewer on a
// face so big that its canvas would pass MAX_FACE px a side.
const MAX_FACE = 2048;
export function canvasSection(colors, { r0, r1, yTop, yBot, tone, cone, flip }) {
  if (typeof document === 'undefined') return null;
  const S = Math.min(24, MAX_FACE / Math.max(r1 - r0, yTop - yBot, 1e-9)), w = Math.max(2, Math.round((r1 - r0) * S)), h = Math.max(2, Math.round((yTop - yBot) * S));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d'), X = (r) => (flip ? r1 - r : r - r0) * S, Y = (y) => (yTop - y) * S;
  g.fillStyle = `#${new Color(tone).lerp(new Color('#ffffff'), colors.cut).getHexString()}`;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = colors.hatch; g.lineWidth = 2.4;
  g.beginPath();
  for (let k = -h; k < w + h; k += 1.6 * S) { g.moveTo(k, h); g.lineTo(k + h, 0); }
  g.stroke();
  const pts = [];
  if (cone) for (let i = 0; i <= 80; i++) { const y = yTop - (yTop - yBot) * i / 80, r = cone(y); if (r !== null) pts.push([r, y]); }
  if (pts.length > 1) {
    g.fillStyle = colors.cone;
    g.beginPath(); g.moveTo(X(r0), Y(pts[0][1]));
    for (const [r, y] of pts) g.lineTo(X(Math.max(r, r0)), Y(y));
    g.lineTo(X(r0), Y(pts.at(-1)[1])); g.closePath(); g.fill();
    g.setLineDash([0.8 * S, 0.5 * S]); g.strokeStyle = colors.ink; g.lineWidth = 3.2;
    g.beginPath(); pts.forEach(([r, y], i) => (i ? g.lineTo(X(r), Y(y)) : g.moveTo(X(r), Y(y)))); g.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// ---- what a model collects as it is built ----
function collector(colors, texture) {
  const model = { object: new Group(), parts: [], places: {}, anchors: {}, dims: [], colors };
  const material = (part, m) => { part.materials.push({ material: m, color: m.color.clone(), opacity: m.opacity }); return m; };
  const lit = () => new MeshBasicMaterial({ color: colors.ink, side: DoubleSide, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return {
    model, texture,
    part(id, kind, bottom, top) {
      const p = { id, kind, bottom, top, object: new Group(), materials: [] };
      model.parts.push(p); model.object.add(p.object);
      return p;
    },
    // tint: the load's colour for a fastener marked as the most loaded
    steel: (part, tint) => material(part, tint
      ? new MeshStandardMaterial({ color: new Color(colors.steel).lerp(new Color(tint), 0.75), metalness: 0.5, roughness: 0.4 })
      : new MeshStandardMaterial({ color: colors.steel, metalness: 0.92, roughness: 0.3 })),
    body: (part, tone) => material(part, new MeshStandardMaterial({ color: new Color(colors.body).lerp(new Color(tone), 0.28), metalness: 0.45, roughness: 0.42 })),
    flat: (part, map) => material(part, new MeshBasicMaterial({ map, color: map ? 0xffffff : colors.body, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })),
    edges: (part, geometry) => new LineSegments(new EdgesGeometry(geometry, 25), material(part, new LineBasicMaterial({ color: colors.edge, transparent: true, opacity: 0.55 }))),
    // a check's place: lit geometry, hidden until its row is picked, and the parts to see through
    place(id, geometries, ghost = []) {
      const group = new Group(), m = lit();
      for (const g of geometries) { const mesh = new Mesh(g, m); mesh.renderOrder = 10; group.add(mesh); }
      group.visible = false;
      model.object.add(group);
      (model.places[id] ??= { objects: [], ghost: new Set() }).objects.push(group);
      for (const g of ghost) model.places[id].ghost.add(g);
    },
    anchor(id, point, toward = null) { model.anchors[id] = { point, toward }; },
    // a dimension from `from` to `to`, set off `offset` px along the scene's +z; face on to z, beside the points `near`
    dim(id, from, to, offset, near) { model.dims.push({ id, from, to, offset, near }); },
  };
}

const shadowed = (mesh) => { mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

// ---- shapes ----
// A hex head's or nut's width across flats (mm) for thread d and bearing face dw: the bolt, its nut and the pattern's
// heads, and the pattern's drawing (features/joint/PatternDrawing.jsx) that labels them.
export const headWidth = (d, dw) => Math.max(1.6 * d, 1.07 * dw);

// A hex prism across flats s and height h, its 30° chamfer at the top, the bottom or both: six faces and two caps.
export function hexGeometries(s, h, { top = true, bottom = false } = {}) {
  const R = s / Math.sqrt(3), rc = 0.95 * s / 2, k = 1 / TAN30, hc = Math.min(h / 2, (R - rc) / k + 0.08);
  const ys = [];
  const run = (a, b, n) => { for (let i = 0; i < n; i++) ys.push(a + (b - a) * i / n); };
  run(0, hc, 10); run(hc, h - hc, 2); run(h - hc, h, 10); ys.push(h);
  const out = [], NU = 32, cols = NU + 1;
  for (let f = 0; f < 6; f++) {
    const a0 = f * Math.PI / 3 + Math.PI / 6, a1 = a0 + Math.PI / 3, pos = [], idx = [];
    for (const y of ys) for (let i = 0; i <= NU; i++) {
      const u = i / NU;
      let x = R * (Math.cos(a0) + (Math.cos(a1) - Math.cos(a0)) * u), z = R * (Math.sin(a0) + (Math.sin(a1) - Math.sin(a0)) * u);
      const rmax = Math.min(top ? rc + (h - y) * k : Infinity, bottom ? rc + y * k : Infinity), r = Math.hypot(x, z);
      if (r > rmax) { x *= rmax / r; z *= rmax / r; }
      pos.push(x, y, z);
    }
    for (let j = 0; j < ys.length - 1; j++) for (let i = 0; i < NU; i++) {
      const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    out.push(g);
  }
  const capTop = top ? new CircleGeometry(rc, 64) : new CircleGeometry(R, 6, Math.PI / 6);
  capTop.rotateX(-Math.PI / 2); capTop.translate(0, h, 0);
  const capBot = bottom ? new CircleGeometry(rc, 64) : new CircleGeometry(R, 6, Math.PI / 6);
  capBot.rotateX(Math.PI / 2);
  out.push(capTop, capBot);
  return out;
}

// A right-hand thread of a trapezoid profile from yTop down to yTip, chamfered 45° at the tip; rMin its root radius.
export function threadGeometry(d, P, yTop, yTip) {
  const H = 0.54 * P, rMin = d / 2 - H, NT = 120, NY = Math.max(2, Math.ceil((yTop - yTip) / (P / 14))), cols = NT + 1;
  const pos = [], idx = [];
  for (let j = 0; j <= NY; j++) {
    const y = yTop - (yTop - yTip) * j / NY;
    for (let i = 0; i <= NT; i++) {
      const th = 2 * Math.PI * i / NT;
      let u = y / P + i / NT;
      u -= Math.floor(u);
      const f = u < 0.1 ? 0 : u < 0.5 ? (u - 0.1) / 0.4 : u < 0.6 ? 1 : 1 - (u - 0.6) / 0.4;
      const r = Math.min(rMin + H * f, rMin + 0.3 + (y - yTip));
      pos.push(r * Math.cos(th), y, r * Math.sin(th));
    }
  }
  for (let j = 0; j < NY; j++) for (let i = 0; i < NT; i++) {
    const a = j * cols + i, b = a + 1, c = a + cols, e = c + 1;
    idx.push(a, b, c, b, e, c);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geometry: g, rMin };
}

// A plate's outline in plan, x from xa to xb and z from -zw to zw (shape y = -z), a hole of radius rh at the axis;
// cut: the quarter x > 0, z > 0 taken away.
export function plateShape({ xa, xb, zw, rh, cut = true, rr = 2.5 }) {
  const s = new Shape();
  if (cut) {
    s.moveTo(xa + rr, -zw);
    s.lineTo(0, -zw);
    s.lineTo(0, -rh);
    if (rh > 0) s.absarc(0, 0, rh, -Math.PI / 2, 0, true);
    s.lineTo(xb, 0);
  } else {
    s.moveTo(xa + rr, -zw);
    s.lineTo(xb - rr, -zw);
    s.absarc(xb - rr, -zw + rr, rr, -Math.PI / 2, 0, false);
  }
  s.lineTo(xb, zw - rr);
  s.absarc(xb - rr, zw - rr, rr, 0, Math.PI / 2, false);
  s.lineTo(xa + rr, zw);
  s.absarc(xa + rr, zw - rr, rr, Math.PI / 2, Math.PI, false);
  s.lineTo(xa, -zw + rr);
  s.absarc(xa + rr, -zw + rr, rr, Math.PI, 1.5 * Math.PI, false);
  if (!cut && rh > 0) s.holes.push(new Path().absarc(0, 0, rh, 0, 2 * Math.PI, true));
  return s;
}

// A plate as a part: its body, edges, and (cut) its two section faces.
function plate(c, part, { xa, xb, zw, rh, yb, t, tone, cone, cut = true }) {
  const geometry = new ExtrudeGeometry(plateShape({ xa, xb, zw, rh, cut }), { depth: t, bevelEnabled: false, curveSegments: 48 });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, yb, 0);
  part.object.add(shadowed(new Mesh(geometry, c.body(part, tone))), c.edges(part, geometry));
  if (!cut) return;
  const faceA = new PlaneGeometry(xb - rh, t);
  faceA.translate((rh + xb) / 2, yb + t / 2, 0.01);
  const faceB = new PlaneGeometry(zw - rh, t);
  faceB.rotateY(Math.PI / 2);
  faceB.translate(0.01, yb + t / 2, (rh + zw) / 2);
  part.object.add(new Mesh(faceA, c.flat(part, c.texture(c.model.colors, { r0: rh, r1: xb, yTop: yb + t, yBot: yb, tone, cone }))));
  part.object.add(new Mesh(faceB, c.flat(part, c.texture(c.model.colors, { r0: rh, r1: zw, yTop: yb + t, yBot: yb, tone, cone, flip: true }))));
}

// A load: an arrow from `from` along `dir` (unit) of length len, its label at the tip.
function load(c, id, from, dir, len, size) {
  const part = c.part(id, 'load', -Infinity, Infinity), head = 0.17 * size, m = new MeshStandardMaterial({
    color: c.model.colors.load, emissive: c.model.colors.load, emissiveIntensity: 0.55, roughness: 0.45, metalness: 0 });
  part.materials.push({ material: m, color: m.color.clone(), opacity: 1 });
  const shaft = new CylinderGeometry(0.024 * size, 0.024 * size, len - head, 20);
  shaft.translate(0, (len - head) / 2, 0);
  const tip = new ConeGeometry(0.066 * size, head, 32);
  tip.translate(0, len - head / 2, 0);
  const arrow = new Group();
  arrow.add(new Mesh(shaft, m), new Mesh(tip, m));
  arrow.position.copy(from);
  arrow.quaternion.setFromUnitVectors(V(0, 1, 0), dir);
  part.object.add(arrow);
  c.anchor(id, from.clone().addScaledVector(dir, len), dir.clone());
}

// A ring in the y plane from r0 to r1, without the cut quarter.
function ring(r0, r1, y, up = true) {
  // facing up, the ring's angle runs toward -z, so the cut quarter is its last; facing down, toward +z: its first
  const g = new RingGeometry(r0, r1, 72, 1, up ? 0 : Math.PI / 2, 1.5 * Math.PI);
  g.rotateX(up ? -Math.PI / 2 : Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

function band(r, y0, y1) {
  const g = new CylinderGeometry(r, r, Math.abs(y1 - y0), 72, 1, true);
  g.translate(0, (y0 + y1) / 2, 0);
  return g;
}

// ---- a bolted joint ----
export function boltModel(design, result, colors, { texture = canvasSection } = {}) {
  const c = collector(colors, texture), b = design.bolt, r = result, g = r.geometry, d = r.thread.d, P = r.thread.P;
  const L = b.length, tapped = b.fastening === 'tapped', members = b.members, n = members.length;
  const s = headWidth(d, g.dw), k = 0.64 * d, mNut = 0.84 * d, shank = Math.min(g.shank, L);
  const grip = g.grip, cone = (y) => (y > 1e-6 || y < -grip - 1e-6 ? null : g.dw / 2 + TAN30 * Math.min(-y, grip + y));
  const a = Math.max(g.dw / 2 + TAN30 * grip / 2 + 0.6 * d, g.dw / 2 + 2.6 * d), thread = threadGeometry(d, P, -shank, -L);

  // the plates, from under the head down
  const plates = [];
  let top = 0;
  members.forEach((m, i) => {
    const threaded = tapped && i === n - 1, yb = top - m.t, xa = -a * (i === 0 ? 1.75 : 1), xb = a * (i === n - 1 ? 1.75 : 1);
    const part = c.part(`plate${i}`, 'part', yb, top);
    plate(c, part, { xa, xb, zw: a, rh: threaded ? thread.rMin + 0.03 : g.dh / 2, yb, t: m.t, tone: threaded ? colors.tapped : colors.tones[i % 2], cone });
    plates.push({ part, xa, xb, yb, top, t: m.t, rh: threaded ? thread.rMin : g.dh / 2 });
    // on its front face, the last on its cut face: clear of the dimensions at the corner between them
    c.anchor(`plate${i}`, i === n - 1 ? V(0.62 * xb, yb + m.t / 2, 0.02) : V(0.7 * xa, yb + m.t / 2, a));
    top = yb;
  });

  // the bolt, whole: head, shank, thread; the nut
  const bolt = c.part('bolt', 'fastener', -L, k), steel = c.steel(bolt);
  const head = new Group();
  for (const geo of hexGeometries(s, k, { top: true })) head.add(shadowed(new Mesh(geo, steel)));
  bolt.object.add(head);
  if (shank > 0) { const sh = band(d / 2, 0, -shank); bolt.object.add(shadowed(new Mesh(sh, steel))); }
  bolt.object.add(shadowed(new Mesh(thread.geometry, steel)));
  const tip = new CircleGeometry(thread.rMin + 0.3, 48);
  tip.rotateX(Math.PI / 2); tip.translate(0, -L, 0);
  bolt.object.add(new Mesh(tip, steel));
  if (!tapped) {
    const nut = c.part('nut', 'fastener', -g.clamped - mNut, -g.clamped), ns = c.steel(nut), group = new Group();
    for (const geo of hexGeometries(s, mNut, { top: true, bottom: true })) group.add(shadowed(new Mesh(geo, ns)));
    group.position.y = -g.clamped - mNut;
    nut.object.add(group);
  }
  c.anchor('head', V(0, k, 0), V(0, 1, 0));

  // the loads on one bolt: the axial load pulls the first plate up and the last down, the transverse load the first
  // plate one way and the last the other
  const first = plates[0], last = plates.at(-1), arrow = 0.75 * a, Pax = r.load.axial, Vsh = r.load.shear;
  if (Pax > 0) {
    load(c, 'axialUp', V(-1.375 * a, 0.4, 0.125 * a), V(0, 1, 0), arrow, a);
    load(c, 'axialDown', V(1.44 * a, last.yb - 0.4, -0.31 * a), V(0, -1, 0), arrow, a);
  }
  if (Vsh > 0) {
    load(c, 'shearLeft', V(first.xa - 0.5, first.yb + first.t / 2, 0), V(-1, 0, 0), arrow, a);
    load(c, 'shearRight', V(last.xb + 0.5, last.yb + last.t / 2, -a / 2), V(1, 0, 0), arrow, a);
  }

  // dimensions, along the edge where the front faces meet the section
  const beside = s / Math.sqrt(3) + 0.25 * d;
  c.dim('grip', V(0, 0, a), V(0, -grip, a), 18, [V(beside, 0, 0), V(beside, -grip, 0)]);
  if (tapped) c.dim('engagement', V(0, -g.clamped, a), V(0, -g.clamped - g.engagement, a), 40, [V(beside + 0.6 * d, -g.clamped, 0), V(beside + 0.6 * d, -g.clamped - g.engagement, 0)]);

  // where each check acts
  const interfaces = plates.slice(0, -1).map((p) => p.yb), above = (y) => plates.filter((p) => p.yb >= y - 1e-6).map((p) => p.part.id);
  const lowest = Math.min(...interfaces);
  for (const id of ['tightening', 'tension', 'overload']) c.place(id, [thread.geometry]);
  c.place('separation', interfaces.map((y) => ring(Math.max(plates[0].rh, g.dh / 2), Math.max(cone(y) ?? 0, g.dh / 2 + 0.5), y + 0.03)), above(lowest));
  c.place('slip', interfaces.map((y, i) => {
    const p = plates[i], q = plates[i + 1], face = new ShapeGeometry(plateShape({ xa: Math.max(p.xa, q.xa), xb: Math.min(p.xb, q.xb), zw: a, rh: Math.max(p.rh, q.rh) }), 24);
    face.rotateX(-Math.PI / 2); face.translate(0, y + 0.03, 0);
    return face;
  }), above(lowest));
  c.place('shear', g.planes.map(({ z }) => band(d / 2 + 0.25, -z - 0.3, -z + 0.3)).concat(g.planes.map(({ z }) => ring(0, d / 2 + 0.25, -z))),
    above(Math.min(...g.planes.map(({ z }) => -z))));
  const bearing = [ring(g.dh / 2, g.dw / 2, 0.06), band(g.dw / 2 + 0.05, 0, 0.7)];
  if (!tapped) bearing.push(ring(g.dh / 2, g.dw / 2, -g.clamped - 0.06, false), band(g.dw / 2 + 0.05, -g.clamped, -g.clamped - 0.7));
  c.place('bearing', bearing);
  if (tapped) c.place('strip', [threadGeometry(d, P, -g.clamped, -g.clamped - g.engagement).geometry], plates.slice(0, -1).map((p) => p.part.id));

  c.model.size = a;
  return c.model;
}

// ---- a pinned joint ----
export function pinModel(design, result, colors, { texture = canvasSection } = {}) {
  const c = collector(colors, texture), p = design.pin, r = result, d = p.d, rh = r.pin.hole / 2, double = p.shear === 'double';
  const gap = p.gap, ti = p.inner.t, to = p.outer.t, names = partNames(p);
  const w = Math.max(p.inner.w, p.outer.w), Li = Math.max(2.2 * w, p.inner.e + 2 * d), Lo = Math.max(1.75 * w, p.outer.e + 2 * d);
  // the stack along the pin, from the top: [part, its bottom, its thickness]
  const stack = double ? [['outer', ti / 2 + gap, to], ['inner', -ti / 2, ti], ['outer', -ti / 2 - gap - to, to]]
    : [['inner', gap / 2, ti], ['outer', -gap / 2 - to, to]];
  const parts = stack.map(([k, yb, t], i) => {
    const q = p[k], part = c.part(`${k}${i}`, 'part', yb, yb + t);
    // the inner part's end is at -e, its load comes in from +x; the outer part's end is at +e
    const xa = k === 'inner' ? -q.e : -Lo, xb = k === 'inner' ? Li : q.e;
    plate(c, part, { xa, xb, zw: q.w / 2, rh, yb, t, tone: k === 'inner' ? colors.tones[0] : colors.tones[1] });
    return { k, part, yb, t, q, xa, xb };
  });
  const top = stack[0][1] + stack[0][2], bottom = stack.at(-1)[1], over = 0.45 * d;
  if (double) {
    const yoke = c.part('yoke', 'part', bottom, top), geo = new BoxGeometry(0.47 * w, top - bottom, p.outer.w);
    geo.translate(-Lo - 0.235 * w, (top + bottom) / 2, 0);
    yoke.object.add(shadowed(new Mesh(geo, c.body(yoke, colors.tones[1]))), c.edges(yoke, geo));
  }
  // the pin, whole: solid with chamfered ends, or a slotted spring pin
  const pin = c.part('pin', 'fastener', bottom - over, top + over), steel = c.steel(pin);
  if (r.pin.spring) {
    const s = new Shape(), ro = d / 2, ri = 0.8 * d / 2, slot = 0.18;
    s.absarc(0, 0, ro, slot, 2 * Math.PI - slot, false);
    s.absarc(0, 0, ri, 2 * Math.PI - slot * 1.25, slot * 1.25, true);
    const geo = new ExtrudeGeometry(s, { depth: top - bottom + 2 * over, bevelEnabled: false, curveSegments: 48 });
    geo.rotateX(-Math.PI / 2); geo.translate(0, bottom - over, 0);
    pin.object.add(shadowed(new Mesh(geo, steel)));
  } else {
    const ch = Math.min(0.07 * d, over / 2), y0 = bottom - over, y1 = top + over;
    const prof = [[0, y0], [d / 2 - ch, y0], [d / 2, y0 + ch], [d / 2, y1 - ch], [d / 2 - ch, y1], [0, y1]].map(([x, y]) => new Vector2(x, y));
    pin.object.add(shadowed(new Mesh(new LatheGeometry(prof, 72), steel)));
  }
  c.anchor('pin', V(0, top + over, 0), V(0, 1, 0));

  // the planes the pin is sheared at: the middle of each gap, always marked
  const planes = parts.slice(1).map(({ yb, t }, i) => (parts[i].yb + yb + t) / 2);
  const marks = c.part('planes', 'mark', Math.min(...planes), Math.max(...planes)), mark = new MeshBasicMaterial({
    color: colors.ink, transparent: true, opacity: 0.45, side: DoubleSide, toneMapped: false });
  marks.materials.push({ material: mark, color: mark.color.clone(), opacity: 0.45 });
  for (const y of planes) { const g = new RingGeometry(d / 2 + 0.05, d / 2 + 0.85 * d / 2, 72); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); marks.object.add(new Mesh(g, mark)); }

  // the loads: the inner part pulled toward +x, the outer (by its yoke in a clevis) toward -x
  const F = r.load, inner = parts.find((q) => q.k === 'inner'), outer = parts.find((q) => q.k === 'outer'), len = 0.8 * w;
  if (F > 0) {
    load(c, 'pullRight', V(Li + 0.5, inner.yb + inner.t / 2, -p.inner.w / 4), V(1, 0, 0), len, w);
    load(c, 'pullLeft', double ? V(-Lo - 0.47 * w - 0.5, (top + bottom) / 2, 0) : V(-Lo - 0.5, outer.yb + outer.t / 2, 0), V(-1, 0, 0), len, w);
  }
  c.anchor('inner', V(0.55 * Li, inner.yb + inner.t / 2, 0));
  c.anchor('outer', V(-0.6 * Lo, outer.yb + outer.t / 2, outer.q.w / 2));

  // where each check acts
  const above = (y) => parts.filter((q) => q.yb >= y - 1e-6).map((q) => q.part.id);
  c.place('pinShear', planes.map((y) => { const g = new CircleGeometry(d / 2 + 0.3, 64); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; })
    .concat(planes.map((y) => band(d / 2 + 0.3, y - 0.25, y + 0.25))), above(Math.min(...planes)));
  if (r.moment !== null) c.place('pinBending', [band(d / 2 + 0.05, inner.yb, inner.yb + inner.t)], above(inner.yb));
  const phi = 55 * d / (2 * rh) * Math.PI / 180, py = rh * Math.sin(phi), px = rh * Math.cos(phi);
  for (const k of ['inner', 'outer']) {
    const key = k === 'inner' ? 'Inner' : 'Outer', mine = parts.filter((q) => q.k === k), low = Math.min(...mine.map((q) => q.yb));
    const ghost = above(low), sign = k === 'inner' ? -1 : 1;
    // bearing: the half of the hole the pin pushes on, on the side toward the part's end
    c.place(`bearing${key}`, mine.map((q) => {
      const g = new CylinderGeometry(rh + 0.03, rh + 0.03, q.t, 48, 1, true, k === 'inner' ? Math.PI : 0, Math.PI);
      g.translate(0, q.yb + q.t / 2, 0);
      return g;
    }), ghost);
    // tension: the section left beside the hole, across the part's width
    c.place(`tension${key}`, mine.flatMap((q) => [1, -1].map((side) => {
      const g = new PlaneGeometry(q.q.w / 2 - rh, q.t);
      g.rotateY(Math.PI / 2);
      g.translate(0, q.yb + q.t / 2, side * (rh + q.q.w / 2) / 2);
      return g;
    })), ghost);
    // tear-out: the two planes from the hole to the end
    c.place(`tearout${key}`, mine.flatMap((q) => [1, -1].map((side) => {
      const g = new PlaneGeometry(q.q.e - px, q.t);
      g.translate(sign * (px + q.q.e) / 2, q.yb + q.t / 2, side * py);
      return g;
    })), ghost);
  }
  c.model.size = w;
  c.model.names = names;
  return c.model;
}

// ---- a bolt pattern in plan: the plates and each bolt's head, the most loaded marked ----
// The plates' boxes in plan (mm): the upper round the bolts and the point the loads act at, the lower a little wider,
// round the bolts alone. The pattern's drawing (features/joint/PatternDrawing.jsx) fits its view to them.
export function patternPlates(design, result) {
  const d = result.thread.d, pt = design.bolt.pattern, bolts = result.pattern?.bolts ?? [], pad = 2.6 * d;
  const xs = bolts.map((q) => q.x), ys = bolts.map((q) => q.y);
  const box = (extra, p) => ({ x0: Math.min(...xs, ...extra.map((e) => e[0])) - p, x1: Math.max(...xs, ...extra.map((e) => e[0])) + p,
    y0: Math.min(...ys, ...extra.map((e) => e[1])) - p, y1: Math.max(...ys, ...extra.map((e) => e[1])) + p });
  return { upper: box([[pt.x, pt.y]], pad), lower: box([], 1.6 * pad) };
}

// Plan (x, y) is scene (x, -z); the camera looks down y. Seen from above, only the first plate and the rim of the
// second show: any plate further down has the second's box and lies hidden under it, so the plan draws two. The second
// takes its colour in the joint's view: the tapped plate's when it is the tapped one.
export function patternModel(design, result, colors) {
  const c = collector(colors, () => null), b = design.bolt, r = result, d = r.thread.d, bolts = r.pattern?.bolts ?? [];
  const s = headWidth(d, r.geometry.dw), k = 0.64 * d, [m0, m1] = b.members;
  const { upper, lower } = patternPlates(design, result), tapped = b.fastening === 'tapped' && b.members.length === 2;
  for (const [i, f, tone, yb, t] of [[0, upper, colors.tones[0], -m0.t, m0.t], [1, lower, tapped ? colors.tapped : colors.tones[1], -m0.t - m1.t, m1.t]]) {
    const part = c.part(`plate${i}`, 'part', yb, yb + t), cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
    const geo = new ExtrudeGeometry(plateShape({ xa: f.x0 - cx, xb: f.x1 - cx, zw: (f.y1 - f.y0) / 2, rh: 0, cut: false, rr: 3 }), { depth: t, bevelEnabled: false, curveSegments: 12 });
    geo.rotateX(-Math.PI / 2);
    geo.translate(cx, yb, -cy);
    part.object.add(shadowed(new Mesh(geo, c.body(part, tone))), c.edges(part, geo));
  }
  bolts.forEach((q, i) => {
    const worst = i + 1 === r.pattern.worst.shearAt && r.load.shear > 0 || i + 1 === r.pattern.worst.axialAt && r.load.axial > 0;
    const part = c.part(`bolt${i}`, 'fastener', 0, k), m = c.steel(part, worst ? colors.load : null);
    const head = new Group();
    for (const geo of hexGeometries(s, k, { top: true })) head.add(shadowed(new Mesh(geo, m)));
    head.position.set(q.x, 0, -q.y);
    part.object.add(head);
  });
  c.model.size = Math.max(upper.x1 - upper.x0, upper.y1 - upper.y0) / 2;
  return c.model;
}

export function jointModel(design, result, colors, options) {
  return design.kind === 'pin' ? pinModel(design, result, colors, options) : boltModel(design, result, colors, options);
}

// Every check the solver writes, and so every row that has a place to light.
export const PLACES = Object.freeze({
  bolt: ['tightening', 'tension', 'overload', 'separation', 'slip', 'shear', 'bearing', 'strip'],
  pin: ['pinShear', 'pinBending', 'bearingInner', 'tensionInner', 'tearoutInner', 'bearingOuter', 'tensionOuter', 'tearoutOuter'],
});

