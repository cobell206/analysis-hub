// Draw the solved part with per-vertex temperature and pick the same interpolated values.
import {
  BufferAttribute, BufferGeometry, EdgesGeometry, GLSL3, Group, LineBasicMaterial, LineSegments, Mesh, ShaderMaterial,
} from 'three';
import { scalarGLSL, scalarUniforms } from './scalar.js';

export function surfaceLayer(viewJson, surface, { range, map = 'heat' } = {}) {
  const scalar = scalarUniforms(map, range ?? viewJson.surface.T);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(surface.positions, 3));
  geometry.setAttribute('temperature', new BufferAttribute(surface.temperature, 1));
  geometry.setIndex(new BufferAttribute(surface.indices, 1));
  const material = new ShaderMaterial({
    glslVersion: GLSL3, toneMapped: false, uniforms: scalar.uniforms,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    vertexShader: `
      in float temperature;
      out float value;
      out vec3 viewPosition;

      void main() {
        value = temperature;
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
      scalar.set(map, range ?? viewJson.surface.T);
    },
    probe(raycaster) {
      mesh.updateWorldMatrix(true, false);
      const [hit] = raycaster.intersectObject(mesh, false);
      if (!hit) return null;
      const { face: { a, b, c }, barycoord: { x, y, z } } = hit, T = surface.temperature;
      return { value: T[a] * x + T[b] * y + T[c] * z, at: mesh.worldToLocal(hit.point).toArray(), field: 'T' };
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
