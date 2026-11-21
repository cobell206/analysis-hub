// The open-looking duct shell, floor grid, contact shadow and inlet flow marks in duct millimetres.
import {
  BackSide, BoxGeometry, BufferAttribute, BufferGeometry, Color, DoubleSide, EdgesGeometry, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshBasicMaterial, PlaneGeometry, ShaderMaterial, ShadowMaterial, Vector2, Vector3,
} from 'three';

const floorVertex = /* glsl */`
  varying vec3 vWorld;
  varying vec2 vUv;
  void main() {
    vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const floorFragment = /* glsl */`
  uniform vec3 tint;
  uniform float opacity;
  uniform float spacing;
  uniform float extent;
  uniform vec2 span;
  varying vec3 vWorld;
  varying vec2 vUv;
  void main() {
    vec2 grid = vWorld.xz / spacing;
    vec2 pixel = max(fwidth(grid), vec2(0.00001));
    vec2 line = 1.0 - smoothstep(vec2(0.0), pixel, abs(fract(grid + 0.5) - 0.5));
    line *= 1.0 - smoothstep(vec2(0.24), vec2(0.75), pixel);
    float distanceFade = mix(1.0, 0.38, smoothstep(0.35, 1.55, distance(cameraPosition, vWorld) / extent));
    vec2 edge = min(vUv, 1.0 - vUv) * span;
    float edgeFade = smoothstep(0.0, spacing, min(edge.x, edge.y));
    gl_FragColor = vec4(tint, opacity + 0.14 * max(line.x, line.y) * distanceFade * edgeFade);
    #include <colorspace_fragment>
  }
`;

const flowVertex = /* glsl */`
  attribute vec2 inletUv;
  uniform float time;
  uniform float size;
  uniform vec2 section;
  varying float fade;
  void main() {
    float f = fract(time / 5.8 + 0.38);
    vec3 p = vec3((f + position.x) * size, inletUv * section);
    p.yz += position.y * size * 0.707107;
    fade = smoothstep(0.0, 0.24, f) * (1.0 - smoothstep(0.62, 1.0, f));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const flowFragment = /* glsl */`
  uniform vec3 tint;
  varying float fade;
  void main() {
    gl_FragColor = vec4(tint, fade * 0.36);
    #include <colorspace_fragment>
  }
`;

function inletMarks() {
  // Both filled wings share a downstream tip. Cant their plane across the face for the iso view.
  const shape = [[0, -0.5], [0.38, -0.5], [1, 0], [0.62, 0], [0.38, 0.5], [0, 0.5]];
  const positions = [], centres = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 5; col++) {
    for (const index of [0, 1, 2, 0, 2, 3, 3, 2, 4, 3, 4, 5]) {
      positions.push(...shape[index], 0);
      centres.push((col + 0.5) / 5 - 0.5, (row + 0.5) / 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('inletUv', new BufferAttribute(new Float32Array(centres), 2));
  const material = new ShaderMaterial({ transparent: true, side: DoubleSide, forceSinglePass: true, depthWrite: false, vertexShader: flowVertex,
    fragmentShader: flowFragment, uniforms: { tint: { value: new Color() }, time: { value: 0 },
      size: { value: 1 }, section: { value: new Vector2() } } });
  const marks = new Mesh(geometry, material);
  marks.frustumCulled = false;
  return marks;
}

export function createDuct(world) {
  const object = new Group(), shell = new Group();
  const glass = new BoxGeometry(1, 1, 1), edges = new EdgesGeometry(glass);
  // The floor has its own tint and shadow. Leave the lower z face out of the glass draw.
  glass.setDrawRange(0, 30);
  const walls = new Mesh(glass, new MeshBasicMaterial({ transparent: true, opacity: 0.04, side: BackSide, depthWrite: false }));
  const outline = new LineSegments(edges, new LineBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false }));
  shell.add(walls, outline);
  const plane = new PlaneGeometry(1, 1);
  const floor = new Mesh(plane, new ShaderMaterial({ transparent: true, side: DoubleSide, forceSinglePass: true, vertexShader: floorVertex,
    fragmentShader: floorFragment, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2,
    uniforms: { tint: { value: new Color() }, opacity: { value: 0 }, spacing: { value: 1 },
      extent: { value: 1 }, span: { value: new Vector2() } } }));
  const shadow = new Mesh(plane, new ShadowMaterial({ opacity: 0.34, depthWrite: false, color: 0x100e0c }));
  const inlet = inletMarks();
  floor.renderOrder = -2;
  shadow.renderOrder = -1;
  shadow.receiveShadow = true;
  outline.renderOrder = 1;
  object.add(shell, floor, shadow, inlet);
  object.visible = false;
  world.add(object);

  const size = new Vector3(), floorUniforms = floor.material.uniforms, flowUniforms = inlet.material.uniforms;
  let theme = 'dark', mount, mode = 'setup', focused = false;
  function styleDuct() {
    const dark = theme === 'dark';
    const outlineOnly = mode === 'result' && focused;
    walls.visible = floor.visible = !outlineOnly;
    outline.material.opacity = outlineOnly ? (dark ? 0.16 : 0.2) : 0.35;
    floorUniforms.opacity.value = mount === 'floor' ? (dark ? 0.15 : 0.12) : 0.06;
    shadow.material.opacity = dark ? 0.46 : 0.36;
    shadow.visible = mode === 'setup';
    inlet.visible = mode === 'setup';
  }

  return {
    object,
    setBox(lo, hi, nextMount, upstream) {
      mount = nextMount;
      size.subVectors(hi, lo);
      shell.position.addVectors(lo, hi).multiplyScalar(0.5);
      shell.scale.copy(size);
      floor.position.set(shell.position.x, shell.position.y, lo.z);
      floor.scale.set(size.x, size.y, 1);
      shadow.position.copy(floor.position);
      shadow.scale.copy(floor.scale);
      floorUniforms.span.value.set(size.x, size.y);
      floorUniforms.extent.value = Math.max(1.05 * size.length(), 2.5 * size.y);
      const step = size.y / 10, decade = 10 ** Math.floor(Math.log10(step));
      const multiple = step / decade;
      floorUniforms.spacing.value = decade * (multiple < 1.5 ? 1 : multiple < 3.5 ? 2 : multiple < 7.5 ? 5 : 10);
      const arrow = Math.min(0.085 * size.y, 0.145 * size.z, 0.49 * upstream);
      inlet.position.set(lo.x, shell.position.y, lo.z);
      flowUniforms.section.value.set(size.y, size.z);
      flowUniforms.size.value = arrow;
      styleDuct();
    },
    setTheme(next, ink, accent) {
      theme = next;
      const dark = theme === 'dark';
      walls.material.color.setHex(dark ? 0xa6a8a7 : 0x76746e);
      outline.material.color.setStyle(ink || (dark ? '#e9edf2' : '#19232c'));
      floorUniforms.tint.value.setHex(dark ? 0x696b6c : 0x827c72);
      flowUniforms.tint.value.setStyle(accent || (dark ? '#a991f9' : '#6741ca'));
      styleDuct();
    },
    setMode(next, hasFocus = false) { mode = next; focused = hasFocus; styleDuct(); },
    tick(time) { flowUniforms.time.value = time; },
    dispose() {
      object.removeFromParent();
      for (const geometry of [glass, edges, plane, inlet.geometry]) geometry.dispose();
      for (const mesh of [walls, outline, floor, shadow, inlet]) mesh.material.dispose();
    },
  };
}
