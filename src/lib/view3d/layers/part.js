// A STEP part drawn by its CAD faces: each one plain or in its state's colour while the study is set up, or the whole
// surface by a solved field, bent by its displacement. Corners are split between faces, so a face is smooth inside
// and its edges are the CAD's own. A pick names the face under the pointer and reads the field there.
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, FloatType, GLSL3, Group, LineBasicMaterial, LineSegments, Mesh,
  NearestFilter, RGBAFormat, ShaderMaterial, Vector3,
} from 'three';
import { OVER } from '../colormap.js';
import { scalarGLSL, scalarUniforms } from './scalar.js';

const BODY = { dark: 0xc5c8cc, light: 0xb9bcc0 };
const ROW = 256;

// → { source (the surface's corner behind each split one), index, faces (each split corner's face), edges (pairs of
// the surface's corners where two faces meet) }
export function splitFaces({ positions, triangles, faceIds }) {
  const n = positions.length / 3, corners = new Map(), sides = new Map();
  const source = [], faces = [], index = new Uint32Array(triangles.length), edges = [];
  for (let t = 0; t < faceIds.length; t++) {
    const face = faceIds[t];
    for (let k = 0; k < 3; k++) {
      const a = triangles[3 * t + k], b = triangles[3 * t + (k + 1) % 3], key = face * n + a;
      let i = corners.get(key);
      if (i === undefined) { i = source.length; corners.set(key, i); source.push(a); faces.push(face); }
      index[3 * t + k] = i;
      const side = Math.min(a, b) * n + Math.max(a, b), other = sides.get(side);
      if (other === undefined) sides.set(side, face);
      else if (other !== face) edges.push(a, b);
    }
  }
  return { source: Uint32Array.from(source), index, faces: Float32Array.from(faces), edges: Uint32Array.from(edges) };
}

