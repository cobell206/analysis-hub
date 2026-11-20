// Mark the surface maximum with a settling pulse and a dimmer ring through occluding geometry.
import { Color, GLSL3, GreaterDepth, Group, Mesh, PlaneGeometry, ShaderMaterial } from 'three';
import { reducedMotion } from './scalar.js';

export function hotspotLayer(viewJson, { theme = 'dark' } = {}) {
  const hottest = viewJson.surface?.hottest;
  if (viewJson.physics === 'drag' || !hottest) return { object: new Group(), dispose() {} };
  const { lo, hi } = viewJson.focus ?? viewJson.box;
  const geometry = new PlaneGeometry(2, 2), radius = Math.max(...hi.map((v, k) => v - lo[k])) * 0.012;
  const uniforms = { radius: { value: radius }, ringOpacity: { value: 1 },
    rim: { value: new Color() }, fill: { value: new Color() } };
  const material = new ShaderMaterial({
    glslVersion: GLSL3, toneMapped: false, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, uniforms,
    vertexShader: `
      uniform float radius;
      out vec2 mark;

      void main() {
        vec4 p = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        p.xy += position.xy * radius;
        mark = position.xy;
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      uniform float ringOpacity;
      uniform vec3 rim;
      uniform vec3 fill;
      in vec2 mark;
      out vec4 fragment;

      void main() {
        float ring = length(mark);
        float pixel = fwidth(ring);
        float alpha = smoothstep(0.54 - pixel, 0.54 + pixel, ring)
          * (1.0 - smoothstep(0.91 - pixel, 0.91 + pixel, ring));
        float ink = smoothstep(0.62 - pixel, 0.62 + pixel, ring)
          * (1.0 - smoothstep(0.82 - pixel, 0.82 + pixel, ring));
        vec3 colour = mix(rim, fill, ink);
        fragment = linearToOutputTexel(vec4(colour, alpha * ringOpacity));
      }
    `,
  });
  const object = new Mesh(geometry, material);
  object.position.fromArray(hottest.at);
  object.frustumCulled = false;
  object.renderOrder = 2;
  // The two depth comparisons are complementary, so the ring blends once per pixel.
  const occluded = material.clone();
  occluded.depthFunc = GreaterDepth;
  occluded.uniforms = { ...uniforms, ringOpacity: { value: 0.55 } };
  const hidden = new Mesh(geometry, occluded);
  hidden.frustumCulled = false;
  hidden.renderOrder = 1;
  object.add(hidden);

  function set(options = {}) {
    theme = options.theme ?? theme;
    if (theme === 'light') {
      uniforms.rim.value.setHex(0x19232c);
      uniforms.fill.value.setHex(0xffdf9a);
    } else {
      uniforms.rim.value.setRGB(0.022, 0.029, 0.045);
      uniforms.fill.value.setRGB(1, 0.92, 0.68);
    }
  }
  set();
  const duration = 0.65;
  let elapsed = reducedMotion()?.matches ? duration : 0;

  return {
    object, set,
    tick(dt) {
      if (elapsed >= duration) return false;
      elapsed = Math.min(duration, elapsed + dt);
      const phase = elapsed / duration;
      uniforms.radius.value = radius * (1 + 0.48 * Math.sin(Math.PI * phase) * (1 - phase));
      return elapsed < duration;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      occluded.dispose();
    },
  };
}
