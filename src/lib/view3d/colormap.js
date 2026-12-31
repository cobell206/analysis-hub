// Shared field ranges and colour ramps for result shaders and legends, with readable tick spacing.
import { DataUtils } from 'three';
import { HEAT_LUT, HEAT_STOPS } from '../heat.js';

export const FIELDS = {
  T: { map: 'heat', unit: '°C', label: 'Part' },
  air: { map: 'heat', unit: '°C', label: 'Air' },
  cp: { map: 'cp', unit: '', label: 'Cp' },
  speed: { map: 'speed', unit: 'm/s', label: 'Speed' },
  p: { map: 'pressure', unit: 'Pa', label: 'Pressure' },
};

// The air's default upper bound. The hottest air voxel touches a fin and is nearly as hot as the part, so a range
// up to it leaves the stream one flat colour; this takes the 90th percentile of the air that is warmed at all (above
// 2% of the hottest rise), from a histogram. A handful of voxels (tests, tiny volumes) keep their maximum.
const airRise = new WeakMap();
function warmAirRise(volume) {
  if (!airRise.has(volume)) {
    const { rgba, solid } = volume, rise = (i) => DataUtils.fromHalfFloat(rgba[4 * i + 3]);
    let hottest = -Infinity;
    for (let i = 0; i < solid.length; i++) {
      if (solid[i]) continue;
      const r = rise(i);
      if (Number.isFinite(r) && r > hottest) hottest = r;
    }
    let upper = Number.isFinite(hottest) ? hottest : 0;
    if (upper > 0) {
      const bins = new Uint32Array(1024), floor = 0.02 * hottest, width = (hottest - floor) / bins.length;
      let warm = 0;
      for (let i = 0; i < solid.length; i++) {
        if (solid[i]) continue;
        const r = rise(i);
        if (!(r > floor)) continue;
        bins[Math.min(bins.length - 1, Math.floor((r - floor) / width))]++; warm++;
      }
      if (warm >= 64) {
        let seen = 0, k = 0;
        while (k < bins.length - 1 && (seen += bins[k]) < 0.9 * warm) k++;
        upper = floor + (k + 1) * width;
      }
    }
    airRise.set(volume, upper);
  }
  return airRise.get(volume);
}

export function speedRange({ physics, U }, max) {
  return [0, physics === 'drag' && Number.isFinite(U) && U > 0 ? 1.5 * U : max];
}

export function fieldRanges(viewJson, volume) {
  const { physics, Tin, surface, volume: fields } = viewJson;
  const speed = speedRange(viewJson, fields.speed.max);
  if (physics === 'drag') return { cp: [-1, 1], speed, p: [fields.p.min, fields.p.max] };
  const a = Math.max(Math.abs(fields.p.min), Math.abs(fields.p.max));
  const T = surface?.T;
  return { ...(T && { T: [T.min, T.max] }),
    ...(fields.T && Number.isFinite(Tin) && { air: [Tin, Tin + warmAirRise(volume)] }), speed, p: [-a || 0, a] };
}

// A stress past the yield strength, on the part and on its scale, as server/fea/picture.js draws it.
export const OVER = '#ff408c';

// Samples every 16 entries from Matplotlib's viridis, including its final entry.
const VIRIDIS = ['#440154', '#48186a', '#472d7b', '#424086', '#3b528b', '#33638d', '#2c728e', '#26828e',
  '#21918c', '#1fa088', '#28ae80', '#3fbc73', '#5ec962', '#84d44b', '#addc30', '#d8e219', '#fde725'];
export const MAPS = Object.freeze({
  heat: Object.freeze([...HEAT_STOPS]),
  speed: Object.freeze(VIRIDIS),
  // The two extremes have matching relative luminance.
  pressure: Object.freeze(['#355eaf', '#f4f4f4', '#a53e46']),
  // Equal steps in OKLab lightness and chroma on each side of the neutral grey.
  cp: Object.freeze(['#085a9b', '#3b6c9d', '#5e7d9f', '#7e8e9f', '#9e9e9e', '#9f8581', '#9c6c64', '#985348', '#91362a']),
});