export function partLayer(surface, options = {}) {
  const { source, index, faces, edges } = splitFaces(surface), { stress, displacement } = surface;
  const pick = (from, width, list) => {
    const out = new Float32Array(list.length * width);
    for (let i = 0; i < list.length; i++) for (let k = 0; k < width; k++) out[width * i + k] = from[width * list[i] + k];
    return out;
  };
  const rest = pick(surface.positions, 3, source), moved = displacement && pick(displacement, 3, source);
  const edgeRest = pick(surface.positions, 3, edges), edgeMoved = displacement && pick(displacement, 3, edges);
  const values = stress ? pick(stress, 1, source) : new Float32Array(source.length);
  const highest = faces.reduce((a, b) => Math.max(a, b), 0), rows = Math.ceil((highest + 1) / ROW);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(rest.slice(), 3));
  geometry.setAttribute('vertexValue', new BufferAttribute(values, 1));
  geometry.setAttribute('faceId', new BufferAttribute(faces, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  const states = new DataTexture(new Float32Array(ROW * rows * 4), ROW, rows, RGBAFormat, FloatType);
  states.minFilter = states.magFilter = NearestFilter;
  const scalar = scalarUniforms('speed', [0, 1]);
  const uniforms = { ...scalar.uniforms, states: { value: states }, body: { value: new Color() }, hoverColour: { value: new Color() },
    overColour: { value: new Color(OVER) }, limit: { value: Infinity }, hover: { value: -1 }, field: { value: false } };
  const material = new ShaderMaterial({
    glslVersion: GLSL3, toneMapped: false, uniforms, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    vertexShader: `
      in float vertexValue;
      in float faceId;
      out float value;
      flat out int face;
      out vec3 viewNormal;
      out vec3 viewPosition;

      void main() {
        value = vertexValue;
        face = int(faceId + 0.5);
        viewNormal = normalMatrix * normal;
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        viewPosition = p.xyz;
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      in float value;
      flat in int face;
      in vec3 viewNormal;
      in vec3 viewPosition;
      uniform sampler2D states;
      uniform vec3 body;
      uniform vec3 hoverColour;
      uniform vec3 overColour;
      uniform float limit;
      uniform int hover;
      uniform bool field;
      ${scalarGLSL}

      void main() {
        vec3 normal = normalize(viewNormal), eye = normalize(-viewPosition);
        float facing = abs(dot(normal, eye));
        vec3 colour;
        if (field) {
          colour = value > limit ? overColour : scalarColour(value);
          colour *= 0.84 + 0.16 * facing;
        } else {
          vec4 state = texelFetch(states, ivec2(face % ${ROW}, face / ${ROW}), 0);
          colour = mix(body, state.rgb, state.a);
          if (face == hover) colour = mix(colour, hoverColour, 0.35);
          // a light over the viewer's shoulder gives plain faces their form
          float side = 0.5 + 0.5 * dot(normal, normalize(vec3(0.35, 0.8, 0.5)));
          colour *= 0.34 + 0.3 * facing + 0.42 * side;
        }
        fragment = linearToOutputTexel(vec4(colour, 1.0));
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  const line = (positions, opacity) => {
    const lines = new BufferGeometry();
    lines.setAttribute('position', new BufferAttribute(positions, 3));
    return new LineSegments(lines, new LineBasicMaterial({ color: 0x1d2329, transparent: true, opacity, depthWrite: false, toneMapped: false }));
  };
  const outline = line(edgeRest.slice(), 0.62), ghost = line(edgeRest, 0.4);
  outline.frustumCulled = ghost.frustumCulled = mesh.frustumCulled = false;
  ghost.visible = false;
  const object = new Group();
  object.add(mesh, outline, ghost);

  let deform = 0;
  const shift = (attribute, from, by) => {
    for (let i = 0; i < from.length; i++) attribute.array[i] = from[i] + deform * by[i];
    attribute.needsUpdate = true;
  };
  function bend(next) {
    if (!displacement || next === deform) return;
    deform = next;
    shift(geometry.attributes.position, rest, moved);
    shift(outline.geometry.attributes.position, edgeRest, edgeMoved);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    ghost.visible = deform > 0;
  }

  // theme; faces: a colour for each face in a state, { id: css colour }; hover: a face id; hoverColour; field: colour by
  // stress over range, past limit in OVER; deform: the displacement's exaggeration.
  function set({ theme, faces: colours, hover, hoverColour, field, range, limit, deform: next } = {}) {
    if (theme) {
      uniforms.body.value.setHex(BODY[theme]);
      ghost.material.color.setHex(theme === 'dark' ? 0xf2ebfb : 0x2a1840);
    }
    if (colours) {
      const { data } = states.image, colour = new Color();
      data.fill(0);
      for (const [id, css] of Object.entries(colours)) if (id <= highest) { colour.set(css).toArray(data, 4 * id); data[4 * id + 3] = 0.8; }
      states.needsUpdate = true;
    }
    if (hover !== undefined) uniforms.hover.value = hover ?? -1;
    if (hoverColour) uniforms.hoverColour.value.set(hoverColour);
    if (field !== undefined) uniforms.field.value = field;
    if (range) scalar.set('speed', range);
    if (limit !== undefined) uniforms.limit.value = limit ?? Infinity;
    if (next !== undefined) bend(next);
  }
  set({ theme: 'dark', ...options });

  return {
    object, set,
    probe(raycaster) {
      mesh.updateWorldMatrix(true, false);
      const [hit] = raycaster.intersectObject(mesh, false);
      if (!hit) return null;
      const { face: { a, b, c }, barycoord: { x, y, z } } = hit;
      return { faceId: faces[a], value: stress ? values[a] * x + values[b] * y + values[c] * z : null };
    },
    // where a point of the part is drawn: moved as the surface's nearest corner is
    drawn(at) {
      if (!deform) return at;
      let best = Infinity, near = 0;
      for (let i = 0; i < rest.length; i += 3) {
        const d = (rest[i] - at[0]) ** 2 + (rest[i + 1] - at[1]) ** 2 + (rest[i + 2] - at[2]) ** 2;
        if (d < best) { best = d; near = i; }
      }
      return at.map((v, k) => v + deform * moved[near + k]);
    },
    // where a drawn point is in the world, for the labels over the canvas
    world: (at) => object.localToWorld(new Vector3(...at)),
    dispose() {
      for (const item of [mesh, outline, ghost]) { item.geometry.dispose(); item.material.dispose(); }
      states.dispose();
      scalar.dispose();
    },
  };
}
