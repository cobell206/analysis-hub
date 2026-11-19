// Share the shader's scalar-to-colour lookup and the lifetime of its small sRGB texture.
import { DataTexture, LinearFilter, SRGBColorSpace, Vector2 } from 'three';
import { lut } from '../colormap.js';

export const scalarGLSL = `
  uniform sampler2D colourMap;
  uniform vec2 valueRange;
  out vec4 fragment;

  vec3 scalarColour(float value, vec2 bounds) {
    float span = bounds.y - bounds.x;
    float u = clamp((value - bounds.x) / (span > 0.0 ? span : 1.0), 0.0, 1.0);
    return texture(colourMap, vec2((0.5 + 255.0 * u) / 256.0, 0.5)).rgb;
  }

  vec3 scalarColour(float value) {
    return scalarColour(value, valueRange);
  }
`;

export function setRange(vector, range) {
  vector.set(range[0] ?? range.min, range[1] ?? range.max);
}

export function scalarUniforms(map, range) {
  const uniforms = { colourMap: { value: null }, valueRange: { value: new Vector2() } };
  let current;
  const dispose = () => uniforms.colourMap.value?.dispose();
  function set(name, range) {
    if (current !== name) {
      const texture = new DataTexture(lut(name), 256, 1);
      texture.colorSpace = SRGBColorSpace;
      texture.minFilter = texture.magFilter = LinearFilter;
      texture.needsUpdate = true;
      dispose();
      uniforms.colourMap.value = texture;
      current = name;
    }
    setRange(uniforms.valueRange.value, range);
  }
  set(map, range);
  return { uniforms, set, dispose };
}

export const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
