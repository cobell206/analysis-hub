// The fasteners view: a joint model (lib/joint3d/model.js) drawn with three.js on demand. The camera is orthographic,
// so every view is to scale and the y axis's view is a true half section. Orbit and zoom work as in the CFD view,
// the axis gizmo is the CFD view's, and the labels and dimensions are HTML over the canvas, placed from the model's
// anchors every frame. interactive: false is a fixed plan with no controls (the bolt pattern).
import {
  Box3, Color, DirectionalLight, Mesh, NeutralToneMapping, OrthographicCamera, PCFShadowMap, PlaneGeometry,
  PMREMGenerator, Scene, ShadowMaterial, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ViewOrbitControls } from '../view3d/controls.js';
import { createGizmo } from '../view3d/gizmo.js';
import { ductToWorld } from '../view3d/math.js';

// where the camera sits for each view, from the joint's centre (scene axes: y up the fastener, z toward the default
// camera). The gizmo's x, y and z buttons ask for front, side and top; side is the half section.
const VIEWS = {
  iso: new Vector3(0.95, 0.78, 1.25).normalize(), front: new Vector3(1, 0.0001, 0), side: new Vector3(0, 0.0001, 1),
  top: new Vector3(0, 1, 0.0001).normalize(),
};
const UP = new Vector3(0, 1, 0);
// room around the drawing: the title over its top left, the gizmo over its top right, labels past its edges
const PAD = { top: 56, right: 28, bottom: 28, left: 28 };
const ease = (p) => p * p * (3 - 2 * p);

function samplePoints(object) {
  const points = [];
  object.updateMatrixWorld(true);
  object.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    for (let p = o.parent; p; p = p.parent) if (!p.visible) return;
    const pos = o.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 600));
    for (let i = 0; i < pos.count; i += step) points.push(new Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
  });
  return points;
}

// The labels a model shows: each id with words to show and a place in the model, an anchor or a dimension. A load
// that goes to zero loses its anchor, and its label goes with it.
export function shownLabels(texts, model) {
  if (!model) return [];
  return Object.keys(texts ?? {}).filter((id) => texts[id] && (model.anchors[id] || model.dims.some((d) => d.id === id)));
}

// The key light rides with the camera, above and to the left of it, so every view is lit at the same angle. It aims
// at what the camera turns about: the controls' target, or a fixed plan's centre. It sits reach from there; returns the
// unit vector from there to the camera (scratch: read it before the next call).
const toCamera = new Vector3(), screenUp = new Vector3(), screenRight = new Vector3(), planCentre = new Vector3();
export function placeKeyLight(sun, camera, { controls, plan }, reach) {
  const target = controls ? controls.target : planCentre.set(plan?.cx ?? 0, 0, -(plan?.cy ?? 0));
  toCamera.copy(camera.position).sub(target).normalize();
  screenUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  screenRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  sun.position.copy(target).addScaledVector(toCamera, reach).addScaledVector(screenUp, 0.9 * reach).addScaledVector(screenRight, -0.6 * reach);
  sun.target.position.copy(target);
  return toCamera;
}

// A fixed plan's camera: straight down on plan (cx, cy), plan y up the screen, scale px per mm.
export function aimPlan(camera, { cx, cy, scale }) {
  camera.up.set(0, 0, -1);
  camera.position.set(cx, 1000, -cy);
  camera.near = 1; camera.far = 4000;
  camera.zoom = scale;
  camera.lookAt(cx, 0, -cy);
  camera.updateProjectionMatrix();
}

