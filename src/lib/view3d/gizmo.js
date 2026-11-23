// The orientation gizmo: a frame's three axes as buttons that turn the camera to look along each one, drawn over a 3D
// view from the camera's rotation every frame. The CFD viewport and the fasteners view share it.
import { Quaternion, Vector2, Vector3 } from 'three';

const axes = [
  ['x', 'front', new Vector3(1, 0, 0)], ['y', 'side', new Vector3(0, 1, 0)], ['z', 'top', new Vector3(0, 0, 1)],
];
const gizmoRadius = 24;

// Keep the discs apart where two axes point nearly the same way on screen.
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

// view(direction): 'front' | 'side' | 'top', the camera looking along x, y or z. signal: removes the listeners.
export function createGizmo(root, { view, signal }) {
  const doc = root.ownerDocument;
  function element(tag, name, parent) {
    const node = doc.createElement(tag);
    node.className = `view3d__${name}`;
    if (tag === 'button') node.type = 'button';
    parent.append(node);
    return node;
  }
  const gizmo = element('div', 'gizmo', root);
  gizmo.setAttribute('role', 'group');
  gizmo.setAttribute('aria-label', 'Orientation');
  const items = axes.map(([axis, direction, vector]) => {
    const stem = element('span', `axis-line view3d__axis--${axis}`, gizmo);
    const dot = element('span', `axis-dot view3d__axis--${axis}`, gizmo);
    const button = element('button', `axis view3d__axis--${axis}`, gizmo);
    button.textContent = axis;
    button.setAttribute('aria-label', `${axis.toUpperCase()} axis view`);
    button.addEventListener('click', () => view(direction), { signal });
    return { stem, dot, button, vector, positive: new Vector2(), negative: new Vector2(), depth: 0 };
  });
  const inverse = new Quaternion(), oriented = new Vector3();
  const translate = ({ x, y }) => `translate(${x}px, ${y}px) translate(-50%, -50%)`;

  return {
    // frame: the matrixWorld of the object whose axes these are
    draw(camera, frame) {
      inverse.copy(camera.quaternion).invert();
      for (const item of items) {
        oriented.copy(item.vector).transformDirection(frame).applyQuaternion(inverse);
        item.positive.set(oriented.x * gizmoRadius, -oriented.y * gizmoRadius);
        item.negative.copy(item.positive).negate();
        item.depth = oriented.z;
      }
      spreadDiscs(items);
      for (const { positive, negative, stem, dot, button } of items) {
        const { x, y } = positive;
        stem.style.width = `${Math.hypot(x, y)}px`;
        stem.style.transform = `rotate(${Math.atan2(y, x)}rad)`;
        button.style.transform = translate(positive);
        dot.style.transform = translate(negative);
      }
      [...items].sort((a, b) => a.depth - b.depth).forEach(({ button }, i) => { button.style.zIndex = i + 2; });
    },
    dispose() { gizmo.remove(); },
  };
}
