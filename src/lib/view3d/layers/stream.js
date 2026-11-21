// Batch the flow paths into screen-width ribbons, with pulses phase-locked to the stored travel times.
import { BufferAttribute, BufferGeometry, DoubleSide, GLSL3, Matrix4, Mesh, ShaderMaterial, Vector2, Vector4 } from 'three';
import { FIELDS, speedRange } from '../colormap.js';
import { reducedMotion, scalarGLSL, scalarUniforms } from './scalar.js';

function ribbonGeometry({ lines, points, offsets, positions, time, speed, temperature }) {
  const position = new Float32Array(6 * points), previous = new Float32Array(6 * points);
  const next = new Float32Array(6 * points), samples = new Float32Array(8 * points), progress = new Float32Array(2 * points);
  let segments = 0;
  for (let i = 0; i < lines; i++) segments += Math.max(0, offsets[i + 1] - offsets[i] - 1);
  const Index = 2 * points > 65536 ? Uint32Array : Uint16Array, index = new Index(6 * segments);
  let cursor = 0;
  for (let i = 0; i < lines; i++) {
    const first = offsets[i], last = offsets[i + 1] - 1, seed = (i * 0.61803398875) % 1;
    let length = 0;
    for (let j = first; j <= last; j++) {
      const a = 3 * Math.max(first, j - 1), b = 3 * j, c = 3 * Math.min(last, j + 1);
      length += Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1],
        positions[b + 2] - positions[a + 2]);
      for (let side = 0; side < 2; side++) {
        const v = 2 * j + side, p = 3 * v, s = 4 * v;
        for (let k = 0; k < 3; k++) {
          position[p + k] = positions[b + k];
          previous[p + k] = positions[a + k];
          next[p + k] = positions[c + k];
        }
        samples[s] = time[j];
        samples[s + 1] = speed[j];
        samples[s + 2] = temperature?.[j] ?? 0;
        samples[s + 3] = seed;
        progress[v] = length;
      }
      if (j < last) {
        const v = 2 * j;
        index[cursor++] = v;
        index[cursor++] = v + 1;
        index[cursor++] = v + 2;
        index[cursor++] = v + 1;
        index[cursor++] = v + 3;
        index[cursor++] = v + 2;
      }
    }
    if (length > 0) {
      for (let v = 2 * first; v < 2 * last; v++) progress[v] /= length;
      progress[2 * last] = progress[2 * last + 1] = 1;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('previous', new BufferAttribute(previous, 3));
  geometry.setAttribute('next', new BufferAttribute(next, 3));
  geometry.setAttribute('samples', new BufferAttribute(samples, 4));
  geometry.setAttribute('progress', new BufferAttribute(progress, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

const vertexShader = `
  uniform vec2 viewportSize;
  uniform mat4 mvp;
  in vec3 previous;
  in vec3 next;
  in vec4 samples;
  in float progress;
  out vec3 fields;
  out float across;
  out float along;
  flat out float seed;

  vec2 unit(vec2 d) {
    float size = length(d);
    return size > 0.0 ? d / size : vec2(0.0);
  }

  void main() {
    vec4 a = mvp * vec4(previous, 1.0);
    vec4 b = mvp * vec4(position, 1.0);
    vec4 c = mvp * vec4(next, 1.0);
    // Homogeneous differences give screen directions even when an adjacent point is behind the eye.
    vec2 before = unit((b.xy * a.w - a.xy * b.w) * viewportSize);
    vec2 after = unit((c.xy * b.w - b.xy * c.w) * viewportSize);
    vec2 join = unit(before + after);
    if (dot(join, join) == 0.0) join = after;
    vec2 normal = vec2(-join.y, join.x);
    float miter = 1.0 / max(0.5, max(dot(join, before), dot(join, after)));
    across = (gl_VertexID % 2 == 0) ? -1.0 : 1.0;
    b.xy += across * miter * normal * (1.9 / viewportSize) * b.w;
    gl_Position = b;
    fields = samples.xyz;
    along = progress;
    seed = samples.w;
  }
`;

const fragmentShader = `
  uniform bool showTemperature;
  uniform bool moving;
  uniform float clock;
  uniform float period;
  uniform float headLength;
  uniform float freeStream;
  uniform bool lightTheme;
  in vec3 fields;
  in float across;
  in float along;
  flat in float seed;
  ${scalarGLSL}

  void main() {
    float pulse = 0.0;
    if (moving) {
      float phase = fract((fields.x - clock) / period + seed);
      float width = 0.08;
      if (headLength > 0.0 && fields.y > 0.0) width = min(width, headLength / (fields.y * period));
      pulse = smoothstep(0.0, 0.8125 * width, phase) * (1.0 - smoothstep(0.8125 * width, width, phase));
    }
    vec3 colour = scalarColour(showTemperature ? fields.z : fields.y);
    if (lightTheme) {
      float luma = dot(colour, vec3(0.2126, 0.7152, 0.0722));
      vec3 comet = clamp(1.2 * (colour - luma) + 0.68 * luma, 0.0, 1.0);
      colour = mix(colour, comet, pulse);
    } else colour = mix(colour, vec3(1.0), 0.34 * pulse);
    float fade = smoothstep(0.0, 0.05, min(along, 1.0 - along));
    float alpha = mix(lightTheme ? 0.22 : 0.35, 0.9, pulse) * (1.0 - smoothstep(0.5, 1.0, abs(across))) * fade;
    if (freeStream > 0.0) {
      float deviation = abs(fields.y / freeStream - 1.0);
      alpha *= mix(0.15, 1.0, smoothstep(0.05, 0.30, deviation));
    }
    fragment = linearToOutputTexel(vec4(colour, alpha));
    fragment.rgb *= fragment.a;
  }
`;

const mapFor = (colour) => FIELDS[colour === 'T' ? 'air' : 'speed'].map;

export function streamLayer(viewJson, lines, { colour, range, animate = true,
  theme = 'dark' } = {}) {
  const geometry = ribbonGeometry(lines), motion = reducedMotion();
  const { physics, U, focus = viewJson.box, streamlines } = viewJson, drag = physics === 'drag';
  const freeStream = drag && Number.isFinite(U) && U > 0 ? U : 0;
  const Tin = drag ? undefined : viewJson.Tin;
  const canColourByTemperature = Number.isFinite(Tin) && Boolean(lines.temperature);
  const available = (name) => name === 'T' && canColourByTemperature ? 'T' : 'speed';
  colour ??= available('T');
  if (available(colour) !== colour) { colour = 'speed'; range = undefined; }
  // Keep the sample's 2.5 s pulse cycle and roughly 0.5 s frame crossing at the free-stream speed.
  const flowLength = freeStream && focus ? (focus.hi[0] - focus.lo[0]) * 1e-3 : 0;
  const playbackRate = flowLength > 0 ? flowLength / freeStream / 0.5 : streamlines.time.max / 2.5;
  const period = flowLength > 0 ? playbackRate * 2.5 : streamlines.time.max;
  const headLength = 0.4 * flowLength;
  let sampledAirRange;
  function rangeFor() {
    if (range) return range;
    if (colour !== 'T') return speedRange(viewJson, streamlines.speed.max);
    // The page supplies the voxel-based air range. Standalone paths can use their own temperatures.
    if (!sampledAirRange) {
      let hottest = Tin;
      for (const value of lines.temperature) hottest = Math.max(hottest, value);
      sampledAirRange = [Tin, hottest];
    }
    return sampledAirRange;
  }
  const scalar = scalarUniforms(mapFor(colour), rangeFor());
  const uniforms = {
    ...scalar.uniforms, viewportSize: { value: new Vector2(1, 1) }, showTemperature: { value: true },
    moving: { value: false }, clock: { value: 0 }, period: { value: period }, headLength: { value: headLength },
    freeStream: { value: freeStream }, lightTheme: { value: false }, mvp: { value: new Matrix4() },
  };
  // Test against opaque surfaces without letting one ribbon mask another.
  const material = new ShaderMaterial({
    glslVersion: GLSL3, side: DoubleSide, forceSinglePass: true, toneMapped: false, transparent: true,
    premultipliedAlpha: true, depthTest: true, depthWrite: false, uniforms, vertexShader, fragmentShader,
  });
  const object = new Mesh(geometry, material), viewport = new Vector4();
  object.frustumCulled = false;
  material.onBeforeRender = (renderer, scene, camera) => {
    renderer.getCurrentViewport(viewport);
    const dpr = renderer.getPixelRatio();
    uniforms.viewportSize.value.set(Math.max(1, viewport.z / dpr), Math.max(1, viewport.w / dpr));
    uniforms.mvp.value.multiplyMatrices(camera.projectionMatrix, object.modelViewMatrix);
  };

  function moving() {
    uniforms.moving.value = Boolean(animate && !motion?.matches && streamlines.time.max > 0 && geometry.index.count);
    return uniforms.moving.value;
  }

  function set(options = {}) {
    const requested = options.colour ?? colour, next = available(requested);
    if (requested !== next) range = undefined;
    else if (Object.hasOwn(options, 'range') || next !== colour) range = options.range;
    colour = next;
    animate = options.animate ?? animate;
    theme = options.theme ?? theme;
    scalar.set(mapFor(colour), rangeFor());
    uniforms.showTemperature.value = colour === 'T';
    uniforms.lightTheme.value = theme === 'light';
    moving();
  }
  set();

  return {
    object, set,
    tick(dt) {
      if (!moving()) return false;
      uniforms.clock.value = (uniforms.clock.value + dt * playbackRate) % period;
      return true;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      scalar.dispose();
    },
  };
}
