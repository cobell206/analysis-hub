// The CFD viewport keeps duct-space layers, placement and camera motion on a single on-demand render loop.
import { Box3, Group, Matrix4, PerspectiveCamera, Quaternion, Raycaster, Scene, Spherical, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createDuct } from './duct.js';
import { ductFrame, ductSizeChanged, ductToWorld, partMatrix } from './math.js';
import { createOverlays } from './overlays.js';
import { createRendering } from './render.js';
import '../../styles/components/view3d.css';

const views = {
  iso: new Vector3(-1.05, -1.5, 0.95), top: new Vector3(0, -0.0001, 1),
  side: new Vector3(0, -1, 0), front: new Vector3(-1, 0, 0),
};
const fallback = new Box3(new Vector3(-40, -30, -30), new Vector3(40, 30, 30));
const unitScale = new Vector3(1, 1, 1);
const ease = (p) => p * p * (3 - 2 * p);
const mix = (a, b, t) => a + (b - a) * t;
const boundsBox = ({ lo, hi }) => new Box3(new Vector3(...lo), new Vector3(...hi));

function placementState(place, mount) {
  return { lo: new Vector3().fromArray(place.box.lo), hi: new Vector3().fromArray(place.box.hi),
    centre: new Vector3().fromArray(place.centre), rotation: new Quaternion().setFromRotationMatrix(partMatrix(place)),
    mount, margins: { ...place.margins } };
}

function sameOrientation(a, b) {
  return a?.mount === b.mount && a.centre.equals(b.centre) && Math.abs(a.rotation.dot(b.rotation)) > 1 - 1e-12;
}