const rgb = (hex) => hex.slice(1).match(/../g).map((c) => parseInt(c, 16));
const linear = (v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const srgb = (v) => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const luminance = (rgb) => [0.2126, 0.7152, 0.0722].reduce((sum, w, k) => sum + w * linear(rgb[k] / 255), 0);

const speed = VIRIDIS.map(rgb);
const linearStops = (name) => MAPS[name].map((hex) => rgb(hex).map((v) => linear(v / 255)));
const pressure = linearStops('pressure'), cp = linearStops('cp');
const tables = Object.fromEntries(Object.keys(MAPS).map((name) => {
  const data = new Uint8Array(256 * 4);
  let previous = 0;
  for (let i = 0; i < 256; i++) {
    let channels = HEAT_LUT[i];
    if (name === 'speed') {
      const k = Math.floor(i / 16);
      channels = mix(speed[k], speed[k + 1], (i - k * 16) / (k === 15 ? 15 : 16));
    } else if (name === 'pressure') {
      const u = i / 255 * 2, k = Math.min(Math.floor(u), 1);
      channels = mix(pressure[k], pressure[k + 1], u - k).map((v) => 255 * srgb(v));
    } else if (name === 'cp') {
      // Both texels around zero are grey, so texture filtering stays neutral there.
      const u = (i < 128 ? i : i - 1) / 254 * 8, k = Math.min(Math.floor(u), 7);
      channels = mix(cp[k], cp[k + 1], u - k).map((v) => 255 * srgb(v));
    }
    const bytes = channels.map(Math.round);
    if (name === 'speed') {
      // Rounding the channels separately can reverse a small lightness step.
      if (luminance(bytes) < previous) bytes[1]++;
      previous = luminance(bytes);
    }
    data.set([...bytes, 255], i * 4);
  }
  return [name, data];
}));

export function lut(name) {
  if (!Object.hasOwn(tables, name)) throw new Error(`Unknown colour map: ${name}.`);
  return tables[name].slice();
}

export const zeroCentred = (name) => name === 'cp' || name === 'pressure';

const gradients = new Map();
export function css(name, range) {
  const [lo, hi] = range ?? [];
  const centred = zeroCentred(name) && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && lo !== -hi;
  const key = centred ? `${lo},${hi}` : '';
  if (gradients.get(name)?.key !== key) {
    const data = lut(name), stops = [];
    for (let i = 0; i < 256; i++) {
      const u = i / 255;
      let position = u;
      if (centred) {
        // Keep only the sides that occur in the range. Stops outside the bar still define its end colours.
        if (u < 0.5 ? lo >= 0 : hi <= 0) continue;
        const value = u < 0.5 ? (1 - 2 * u) * Math.min(lo, 0) : (2 * u - 1) * Math.max(hi, 0);
        position = (value - lo) / (hi - lo);
      }
      const [r, g, b] = data.subarray(i * 4, i * 4 + 3);
      stops.push(`rgb(${r} ${g} ${b}) ${(position * 100).toFixed(5)}%`);
    }
    gradients.set(name, { key, gradient: `linear-gradient(90deg in srgb-linear, ${stops.join(', ')})` });
  }
  return gradients.get(name).gradient;
}

// Choose a decimal step near the requested density and keep labels inside the colour scale.
export function niceTicks(min, max, n = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return [];
  if (min === max) return [min];
  const rough = (max - min) / Math.max(1, n - 1), power = 10 ** Math.floor(Math.log10(rough));
  if (!(power > 0) || !Number.isFinite(power)) return [min, max];
  const step = [1, 2, 2.5, 5, 10].map((v) => v * power)
    .reduce((a, b) => Math.abs(Math.log(b / rough)) < Math.abs(Math.log(a / rough)) ? b : a);
  const first = Math.ceil(min / step - 1e-10), last = Math.floor(max / step + 1e-10);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return [min, max];
  const ticks = [];
  for (let i = first; i <= last; i++) {
    const value = Number((i * step).toPrecision(15)) || 0;
    if (value >= min && value <= max && value > (ticks.at(-1) ?? -Infinity)) ticks.push(value);
  }
  return ticks.length ? ticks : [min, max];
}
