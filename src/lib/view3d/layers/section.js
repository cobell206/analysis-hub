// Slice the half-float volume textures and apply the same voxel sampling to cursor probes.
import {
  Color, Data3DTexture, DataUtils, DoubleSide, GLSL3, HalfFloatType, LinearFilter, Matrix4, Mesh, NearestFilter,
  PlaneGeometry, Ray, RedFormat, RGBAFormat, ShaderMaterial, UnsignedByteType, Vector2, Vector3,
} from 'three';
import { FIELDS, fieldRanges } from '../colormap.js';
import { scalarGLSL, scalarUniforms, setRange } from './scalar.js';

const rangeKey = (field) => field === 'T' ? 'air' : field;

const vertexShader = `
  uniform vec3 gridOrigin;
  uniform vec3 gridExtent;
  out vec3 grid;
  out vec2 planeUV;

  void main() {
    grid = (position - gridOrigin) / gridExtent;
    planeUV = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = `
  precision highp sampler3D;
  uniform sampler3D flow;
  uniform sampler3D pressure;
  uniform sampler3D solid;
  uniform int field;
  uniform float inletTemperature;
  uniform vec2 solidRange;
  uniform bool cellMode;
  uniform vec3 neutral;
  uniform vec3 ink;
  in vec3 grid;
  in vec2 planeUV;
  ${scalarGLSL}

  void main() {
    vec3 dx = dFdx(grid), dy = dFdy(grid);
    vec2 uvX = dFdx(planeUV), uvY = dFdy(planeUV);
    vec2 pixel = vec2(length(vec2(uvX.x, uvY.x)), length(vec2(uvX.y, uvY.y)));
    vec2 rim = min(planeUV, 1.0 - planeUV) / max(pixel, vec2(0.000001));
    float frame = 1.0 - smoothstep(0.65, 1.15, min(rim.x, rim.y));

    float mask = texture(solid, grid).r;
    float maskSlope = length(vec2(dFdx(mask), dFdy(mask)));
    float outline = 0.0;
    if (cellMode) {
      vec2 a = vec2(texture(solid, grid - 0.5 * dx).r, texture(solid, grid - 0.5 * dy).r);
      vec2 b = vec2(texture(solid, grid + 0.5 * dx).r, texture(solid, grid + 0.5 * dy).r);
      outline = max(abs(a.x - b.x), abs(a.y - b.y));
    } else if (maskSlope > 0.0) {
      outline = 1.0 - smoothstep(0.25, 0.75, abs(mask - 0.5) / maskSlope);
    }

    vec3 colour = neutral;
    if (field == 0) {
      colour = scalarColour(texture(flow, grid).a + inletTemperature, mask < 0.5 ? valueRange : solidRange);
    } else if (mask < 0.5) {
      float value = field == 1 ? length(texture(flow, grid).xyz) : texture(pressure, grid).r;
      colour = scalarColour(value);
    }
    fragment = linearToOutputTexel(vec4(mix(colour, ink, max(outline, frame)), 1.0));
  }
