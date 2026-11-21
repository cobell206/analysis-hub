// Draw the solved part by its per-vertex scalar and pick the same interpolated values.
import {
  BufferAttribute, BufferGeometry, EdgesGeometry, GLSL3, Group, LineBasicMaterial, LineSegments, Mesh, ShaderMaterial,
} from 'three';
import { FIELDS } from '../colormap.js';
import { scalarGLSL, scalarUniforms } from './scalar.js';

export function surfaceLayer(viewJson, surface, { range, map } = {}) {
  const field = viewJson.physics === 'drag' || viewJson.surface?.field === 'cp' ? 'cp' : 'T';
  const bounds = field === 'cp' ? [-1, 1] : viewJson.surface?.T ?? [0, 1];
  const { temperature: values } = surface;
  map ??= FIELDS[field].map;
  const scalar = scalarUniforms(map, range ?? bounds);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(surface.positions, 3));
  geometry.setAttribute('vertexValue', new BufferAttribute(values, 1));
  geometry.setIndex(new BufferAttribute(surface.indices, 1));
  const material = new ShaderMaterial({
    glslVersion: GLSL3, toneMapped: false, depthTest: true, depthWrite: true, uniforms: scalar.uniforms,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    vertexShader: `
      in float vertexValue;
      out float value;
      out vec3 viewPosition;

      void main() {
        value = vertexValue;
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        viewPosition = p.xyz;
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      in float value;
      in vec3 viewPosition;
      ${scalarGLSL}

      void main() {
        vec3 normal = normalize(cross(dFdx(viewPosition), dFdy(viewPosition)));
        vec3 light = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(-viewPosition);
        float shade = 0.84 + 0.16 * abs(dot(normal, light));
        fragment = linearToOutputTexel(vec4(scalarColour(value) * shade, 1.0));
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  const edges = new EdgesGeometry(geometry, 30);
  const ink = new LineBasicMaterial({ color: 0x252727, transparent: true, opacity: 0.58, depthWrite: false,
    toneMapped: false });
  const object = new Group();
  object.add(mesh, new LineSegments(edges, ink));

  return {
    object,
    set(options = {}) {
      if (Object.hasOwn(options, 'range')) range = options.range;
      map = options.map ?? map;
      scalar.set(map, range ?? bounds);
    },
    probe(raycaster) {
      mesh.updateWorldMatrix(true, false);
      const [hit] = raycaster.intersectObject(mesh, false);
      if (!hit) return null;
      const { face: { a, b, c }, barycoord: { x, y, z } } = hit;
      return { value: values[a] * x + values[b] * y + values[c] * z, at: mesh.worldToLocal(hit.point).toArray(), field };
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      edges.dispose();
      ink.dispose();
      scalar.dispose();
    },
  };
}
