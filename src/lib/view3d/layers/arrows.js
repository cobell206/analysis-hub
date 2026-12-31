// Load arrows on a part: each a shaft and a head of one size on the part, ending at the face it pushes and starting
// at the face it pulls. Behind the part an arrow shows through, dimmed.
import { ConeGeometry, CylinderGeometry, GreaterDepth, Group, LessEqualDepth, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';

const up = new Vector3(0, 1, 0);

// arrows: [{ at, way (any length), pulls (leaves the face instead of meeting it), size (its own length) }], in the
// part's frame; size: an arrow's length in mm.
export function arrowsLayer(arrows, { size, colour }) {
  const shaft = new CylinderGeometry(0.022, 0.022, 0.7, 12).translate(0, 0.35, 0), head = new ConeGeometry(0.075, 0.3, 20).translate(0, 0.85, 0);
  const front = new MeshBasicMaterial({ color: colour, toneMapped: false, depthFunc: LessEqualDepth });
  const behind = new MeshBasicMaterial({ color: colour, toneMapped: false, depthFunc: GreaterDepth, depthWrite: false, transparent: true, opacity: 0.35 });
  const object = new Group();
  for (const { at, way, pulls, size: length = size } of arrows) {
    const direction = new Vector3(...way).normalize(), arrow = new Group();
    for (const geometry of [shaft, head]) for (const material of [behind, front]) {
      const mesh = new Mesh(geometry, material);
      mesh.renderOrder = material === behind ? 1 : 2;
      mesh.frustumCulled = false;
      arrow.add(mesh);
    }
    arrow.quaternion.copy(new Quaternion().setFromUnitVectors(up, direction));
    arrow.scale.setScalar(length);
    arrow.position.set(...at);
    if (!pulls) arrow.position.addScaledVector(direction, -length);
    object.add(arrow);
  }
  return { object, dispose() { for (const item of [shaft, head, front, behind]) item.dispose(); } };
}
