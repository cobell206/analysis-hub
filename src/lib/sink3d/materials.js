// The heat sink view's materials. A surface looks its temperature up in the legend's own ramp (lib/heat) at every
// pixel, so a color on the metal is the color on the legend: the light only scales it (its hue and saturation kept)
// and lifts it a little toward white where it falls full on. No tone mapping and no color conversion: the ramp's
// bytes are the screen's.
import { DataTexture, LinearFilter, ShaderMaterial, Vector2, Vector3, Vector4 } from 'three';
import { HEAT_LUT } from '../heat.js';

export function heatTexture() {
  const t = new DataTexture(new Uint8Array(HEAT_LUT.flatMap(([r, g, b]) => [r, g, b, 255])), HEAT_LUT.length, 1);
  t.minFilter = t.magFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

// the slice: what is past the plane toward the viewer is left out (xyz its normal, w its distance)
const CUT = 'uniform vec4 cut;\nvarying vec3 vAt;\nvoid cutAway() { if (dot(vAt, cut.xyz) > cut.w + 1e-4) discard; }\n';
export const NO_CUT = new Vector4(0, 0, 0, 1);
const PLACE = 'vAt = position; vNormal = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);';

// uniforms shared by every surface: { ramp, range (lo, hi) }
export function metalMaterial(shared) {
  return new ShaderMaterial({
    uniforms: { ...shared, cut: { value: NO_CUT.clone() } },
    vertexShader: `attribute float temp; attribute float shade; varying float vTemp; varying float vShade; varying vec3 vNormal; varying vec3 vAt;
      void main() { vTemp = temp; vShade = shade; ${PLACE} }`,
    fragmentShader: `uniform sampler2D ramp; uniform vec2 range; varying float vTemp; varying float vShade; varying vec3 vNormal;
      ${CUT}
      // the light comes from over the viewer's left shoulder at any turn
      const vec3 LIGHT = vec3(-0.40, 0.76, 0.51);
      void main() {
        cutAway();
        float u = clamp((vTemp - range.x) / (range.y - range.x), 0.0, 1.0);
        vec3 color = texture2D(ramp, vec2((u * 255.0 + 0.5) / 256.0, 0.5)).rgb;
        float lit = dot(normalize(vNormal), LIGHT) * 0.5 + 0.5;
        color *= mix(0.84, 1.0, smoothstep(0.1, 0.8, lit)) * mix(0.75, 1.0, vShade);
        color = mix(color, vec3(1.0), 0.08 * smoothstep(0.8, 1.0, lit) * vShade);
        gl_FragColor = vec4(color, 1.0);
      }`,
  });
}

// The sink as a pale ghost round the coolant: its nearest faces only (depth first, then the color once)
export function ghostMaterials() {
  const uniforms = { cut: { value: NO_CUT.clone() }, color: { value: new Vector3() }, opacity: { value: 0.3 } };
  const make = (extra) => new ShaderMaterial({
    uniforms, vertexShader: `varying vec3 vNormal; varying vec3 vAt; void main() { ${PLACE} }`,
    fragmentShader: `uniform vec3 color; uniform float opacity; varying vec3 vNormal;
      ${CUT}
      void main() { cutAway(); float face = abs(normalize(vNormal).z); gl_FragColor = vec4(color, opacity * mix(1.5, 0.8, face)); }`,
    transparent: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, ...extra,
  });
  return { depth: make({ colorWrite: false }), color: make({ depthWrite: false }), uniforms };
}

// gone before the view's own edge, so nothing loose is cut off there (view: its size and the pixel ratio)
const EDGE = 'uniform vec3 view;\nfloat edge() { vec2 at = gl_FragCoord.xy / view.z, room = min(at, view.xy - at); return smoothstep(0.0, 36.0, min(room.x, room.y)); }\n';

export function flowMaterial() {
  return new ShaderMaterial({
    uniforms: { cut: { value: NO_CUT.clone() }, range: { value: new Vector2(0, 1) }, cool: { value: new Vector3() }, warm: { value: new Vector3() }, view: { value: new Vector3() }, drift: { value: 0 }, period: { value: 60 }, opacity: { value: 1 } },
    vertexShader: `attribute float temp; attribute float along; attribute float fade; attribute vec2 way; varying float vTemp; varying float vAlong; varying float vFade; varying vec3 vNormal; varying vec3 vAt;
      void main() { vTemp = temp; vAlong = along; vFade = fade; ${PLACE} vAt = vec3(position.x, way); }`,
    fragmentShader: `uniform vec2 range; uniform vec3 cool; uniform vec3 warm; uniform float drift; uniform float period; uniform float opacity;
      varying float vTemp; varying float vAlong; varying float vFade; varying vec3 vNormal;
      ${CUT}
      ${EDGE}
      void main() {
        cutAway();
        float u = clamp((vTemp - range.x) / (range.y - range.x), 0.0, 1.0);
        vec3 color = sqrt(mix(cool * cool, warm * warm, u));
        color *= mix(0.8, 1.0, smoothstep(0.1, 0.9, dot(normalize(vNormal), vec3(-0.40, 0.76, 0.51)) * 0.5 + 0.5));
        // a soft pulse every period along the line, which drifts while the run plays
        float pulse = 0.5 + 0.5 * cos(6.2831853 * (vAlong - drift) / period);
        gl_FragColor = vec4(color, 0.88 * opacity * vFade * edge() * mix(0.55, 1.0, pulse));
      }`,
    transparent: true, depthWrite: false,
  });
}

// The sink's shadow on a level sheet under it: the base's outline blurred, worked out exactly for a rectangle, once
// tight under the base and once wide and thrown to the side.
export function shadowMaterial() {
  return new ShaderMaterial({
    uniforms: { color: { value: new Vector3() }, opacity: { value: 0 }, box: { value: new Vector4() }, throwBy: { value: new Vector2() }, blur: { value: new Vector2(1, 1) }, view: { value: new Vector3() } },
    vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 color; uniform float opacity; uniform vec4 box; uniform vec2 throwBy; uniform vec2 blur; varying vec2 vAt;
      ${EDGE}
      // the integral of a bell curve, to within a percent
      vec2 bell(vec2 v) { return 1.0 / (1.0 + exp(-1.7 * v)); }
      float under(vec2 p, float s) { vec2 a = bell((p - box.xy) / s) - bell((p - box.zw) / s); return a.x * a.y; }
      void main() {
        float a = opacity * edge() * (0.45 * under(vAt, blur.x) + 0.55 * under(vAt - throwBy, blur.y));
        // half a step of noise, so the fade shows no rings
        a += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 128.0 * step(0.002, a);
        gl_FragColor = vec4(color, max(a, 0.0));
      }`,
    transparent: true, depthWrite: false,
  });
}