`;

function texture3d(data, dims, format, type) {
  const texture = new Data3DTexture(data, ...dims);
  texture.format = format;
  texture.type = type;
  return texture;
}

// Work in voxel-centre coordinates and clamp at the ends just like a clamp-to-edge texture.
function sample(volume, point, field, Tin, cells) {
  const { dims, rgba, pressure, solid } = volume;
  const grid = point.map((v, k) => Math.max(0, Math.min(dims[k] - 1, cells ? Math.floor(v + 0.5) : v)));
  const low = grid.map(Math.floor), high = low.map((v, k) => Math.min(v + 1, dims[k] - 1));
  const fraction = grid.map((v, k) => v - low[k]);
  const read = DataUtils.fromHalfFloat;
  let x = 0, y = 0, z = 0, mask = 0;
  for (let corner = 0; corner < 8; corner++) {
    const i = low.map((v, k) => corner & (1 << k) ? high[k] : v);
    const weight = fraction.reduce((a, v, k) => a * (corner & (1 << k) ? v : 1 - v), 1);
    if (weight === 0) continue;
    const n = i[0] + dims[0] * (i[1] + dims[1] * i[2]), j = 4 * n;
    mask += weight * solid[n];
    if (field === 'T') x += weight * read(rgba[j + 3]);
    else if (field === 'speed') {
      x += weight * read(rgba[j]);
      y += weight * read(rgba[j + 1]);
      z += weight * read(rgba[j + 2]);
    } else if (field === 'p') x += weight * read(pressure[n]);
  }
  if (field === 'solid') return mask >= 127.5;
  if (field === 'T') return Tin + x;
  if (mask >= 127.5) return null;
  return field === 'speed' ? Math.hypot(x, y, z) : x;
}

export function sectionLayer(viewJson, volume, { axis = 'y', at = 0.5, field = 'speed', range, solidRange,
  cells = false, theme = 'dark', onMove } = {}) {
  const { volume: { origin, spacing } } = viewJson, { dims } = volume;
  const gridLo = origin.map((v) => v - spacing / 2), gridSpan = dims.map((v) => v * spacing);
  // In heat the section ends at the duct walls, inside the padded texture. Drag uses the sampled volume.
  const useGrid = viewJson.physics === 'drag';
  const lo = useGrid ? gridLo : viewJson.box.lo;
  const span = useGrid ? gridSpan : viewJson.box.hi.map((v, k) => v - lo[k]);
  const defaults = fieldRanges(viewJson, volume), Tin = defaults.air?.[0];
  const available = (name) => name === 'p' || (name === 'T' && defaults.air) ? name : 'speed';
  if (available(field) !== field) { field = 'speed'; range = undefined; }
  const key = rangeKey(field);
  const scalar = scalarUniforms(FIELDS[key].map, range ?? defaults[key]);
  const flow = texture3d(volume.rgba, dims, RGBAFormat, HalfFloatType);
  const pressure = texture3d(volume.pressure, dims, RedFormat, HalfFloatType);
  const solid = texture3d(volume.solid, dims, RedFormat, UnsignedByteType);
  const textures = [flow, pressure, solid];
  const uniforms = {
    ...scalar.uniforms, flow: { value: flow }, pressure: { value: pressure }, solid: { value: solid },
    gridOrigin: { value: new Vector3(...gridLo) }, gridExtent: { value: new Vector3(...gridSpan) },
    field: { value: 1 }, inletTemperature: { value: Tin ?? 0 }, cellMode: { value: cells }, solidRange: { value: new Vector2() },
    neutral: { value: new Color() }, ink: { value: new Color() },
  };
  const material = new ShaderMaterial({ glslVersion: GLSL3, side: DoubleSide, toneMapped: false,
    uniforms, vertexShader, fragmentShader });
  const geometry = new PlaneGeometry(1, 1), object = new Mesh(geometry, material);
  const { position, uv } = geometry.attributes, corner = [0, 0, 0];
  const ray = new Ray(), inverse = new Matrix4(), offset = new Vector3();
  let k, grab;

  function place(next) {
    at = Math.max(0, Math.min(1, next));
    const u = (k + 1) % 3, v = (k + 2) % 3;
    corner[k] = lo[k] + span[k] * at;
    for (let i = 0; i < position.count; i++) {
      corner[u] = lo[u] + span[u] * uv.getX(i);
      corner[v] = lo[v] + span[v] * uv.getY(i);
      position.setXYZ(i, ...corner);
    }
    position.needsUpdate = true;
    geometry.computeBoundingSphere();
  }

  function set(options = {}) {
    const nextAxis = options.axis ?? axis, nextAt = options.at ?? at;
    const requestedField = options.field ?? field, nextField = available(requestedField);
    if (requestedField !== nextField) range = undefined;
    else if (Object.hasOwn(options, 'range') || nextField !== field) range = options.range;
    if (Object.hasOwn(options, 'solidRange')) solidRange = options.solidRange;
    field = nextField;
    cells = options.cells ?? cells;
    theme = options.theme ?? theme;
    uniforms.field.value = field === 'T' ? 0 : field === 'speed' ? 1 : 2;
    uniforms.cellMode.value = cells;
    uniforms.neutral.value.setHex(theme === 'light' ? 0xa5a3ad : 0x78808b);
    uniforms.ink.value.setHex(theme === 'light' ? 0x50485b : 0x252d39);
    const key = rangeKey(field);
    scalar.set(FIELDS[key].map, range ?? defaults[key]);
    if (defaults.air) setRange(uniforms.solidRange.value, solidRange ?? defaults.T ?? defaults.air);
    const filter = cells ? NearestFilter : LinearFilter;
    for (const texture of textures) {
      if (texture.version && texture.minFilter === filter) continue;
      texture.minFilter = texture.magFilter = filter;
      texture.needsUpdate = true;
    }
    if (k === undefined || nextAxis !== axis || nextAt !== at) {
      if (nextAxis !== axis) grab = null;
      axis = nextAxis;
      k = 'xyz'.indexOf(axis);
      place(nextAt);
    }
  }
  set();

  function hitAt(raycaster) {
    object.updateWorldMatrix(true, false);
    const [hit] = raycaster.intersectObject(object, false);
    return hit ? object.worldToLocal(hit.point).setComponent(k, position.getComponent(0, k)) : null;
  }

  return {
    object, set,
    probe(raycaster) {
      const point = hitAt(raycaster);
      if (!point) return null;
      const at = point.toArray(), grid = at.map((v, i) => (v - origin[i]) / spacing);
      const value = sample(volume, grid, field, Tin, cells);
      // A temperature section colours the air and the part on their own scales: a reading belongs to its cell's.
      const scale = field === 'T' && !sample(volume, grid, 'solid', Tin, cells) ? 'air' : field;
      return Number.isFinite(value) ? { value, at, field: scale } : null;
    },
    pointer: {
      down(raycaster) {
        const point = hitAt(raycaster);
        grab = point && { point, at };
        return Boolean(point);
      },
      move(raycaster) {
        if (!grab) return;
        object.updateWorldMatrix(true, false);
        ray.copy(raycaster.ray).applyMatrix4(inverse.copy(object.matrixWorld).invert());
        // Find the closest point on the axis through the original grab, so the plane never jumps on pickup.
        const projection = ray.direction.getComponent(k), denominator = 1 - projection ** 2;
        if (denominator < 1e-6) return;
        offset.subVectors(ray.origin, grab.point);
        const slide = (offset.getComponent(k) - projection * ray.direction.dot(offset)) / denominator;
        const next = Math.max(0, Math.min(1, grab.at + slide / span[k]));
        if (Math.abs(next - at) < 1e-10) return;
        place(next);
        onMove?.(at);
      },
      up() { grab = null; },
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      scalar.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
