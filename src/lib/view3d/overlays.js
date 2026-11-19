// Screen-sized duct handles and the orientation gizmo track the camera without entering the rendered scene.
import { Quaternion, Vector2, Vector3 } from 'three';
import { distanceOnAxis, draggedMargins } from './math.js';

const axes = [
  ['x', 'front', new Vector3(1, 0, 0)], ['y', 'side', new Vector3(0, 1, 0)], ['z', 'top', new Vector3(0, 0, 1)],
];
const faces = [
  ['up', 'Upstream margin', 0, -1], ['down', 'Downstream margin', 0, 1],
  ['side', 'Side margin', 1, -1], ['top', 'Top margin', 2, 1],
];
const gizmoRadius = 24;

function spreadDiscs(items) {
  const delta = new Vector2();
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i].positive, b = items[j].positive, distance = delta.subVectors(b, a).length();
      if (distance >= 18) continue;
      if (distance < 0.01) delta.set(-a.y, a.x).normalize(); else delta.divideScalar(distance);
      a.addScaledVector(delta, (distance - 18) / 2).clampLength(0, gizmoRadius);
      b.addScaledVector(delta, (18 - distance) / 2).clampLength(0, gizmoRadius);
    }
  }
}

export function createOverlays(root, { camera, world, view, raycaster, invalidate, onDrag, onMargins }) {
  const doc = root.ownerDocument, listeners = new doc.defaultView.AbortController();
  function element(tag, name, parent = root) {
    const node = doc.createElement(tag);
    node.className = `view3d__${name}`;
    if (tag === 'button') node.type = 'button';
    parent.append(node);
    return node;
  }
  function listen(node, event, handler) { node.addEventListener(event, handler, { signal: listeners.signal }); }

  const gizmo = element('div', 'gizmo');
  gizmo.setAttribute('role', 'group');
  gizmo.setAttribute('aria-label', 'Orientation');
  const axisItems = axes.map(([axis, direction, vector]) => {
    const stem = element('span', `axis-line view3d__axis--${axis}`, gizmo);
    const dot = element('span', `axis-dot view3d__axis--${axis}`, gizmo);
    const button = element('button', `axis view3d__axis--${axis}`, gizmo);
    button.textContent = axis;
    button.setAttribute('aria-label', `${axis.toUpperCase()} axis view`);
    listen(button, 'click', () => view(direction));
    return { stem, dot, button, vector, positive: new Vector2(), negative: new Vector2(), depth: 0 };
  });

  const handles = element('div', 'handles'), label = element('span', 'dimension', handles);
  label.hidden = true;
  label.setAttribute('aria-hidden', 'true');
  let drag, hovered, cursor, margins, width = 1, height = 1;
  const project = (point) => point.clone().project(camera);
  const snapped = (values, next) => Object.keys(next).every((face) => values[face] === next[face]);

  function finish(id = drag?.id) {
    if (!drag || id !== drag.id) return;
    const { button } = drag.item;
    drag = null;
    delete button.dataset.dragging;
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
    onDrag(false);
    invalidate();
  }

  const items = faces.map(([face, name, axis, sign]) => {
    const button = element('button', 'handle', handles);
    button.hidden = true;
    const item = { button, face, name, axis, sign, point: new Vector3(), normal: new Vector3() };
    listen(button, 'pointerenter', (event) => { hovered = item; cursor = event; invalidate(); });
    listen(button, 'pointerleave', () => { if (hovered === item) hovered = null; invalidate(); });
    listen(button, 'focus', invalidate);
    listen(button, 'blur', invalidate);
    listen(button, 'pointerdown', (event) => {
      if (drag || event.button !== 0 || !margins) return;
      event.preventDefault();
      const { point, normal } = item, projected = project(point);
      const ray = raycaster(event).ray, offset = distanceOnAxis(ray, point, normal);
      const scale = 2 * point.distanceTo(camera.position) * Math.tan(camera.fov * Math.PI / 360) / height;
      const step = scale * 32, end = project(point.clone().addScaledVector(normal, step));
      const dx = (end.x - projected.x) * width / 2, dy = (projected.y - end.y) * height / 2;
      const length = Math.hypot(dx, dy), faceOn = length < 7 || offset === null;
      drag = { item, id: event.pointerId, x: event.clientX, y: event.clientY, margins: { ...margins },
        latest: margins, point: point.clone(), normal: normal.clone(), offset, faceOn,
        vx: faceOn ? 0 : dx / length, vy: faceOn ? -1 : dy / length, scale: faceOn ? scale : step / length };
      hovered = item;
      cursor = event;
      button.dataset.dragging = '';
      button.setPointerCapture(event.pointerId);
      onDrag(true);
      invalidate();
    });
    listen(button, 'pointermove', (event) => {
      cursor = event;
      invalidate();
      if (!drag || drag.id !== event.pointerId) return;
      const d = drag, ray = raycaster(event).ray;
      const offset = d.faceOn ? null : distanceOnAxis(ray, d.point, d.normal);
      // A head-on view foreshortens the normal to a dot. Pull upward to extend that face.
      const delta = offset === null ? ((event.clientX - d.x) * d.vx + (event.clientY - d.y) * d.vy) * d.scale
        : offset - d.offset;
      const next = draggedMargins(d.margins, face, delta);
      if (snapped(d.latest, next)) return;
      d.latest = next;
      onMargins(next);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      listen(button, event, (event) => finish(event.pointerId));
    }
    listen(button, 'keydown', (event) => {
      const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
      if (!step || !margins || drag) return;
      event.preventDefault();
      const next = draggedMargins(margins, face, step * (event.shiftKey ? 10 : 1));
      if (!snapped(margins, next)) onMargins(next);
    });
    return item;
  });

  const inverse = new Quaternion(), oriented = new Vector3(), ductCamera = new Vector3();
  const translate = ({ x, y }) => `translate(${x}px, ${y}px) translate(-50%, -50%)`;

  function positionLabel({ face, x, y }) {
    label.hidden = false;
    label.textContent = `${Math.round(margins[face])} mm`;
    const w = label.offsetWidth, h = label.offsetHeight, gap = 13, pad = 4;
    const rect = cursor && root.getBoundingClientRect();
    const px = cursor && cursor.clientX - rect.left, py = cursor && cursor.clientY - rect.top;
    const candidates = (a, b) => [[a + gap, b - h / 2], [a - gap - w, b - h / 2],
      [a - w / 2, b - gap - h], [a - w / 2, b + gap]];
    const pointer = (drag || hovered) && cursor;
    const positions = candidates(x, y);
    if (pointer) positions.push(...candidates(px, py));
    for (const [left, top] of positions) {
      const lx = Math.max(pad, Math.min(width - w - pad, left)), ly = Math.max(pad, Math.min(height - h - pad, top));
      if (pointer && px >= lx - pad && px <= lx + w + pad && py >= ly - pad && py <= ly + h + pad) continue;
      label.style.left = `${lx}px`;
      label.style.top = `${ly}px`;
      return;
    }
    label.hidden = true;
  }

  return {
    draw(lo, hi, nextMargins, boxWidth, boxHeight) {
      width = boxWidth; height = boxHeight;
      margins = nextMargins;
      inverse.copy(camera.quaternion).invert();
      for (const item of axisItems) {
        oriented.copy(item.vector).transformDirection(world.matrixWorld).applyQuaternion(inverse);
        item.positive.set(oriented.x * gizmoRadius, -oriented.y * gizmoRadius);
        item.negative.copy(item.positive).negate();
        item.depth = oriented.z;
      }
      spreadDiscs(axisItems);
      for (const { positive, negative, stem, dot, button } of axisItems) {
        const { x, y } = positive;
        stem.style.width = `${Math.hypot(x, y)}px`;
        stem.style.transform = `rotate(${Math.atan2(y, x)}rad)`;
        button.style.transform = translate(positive);
        dot.style.transform = translate(negative);
      }
      [...axisItems].sort((a, b) => a.depth - b.depth).forEach(({ button }, i) => { button.style.zIndex = i + 2; });
      handles.hidden = !margins;
      if (!margins) { label.hidden = true; hovered = null; return; }
      world.worldToLocal(ductCamera.copy(camera.position));
      const visible = [];
      let active;
      for (const item of items) {
        const { point, normal, axis, face, name, button } = item;
        if (face === 'side' && drag?.item !== item) item.sign = ductCamera.y < (lo.y + hi.y) / 2 ? -1 : 1;
        point.addVectors(lo, hi).multiplyScalar(0.5).setComponent(axis, (item.sign < 0 ? lo : hi).getComponent(axis));
        world.localToWorld(point);
        normal.set(0, 0, 0).setComponent(axis, item.sign).transformDirection(world.matrixWorld);
        const p = project(point), x = (p.x + 1) * width / 2, y = (1 - p.y) * height / 2;
        button.hidden = drag?.item !== item && (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1);
        if (button.hidden) continue;
        button.style.left = `${x}px`;
        button.style.top = `${y}px`;
        button.setAttribute('aria-label', `${name}, ${Math.round(margins[face])} mm`);
        visible.push({ button, depth: drag?.item === item ? -Infinity : p.z });
        if (drag?.item === item || (!drag && (hovered === item || button.matches(':focus-visible')))) active = { face, x, y };
      }
      visible.sort((a, b) => b.depth - a.depth).forEach(({ button }, i) => { button.style.zIndex = i; });
      if (active) positionLabel(active); else label.hidden = true;
    },
    cancel: finish,
    dispose() { finish(); listeners.abort(); handles.remove(); gizmo.remove(); },
  };
}