export function createJointViewport(container, { interactive = true } = {}) {
  const doc = container.ownerDocument, win = doc.defaultView, motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new win.AbortController(), signal = listeners.signal;
  const root = doc.createElement('div');
  root.className = 'view3d__root joint3d';
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = interactive ? 'view3d__canvas' : 'view3d__canvas joint3d__canvas--fixed';
  // a fixed plan sits under a drawing that describes it; the turning view is described by its owner (describe)
  if (interactive) canvas.setAttribute('role', 'img'); else canvas.setAttribute('aria-hidden', 'true');
  const dims = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  dims.setAttribute('class', 'joint3d__dims');
  dims.setAttribute('aria-hidden', 'true');
  const labels = doc.createElement('div');
  labels.className = 'joint3d__labels';
  root.append(canvas, dims, labels);
  container.append(root);

  const scene = new Scene(), camera = new OrthographicCamera(-1, 1, 1, -1, 1, 20000);
  const environment = new PMREMGenerator(renderer), room = new RoomEnvironment();
  scene.environment = environment.fromScene(room, 0.04).texture;
  room.dispose();
  environment.dispose();
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 12;
  sun.shadow.bias = -0.0004;
  const ground = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.36 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(sun, sun.target, ground);

  const controls = interactive ? new ViewOrbitControls(camera, canvas) : null;
  if (controls) {
    controls.enableDamping = !motion.matches;
    controls.dampingFactor = 0.11;
    controls.zoomToCursor = true;
    controls.addEventListener('start', () => { moved = true; tween = null; });
    controls.addEventListener('change', () => request());
  }
  const frameOfAxes = ductToWorld;
  const gizmo = interactive ? createGizmo(root, { view: (name) => view(name), signal }) : null;

  let model = null, points = [], bounds = new Box3(), width = 0, height = 0, raf = null, disposed = false;
  let roomLight = 0.8, groundShade = 0.36, direction = VIEWS.iso.clone(), moved = false, tween = null, plan = null, picked = null, texts = {}, sheet = new Color();
  const elements = new Map(), sizes = new Map();

  function request() { if (raf === null && !disposed && width && height) raf = win.requestAnimationFrame(frame); }

  // the zoom and target that fit the model in the view looking along dir
  function fitFor(dir) {
    const right = new Vector3().crossVectors(UP, dir).normalize(), up = new Vector3().crossVectors(dir, right);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of points) {
      const u = p.dot(right), v = p.dot(up);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    if (!points.length) return { zoom: 1, target: new Vector3() };
    const pad = interactive ? PAD : { top: 0, right: 0, bottom: 0, left: 0 };
    const aw = Math.max(40, width - pad.left - pad.right), ah = Math.max(40, height - pad.top - pad.bottom);
    const zoom = Math.min(aw / Math.max(u1 - u0, 1e-3), ah / Math.max(v1 - v0, 1e-3));
    const dx = pad.left + aw / 2 - width / 2, dy = pad.top + ah / 2 - height / 2;
    const target = right.clone().multiplyScalar((u0 + u1) / 2 - dx / zoom).addScaledVector(up, (v0 + v1) / 2 + dy / zoom);
    // keep the target on the model's centre plane along the view, so orbiting turns about the joint
    const centre = bounds.getCenter(new Vector3());
    target.addScaledVector(dir, centre.dot(dir) - target.dot(dir));
    return { zoom, target };
  }

  function place(dir, zoom, target) {
    const distance = 4 * Math.max(bounds.getSize(new Vector3()).length(), 10);
    camera.position.copy(target).addScaledVector(dir, distance);
    camera.zoom = zoom;
    camera.near = 0.1; camera.far = 2 * distance;
    camera.up.copy(UP);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    if (controls) { controls.target.copy(target); controls.update(); }
  }

  function fit(animate = false) {
    if (plan) return;
    const { zoom, target } = fitFor(direction);
    if (!animate || motion.matches || !controls) { tween = null; place(direction, zoom, target); request(); return; }
    const from = { dir: camera.position.clone().sub(controls.target).normalize(), zoom: camera.zoom, target: controls.target.clone() };
    tween = { from, to: { dir: direction.clone(), zoom, target }, start: win.performance.now() };
    request();
  }

  function view(name) {
    direction = VIEWS[name].clone();
    moved = false;
    fit(true);
  }

  // ---- labels and dimensions over the canvas ----
  function element(id) {
    let el = elements.get(id);
    if (!el) {
      const dim = model?.dims.some((d) => d.id === id);
      el = doc.createElement('span');
      el.className = dim ? 'view3d__dimension joint3d__dimension' : 'joint3d__label';
      labels.append(el);
      elements.set(id, el);
    }
    return el;
  }

  function syncLabels() {
    const shown = shownLabels(texts, model);
    for (const [id, el] of elements) if (!shown.includes(id)) { el.remove(); elements.delete(id); sizes.delete(id); }
    for (const id of shown) {
      const value = texts[id], el = element(id), { text, swatch } = typeof value === 'string' ? { text: value } : value;
      if (el.dataset.text === text && el.dataset.swatch === (swatch ?? '')) continue;
      el.dataset.text = text; el.dataset.swatch = swatch ?? '';
      el.replaceChildren();
      if (swatch) { const sw = doc.createElement('i'); sw.className = 'swatch'; sw.style.background = swatch; el.append(sw); }
      el.append(text);
      sizes.delete(id);
    }
  }

  const project = (p) => { const n = p.clone().project(camera); return new Vector2((n.x + 1) * width / 2, (1 - n.y) * height / 2); };

  function drawOverlay() {
    gizmo?.draw(camera, frameOfAxes);
    if (!model || plan) { dims.replaceChildren(); return; }
    const placed = [], lines = [];
    const fits = (r) => r.x >= 2 && r.y >= 2 && r.x + r.w <= width - 2 && r.y + r.h <= height - 2
      && placed.every((q) => r.x + r.w + 4 <= q.x || q.x + q.w + 4 <= r.x || r.y + r.h + 2 <= q.y || q.y + q.h + 2 <= r.y);
    const size = (id, el) => { if (!sizes.has(id)) sizes.set(id, [el.offsetWidth, el.offsetHeight]); return sizes.get(id); };
    const show = (el, r) => { el.style.visibility = 'visible'; el.style.transform = `translate(${Math.round(r.x)}px, ${Math.round(r.y)}px)`; placed.push(r); };

    // dimensions: set off from their edge along the scene's +z as it falls on screen; when the camera looks along z,
    // beside the fastener on the section
    for (const d of model.dims) {
      const el = elements.get(d.id);
      if (!el) continue;
      let a = project(d.from), b = project(d.to);
      const z = project(d.from.clone().add(new Vector3(0, 0, 1))).sub(a);
      let off;
      if (z.length() > 0.35 * camera.zoom) off = z.normalize().multiplyScalar(d.offset);
      else {
        a = project(d.near[0]); b = project(d.near[1]);
        off = project(d.near[0].clone().add(new Vector3(1, 0, 0))).sub(a).normalize().multiplyScalar(8);
      }
      if (a.distanceTo(b) < 10) { el.style.visibility = 'hidden'; continue; }
      const a2 = a.clone().add(off), b2 = b.clone().add(off), u = off.clone().normalize();
      lines.push([a.x + u.x * 3, a.y + u.y * 3, a2.x + u.x * 5, a2.y + u.y * 5], [b.x + u.x * 3, b.y + u.y * 3, b2.x + u.x * 5, b2.y + u.y * 5],
        [a2.x, a2.y, b2.x, b2.y], [a2.x - 4, a2.y + 4, a2.x + 4, a2.y - 4], [b2.x - 4, b2.y + 4, b2.x + 4, b2.y - 4]);
      const [w, h] = size(d.id, el), m = a2.clone().add(b2).multiplyScalar(0.5);
      const reach = Math.abs(u.x) * w / 2 + Math.abs(u.y) * h / 2 + 6;
      const r = { x: m.x + u.x * reach - w / 2, y: m.y + u.y * reach - h / 2, w, h };
      if (fits(r)) show(el, r); else el.style.visibility = 'hidden';
    }
    dims.replaceChildren(...lines.map(([x1, y1, x2, y2]) => {
      const l = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
      l.setAttribute('x1', x1); l.setAttribute('y1', y1); l.setAttribute('x2', x2); l.setAttribute('y2', y2);
      return l;
    }));

    // labels in the model's order of importance: past the tip of an arrow along it, else centred on the anchor
    for (const [id, anchor] of Object.entries(model.anchors)) {
      const el = elements.get(id);
      if (!el) continue;
      const p = project(anchor.point), [w, h] = size(id, el);
      const r = { x: p.x - w / 2, y: p.y - h / 2, w, h };
      const tries = [r];
      if (anchor.toward) {
        // past the tip, else alongside the arrow by its tip on either side
        const dir = p.clone().sub(project(anchor.point.clone().sub(anchor.toward)));
        if (dir.length() < 0.2 * camera.zoom) dir.set(0, -1); else dir.normalize();
        const along = Math.abs(dir.x) * w / 2 + Math.abs(dir.y) * h / 2, side = new Vector2(dir.y, -dir.x);
        if (side.y > 0) side.negate();
        const across = Math.abs(side.x) * w / 2 + Math.abs(side.y) * h / 2;
        const at = (c) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
        tries.splice(0, 1, at(p.clone().addScaledVector(dir, along + 6)),
          at(p.clone().addScaledVector(dir, -along - 2).addScaledVector(side, across + 6)),
          at(p.clone().addScaledVector(dir, -along - 2).addScaledVector(side, -across - 6)));
      }
      const spot = tries.find(fits);
      if (spot) show(el, spot); else el.style.visibility = 'hidden';
    }
  }

  // Looking down, the room's ceiling would wash the tops out and the shadow would sit under the joint like a hole, so
  // both fade as the view steepens.
  function light() {
    if (!model) return;
    const toCamera = placeKeyLight(sun, camera, { controls, plan }, 5 * model.size);
    scene.environmentIntensity = roomLight * (1 - 0.35 * Math.max(0, toCamera.y) ** 2);
    ground.material.opacity = groundShade * (1 - 0.8 * Math.max(0, toCamera.y) ** 2);
  }

  function frame(now) {
    raf = null;
    if (disposed || !width || !height) return;
    let moving = false;
    if (tween) {
      const t = Math.min(1, (now - tween.start) / 420), k = ease(t), { from, to } = tween;
      const dir = from.dir.clone().lerp(to.dir, k);
      if (dir.lengthSq() < 1e-6) dir.copy(to.dir);
      place(dir.normalize(), from.zoom + (to.zoom - from.zoom) * k, from.target.clone().lerp(to.target, k));
      if (t < 1) moving = true; else tween = null;
    }
    if (controls && controls.update()) moving = true;
    light();
    renderer.render(scene, camera);
    drawOverlay();
    if (moving) request();
  }

  function resize() {
    const rect = root.getBoundingClientRect(), w = Math.round(rect.width), h = Math.round(rect.height);
    if (!w || !h || (w === width && h === height)) return;
    width = w; height = h;
    renderer.setPixelRatio(Math.min(win.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    Object.assign(camera, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 });
    camera.updateProjectionMatrix();
    if (plan) applyPlan(); else if (!moved) fit();
    request();
  }
  const observer = new win.ResizeObserver(resize);
  observer.observe(root);

  function applyPlan() { aimPlan(camera, plan); }

  function applyPicked() {
    if (!model) return;
    const place = picked ? model.places[picked] : null;
    for (const [id, p] of Object.entries(model.places)) for (const o of p.objects) o.visible = id === picked;
    for (const part of model.parts) {
      const ghost = Boolean(place) && (part.kind === 'fastener' || place.ghost.has(part.id)), dim = Boolean(place) && !ghost;
      // a load steps back by fading, as its glow would outshine a darker colour
      const fade = ghost ? 0.18 : dim && part.kind === 'load' ? 0.35 : 1;
      for (const { material, color, opacity } of part.materials) {
        material.color.copy(color);
        if (dim && part.kind !== 'load') material.color.lerp(sheet, 0.5);
        material.transparent = fade < 1 || opacity < 1;
        material.opacity = fade * opacity;
        material.depthWrite = !ghost;
        material.needsUpdate = true;
      }
    }
    root.classList.toggle('is-picked', Boolean(place));
    request();
  }

  return {
    renderer,
    // model: from lib/joint3d/model.js, or null for an empty view; the camera refits when the joint's size changes
    setModel(next) {
      const previous = bounds.clone();
      if (model) {
        scene.remove(model.object);
        model.object.traverse((o) => {
          o.geometry?.dispose();
          for (const m of [o.material].flat()) { m?.map?.dispose(); m?.dispose(); }
        });
      }
      model = next;
      if (model) {
        scene.add(model.object);
        points = samplePoints(model.object);
        bounds = new Box3().setFromPoints(points);
        const s = model.size, c = bounds.getCenter(new Vector3());
        ground.position.set(c.x, bounds.min.y - 0.5, c.z);
        ground.scale.setScalar(40 * s);
        ground.visible = interactive;
        Object.assign(sun.shadow.camera, { left: -4 * s, right: 4 * s, top: 4 * s, bottom: -4 * s, near: 0.1, far: 16 * s });
        sun.shadow.camera.updateProjectionMatrix();
      } else { points = []; bounds = new Box3(); }
      syncLabels();
      applyPicked();
      const a = previous.getSize(new Vector3()), b = bounds.getSize(new Vector3());
      const changed = previous.isEmpty() || Math.abs(a.length() - b.length()) > 0.15 * Math.max(a.length(), 1e-6);
      if (plan) applyPlan(); else if (changed || !moved) { moved = false; fit(); }
      request();
    },
    // texts: { anchor or dimension id: text | { text, swatch } }
    setLabels(next) { texts = next ?? {}; syncLabels(); request(); },
    // id: the check whose place lights up, everything else stepping back; null for none
    setPicked(id) { picked = id ?? null; applyPicked(); },
    setTheme({ dark, surface }) {
      sheet = new Color(surface);
      roomLight = dark ? 0.8 : 0.95;
      sun.intensity = dark ? 1.6 : 1.4;
      groundShade = dark ? 0.36 : 0.16;
      applyPicked();
    },
    // a fixed plan: plan (x, y) is scene (x, -z); cx, cy the plan point at the view's centre, scale its px per mm
    setPlan(next) { plan = next; if (plan) applyPlan(); request(); },
    view,
    describe(text) { canvas.setAttribute('aria-label', text); },
    dispose() {
      disposed = true;
      if (raf !== null) win.cancelAnimationFrame(raf);
      observer.disconnect();
      listeners.abort();
      controls?.dispose();
      gizmo?.dispose();
      this.setModel(null);
      scene.environment?.dispose();
      sun.shadow.dispose();
      ground.geometry.dispose(); ground.material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      root.remove();
    },
  };
}