export function createViewport(container, { theme = 'dark' } = {}) {
  const doc = container.ownerDocument, win = doc.defaultView, motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const root = doc.createElement('div');
  root.className = 'view3d__root';
  const scene = new Scene(), camera = new PerspectiveCamera(38), world = new Group();
  world.applyMatrix4(ductToWorld);
  scene.add(world);
  world.updateMatrixWorld();
  const rendering = createRendering(scene, camera, world), { renderer, part } = rendering;
  const canvas = renderer.domElement;
  canvas.className = 'view3d__canvas';
  root.append(canvas);
  container.append(root);
  // The page scrolls under the pointer; the view zooms on ctrl- or cmd-scroll and on a trackpad pinch (which arrives
  // as ctrl-wheel). Registered before the controls so it can keep a plain wheel from them.
  const wheel = (e) => { if (!e.ctrlKey && !e.metaKey) e.stopImmediatePropagation(); };
  canvas.addEventListener('wheel', wheel, { capture: true });
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !motion.matches;
  controls.dampingFactor = 0.11;
  controls.zoomToCursor = true;
  part.matrixAutoUpdate = false;
  const duct = createDuct(world);
  const layers = new Set(), events = new Map();
  const translation = new Vector3(), centre = new Vector3(), rotation = new Quaternion(), pose = new Matrix4();
  const lo = new Vector3(), hi = new Vector3(), framedSize = new Vector3(), lens = new Vector2(), viewSize = new Vector2();
  const nextSize = new Vector3(), previousSize = new Vector3();
  let placement, visual, partBounds, focus, placeTween, cameraTween, editable = false, mode = 'setup';
  let drag = false, orbiting = false, pendingFit, controlsEnabled = true, canvasPointer, hoverEvent;
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let width = 0, height = 0, pixelRatio = 0, raf = null, previous = null, time = 0;
  let dirty = false, inFrame = false, disposed = false, layersWereMoving = false;
  let nearLimit;

  function emit(event, value) { events.get(event)?.forEach((fn) => fn(value)); }

  function requestFrame() {
    if (!inFrame && raf === null && !disposed && !doc.hidden && width && height) raf = win.requestAnimationFrame(frame);
  }
  function invalidate() { dirty = true; requestFrame(); }

  function raycaster(event) {
    const rect = canvas.getBoundingClientRect(), ray = new Raycaster();
    camera.updateMatrixWorld();
    ray.setFromCamera(new Vector2(2 * (event.clientX - rect.left) / Math.max(1, rect.width) - 1,
      1 - 2 * (event.clientY - rect.top) / Math.max(1, rect.height)), camera);
    // Keep line and point picking within the same number of CSS pixels at the camera target.
    camera.getViewSize(controls.getDistance(), viewSize);
    ray.params.Line.threshold = ray.params.Points.threshold = 4 * viewSize.y / Math.max(1, rect.height);
    return ray;
  }

  function applyPose() {
    translation.copy(centre).negate().applyQuaternion(rotation);
    pose.compose(translation, rotation, unitScale);
    if (part.matrix.equals(pose)) return;
    part.matrix.copy(pose);
    part.matrixWorldNeedsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
  }

  function applyPlacement(state, tween, fraction = 1) {
    if (tween) {
      centre.copy(tween.centre).lerp(state.centre, fraction);
      rotation.copy(tween.rotation).slerp(state.rotation, fraction);
      lo.copy(tween.lo).lerp(state.lo, fraction);
      hi.copy(tween.hi).lerp(state.hi, fraction);
    } else if (state) {
      centre.copy(state.centre); rotation.copy(state.rotation);
      lo.copy(state.lo); hi.copy(state.hi);
    } else {
      if (partBounds) partBounds.getCenter(centre); else centre.set(0, 0, 0);
      rotation.identity();
    }
    applyPose();
    duct.object.visible = Boolean(state);
    if (state) duct.setBox(lo, hi, state.mount, Math.max(0, state.lo.x + state.margins.up - lo.x));
    rendering.setFloor(state?.mount === 'floor' ? lo.z : null);
  }

  function placementNeedsFit(next) {
    nextSize.subVectors(next.hi, next.lo);
    return ductSizeChanged(framedSize, nextSize) ||
      (visual && ductSizeChanged(previousSize.subVectors(visual.hi, visual.lo), nextSize));
  }

  function previewMargins(margins) {
    if (!placement || !editable || mode !== 'setup') return;
    const p = placement;
    const next = { ...p, lo: p.lo.clone(), hi: p.hi.clone(), margins: { ...margins } };
    next.lo.x -= margins.up - p.margins.up;
    next.hi.x += margins.down - p.margins.down;
    next.lo.y -= margins.side - p.margins.side;
    next.hi.y += margins.side - p.margins.side;
    next.hi.z += margins.top - p.margins.top;
    if (p.mount === 'float') next.lo.z -= margins.top - p.margins.top;
    const needsFit = placementNeedsFit(next);
    placeTween = null;
    visual = next;
    applyPlacement(visual);
    if (needsFit) refit();
    invalidate();
    emit('margins', margins);
  }

  function stopDamping() {
    if (!controls.enableDamping) return;
    const position = camera.position.clone(), target = controls.target.clone();
    controls.enableDamping = false;
    controls.update();
    camera.position.copy(position);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.update();
  }

  function onDrag(active) {
    drag = active;
    if (drag) {
      cameraTween = null;
      stopDamping();
      controlsEnabled = controls.enabled;
      controls.enabled = false;
    } else {
      controls.enabled = controlsEnabled;
      flushFit();
    }
  }

  const overlays = createOverlays(root, { camera, world, raycaster, view, invalidate, onDrag, onMargins: previewMargins });

  function ductBox() {
    if (visual) return new Box3(visual.lo, visual.hi);
    if (!partBounds) return fallback;
    const size = partBounds.getSize(new Vector3()).multiplyScalar(0.5);
    return new Box3(size.clone().negate(), size);
  }

  const resultFocus = () => mode === 'result' ? focus : null;

  function shiftLens(x, y) {
    const w = width || 1, h = height || 1;
    lens.set(x, y);
    camera.setViewOffset(w, h, -x * w / 2, y * h / 2, w, h);
  }

  function moveCamera(direction, animate, customBox) {
    const box = customBox ?? ductBox(), target = box.getCenter(new Vector3()).applyMatrix4(ductToWorld);
    const [min, max] = [box.min, box.max], corners = [];
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
      corners.push(new Vector3(x, y, z).applyMatrix4(ductToWorld));
    }
    pendingFit = null;
    const span = box.getSize(framedSize).length() || 1;
    duct.setMode(mode, Boolean(customBox));
    const to = new Spherical().setFromVector3(direction).makeSafe();
    direction = new Vector3().setFromSpherical(to);
    const { distance, shiftX, shiftY } = ductFrame(corners, target, direction, camera, width || 1, height || 1, insets);
    to.radius = distance;
    stopDamping();
    const from = new Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    const minDistance = span * 0.001;
    const maxDistance = Math.max(40 * span, to.radius);
    nearLimit = span * 0.02;
    controls.minDistance = minDistance;
    controls.maxDistance = maxDistance;
    camera.far = Math.max(maxDistance, animate && !motion.matches ? from.radius : 0) * 4;
    if (animate && !motion.matches) {
      controls.minDistance = Math.min(controls.minDistance, from.radius);
      controls.maxDistance = Math.max(controls.maxDistance, from.radius);
      to.theta = from.theta + Math.atan2(Math.sin(to.theta - from.theta), Math.cos(to.theta - from.theta));
      cameraTween = { from, to, target, start: controls.target.clone(), lens: lens.clone(), shiftX, shiftY,
        minDistance, maxDistance, elapsed: 0 };
    } else {
      cameraTween = null;
      controls.target.copy(target);
      camera.position.setFromSpherical(to).add(target);
      shiftLens(shiftX, shiftY);
      controls.update();
    }
    invalidate();
  }

  function view(name, { animate = true } = {}) {
    if (!Object.hasOwn(views, name)) throw new RangeError(`Unknown viewport view: ${name}`);
    moveCamera(views[name].clone().transformDirection(ductToWorld), animate, resultFocus());
  }
  function fitFrame(box, animate = true) {
    if (disposed) return;
    if (drag || orbiting || (canvasPointer !== undefined && canvas.hasPointerCapture(canvasPointer))) {
      pendingFit = { box, animate };
      return;
    }
    moveCamera(camera.position.clone().sub(controls.target), animate, box);
  }
  function fit(box) { fitFrame(box ? boundsBox(box) : null); }
  function refit(animate = true) { fitFrame(resultFocus(), animate); }
  function flushFit() {
    if (pendingFit) fitFrame(pendingFit.box, pendingFit.animate);
  }
  function setFocus(box) {
    const next = box && boundsBox(box);
    if (next ? focus?.equals(next) : !focus) return;
    focus = next;
    if (mode === 'result') refit();
  }

  function setInsets(next = {}) {
    const values = Object.fromEntries(Object.keys(insets).map((edge) => [edge,
      Number.isFinite(next[edge]) ? Math.max(0, next[edge]) : 0]));
    if (Object.keys(insets).every((edge) => values[edge] === insets[edge])) return;
    insets = values;
    if (width && height) refit();
  }

  function advance(dt) {
    if (placeTween) {
      placeTween.elapsed += dt;
      const fraction = motion.matches ? 1 : Math.min(1, placeTween.elapsed / 0.3);
      applyPlacement(visual, placeTween, ease(fraction));
      if (fraction === 1) placeTween = null;
    }
    if (cameraTween) {
      const tween = cameraTween;
      tween.elapsed += dt;
      const fraction = motion.matches ? 1 : Math.min(1, tween.elapsed / 0.4), p = ease(fraction);
      const { from, to } = tween;
      controls.target.copy(tween.start).lerp(tween.target, p);
      camera.position.setFromSphericalCoords(mix(from.radius, to.radius, p),
        mix(from.phi, to.phi, p), mix(from.theta, to.theta, p)).add(controls.target);
      if (fraction === 1) {
        controls.minDistance = tween.minDistance;
        controls.maxDistance = tween.maxDistance;
        camera.far = tween.maxDistance * 4;
        cameraTween = null;
      }
      shiftLens(mix(tween.lens.x, tween.shiftX, p), mix(tween.lens.y, tween.shiftY, p));
    }
  }

  function frame(now) {
    raf = null;
    if (disposed || doc.hidden || !width || !height) return;
    inFrame = true;
    const elapsed = previous === null ? 0 : (now - previous) / 1000, dt = Math.min(0.05, elapsed);
    previous = now;
    time += dt;
    let moving = false;
    try {
      const aoChanged = rendering.poll(), tweening = Boolean(placeTween || cameraTween);
      advance(elapsed);
      const damping = controls.update(dt);
      // Keep depth precision at the fit distance and open the near plane when dollying into a detail.
      const near = Math.min(nearLimit, 0.04 * controls.getDistance());
      if (camera.near !== near) { camera.near = near; camera.updateProjectionMatrix(); }
      const flowing = mode === 'setup' && Boolean(visual) && !motion.matches;
      if (mode === 'setup' && visual) duct.tick(flowing ? time : 0);
      let layerMoving = false;
      for (const layer of layers) if (layer.tick?.(dt, time)) layerMoving = true;
      const layerSettled = layersWereMoving && !layerMoving;
      layersWereMoving = layerMoving;
      moving = Boolean(placeTween || cameraTween || flowing || damping || layerMoving);
      if (hoverEvent) {
        const event = hoverEvent;
        hoverEvent = null;
        scene.updateMatrixWorld();
        emit('hover', raycaster(event));
      }
      if (disposed) return;
      if (dirty || tweening || moving || layerSettled || aoChanged) {
        const updateOverlays = dirty || tweening || damping;
        dirty = false;
        const radius = mode === 'setup' && visual && partBounds ? (hi.z - lo.z) * 0.115 : 0;
        dirty = rendering.draw(dt, radius, elapsed * 1000) || dirty;
        if (updateOverlays) overlays.draw(lo, hi, mode === 'setup' && editable ? visual?.margins : null, width, height);
        emit('frame');
      }
    } finally {
      inFrame = false;
      if (dirty || moving || rendering.measuring || hoverEvent) requestFrame();
      else previous = null;
    }
  }

  function resize() {
    const w = root.clientWidth, h = root.clientHeight, ratio = Math.min(2, win.devicePixelRatio || 1);
    if (!w || !h) { width = w; height = h; previous = null; return; }
    if (w === width && h === height && ratio === pixelRatio) return;
    const first = !width || !height;
    const needsFit = w / h !== camera.aspect || ((w !== width || h !== height) && Object.values(insets).some(Boolean));
    width = w; height = h; pixelRatio = ratio;
    controls.rotateSpeed = h / 900;
    shiftLens(lens.x, lens.y);
    rendering.resize(w, h, ratio);
    if (first || needsFit) refit(!first);
    invalidate();
  }

  function onVisibility() {
    previous = null;
    if (doc.hidden) {
      if (raf !== null) win.cancelAnimationFrame(raf);
      raf = null;
      hoverEvent = null;
      overlays.cancel();
    } else invalidate();
  }
  function onMotion() { controls.enableDamping = !motion.matches; invalidate(); }
  function onHover(event) { hoverEvent = event; requestFrame(); }
  function clearHover() { hoverEvent = null; }
  function onOrbit() { orbiting = true; cameraTween = null; }
  function onOrbitEnd() { orbiting = false; flushFit(); }
  function onCanvasDown(event) { canvasPointer = event.pointerId; }
  function onCanvasCapture() { cameraTween = null; }
  function onCanvasRelease(event) {
    if (event.pointerId === canvasPointer) canvasPointer = undefined;
    flushFit();
  }
  const observer = new win.ResizeObserver(resize);
  observer.observe(root);
  win.addEventListener('resize', resize);
  doc.addEventListener('visibilitychange', onVisibility);
  motion.addEventListener('change', onMotion);
  canvas.addEventListener('pointermove', onHover);
  canvas.addEventListener('pointerleave', clearHover);
  canvas.addEventListener('pointerdown', onCanvasDown, true);
  canvas.addEventListener('gotpointercapture', onCanvasCapture);
  canvas.addEventListener('lostpointercapture', onCanvasRelease);
  controls.addEventListener('change', invalidate);
  controls.addEventListener('start', onOrbit);
  controls.addEventListener('end', onOrbitEnd);

  function setTheme(next) {
    const style = win.getComputedStyle(root);
    rendering.setTheme(next, style.getPropertyValue('--sheet').trim(), style.getPropertyValue('--paper').trim());
    duct.setTheme(next, style.getPropertyValue('--ink').trim(), style.getPropertyValue('--accent').trim());
    invalidate();
  }

  function setPart(buffer) {
    partBounds = rendering.setPart(buffer);
    part.visible = Boolean(partBounds) && mode === 'setup';
    if (!visual) { applyPlacement(null); if (partBounds) refit(false); }
    invalidate();
  }

  function setPlacement(place, { mount = 'floor', editable: canEdit = false } = {}) {
    editable = canEdit;
    const next = place && placementState(place, mount);
    const needsFit = next && placementNeedsFit(next);
    if (drag && editable && next && sameOrientation(placement, next)) {
      placement = next;
      if (needsFit) pendingFit ??= { box: null, animate: true };
      return;
    }
    overlays.cancel();
    const first = !visual;
    placement = next;
    if (next && visual && sameOrientation(visual, next) && visual.lo.equals(next.lo) && visual.hi.equals(next.hi)) {
      visual = next;
    } else {
      placeTween = next && !first && !motion.matches ? {
        lo: lo.clone(), hi: hi.clone(), rotation: rotation.clone(), centre: centre.clone(), elapsed: 0,
      } : null;
      visual = next;
      if (!placeTween) applyPlacement(visual);
    }
    if (first && next) refit(false);
    else if (needsFit) refit();
    invalidate();
  }

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    if (mode === 'result') overlays.cancel();
    part.visible = Boolean(partBounds) && mode === 'setup';
    duct.setMode(mode, Boolean(resultFocus()));
    renderer.shadowMap.needsUpdate = true;
    refit();
    invalidate();
  }

  function add(layer) {
    if (layers.has(layer)) return;
    layers.add(layer);
    world.add(layer.object);
    invalidate();
  }
  function remove(layer) {
    if (!layers.delete(layer)) return;
    world.remove(layer.object);
    layer.dispose();
    invalidate();
  }
  function on(event, fn) {
    if (!events.has(event)) events.set(event, new Set());
    const subscribers = events.get(event);
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (raf !== null) win.cancelAnimationFrame(raf);
    observer.disconnect();
    win.removeEventListener('resize', resize);
    doc.removeEventListener('visibilitychange', onVisibility);
    motion.removeEventListener('change', onMotion);
    canvas.removeEventListener('pointermove', onHover);
    canvas.removeEventListener('pointerleave', clearHover);
    canvas.removeEventListener('pointerdown', onCanvasDown, true);
    canvas.removeEventListener('gotpointercapture', onCanvasCapture);
    canvas.removeEventListener('lostpointercapture', onCanvasRelease);
    controls.removeEventListener('change', invalidate);
    controls.removeEventListener('start', onOrbit);
    controls.removeEventListener('end', onOrbitEnd);
    overlays.dispose();
    controls.dispose();
    canvas.removeEventListener('wheel', wheel, { capture: true });
    events.clear();
    for (const layer of layers) remove(layer);
    duct.dispose();
    rendering.dispose();
    root.remove();
  }

  setTheme(theme);
  view('iso', { animate: false });
  resize();
  return { scene, camera, renderer, controls, world, setTheme, setPart, setPlacement, setMode, setInsets, setFocus,
    view, fit, add, remove, on, raycaster, invalidate, dispose };
}

// An effect can connect the viewport in its setup callback and return this helper's cleanup directly.
export function mountViewport(container, options, connect) {
  if (!container) return;
  const viewport = createViewport(container, options);
  let disconnect;
  try { disconnect = connect?.(viewport); } catch (error) { viewport.dispose(); throw error; }
  return () => { try { disconnect?.(); } finally { viewport.dispose(); } };
}
