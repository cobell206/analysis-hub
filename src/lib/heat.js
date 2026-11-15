// The temperature colormap: one semantic-heat ramp (cool indigo through red and orange to pale yellow), its OKLab
// lightness rising monotonically from 0.36 to 0.92 so the order reads in grayscale and for color-blind readers. Every
// temperature field (solid and coolant alike) is drawn on one shared scale with its legend (features/thermal
// HeatLegend), so a fin and the fluid beside it compare directly. Interpolated in OKLab into a 256-step table.
export const HEAT_STOPS = ['#26357a', '#4b3a9e', '#7d3fa6', '#b2457f', '#de5a52', '#f2873a', '#f7b74a', '#fbe38f'];

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toLab(hex) {
  const n = parseInt(hex.slice(1), 16), r = lin((n >> 16 & 255) / 255), g = lin((n >> 8 & 255) / 255), b = lin((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function toRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const c = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return c.map((v) => Math.round(255 * Math.min(1, Math.max(0, gam(v)))));
}

const N = 256;
function makeLut(stops) {
  const labs = stops.map(toLab), out = new Array(N);
  for (let i = 0; i < N; i++) {
    const u = (i / (N - 1)) * (labs.length - 1), k = Math.min(labs.length - 2, Math.floor(u)), f = u - k;
    out[i] = toRgb(labs[k].map((v, j) => v + f * (labs[k + 1][j] - v)));
  }
  return out;
}
const gradient = (stops) => `linear-gradient(90deg, ${stops.map((c, i) => `${c} ${(i / (stops.length - 1) * 100).toFixed(1)}%`).join(', ')})`;
export const HEAT_LUT = makeLut(HEAT_STOPS);
const CSS = HEAT_LUT.map(([r, g, b]) => `rgb(${r},${g},${b})`);

// The color of temperature T on the scale lo..hi: [r, g, b], or a CSS color with heatCss.
export const heatIndex = (T, lo, hi) => Math.max(0, Math.min(N - 1, Math.round(((T - lo) / ((hi - lo) || 1)) * (N - 1))));
export const heatRgb = (T, lo, hi) => HEAT_LUT[heatIndex(T, lo, hi)];
export const heatCss = (T, lo, hi) => CSS[heatIndex(T, lo, hi)];
// The ramp as a CSS gradient, for the legend.
export const HEAT_GRADIENT = gradient(HEAT_STOPS);

// The flow speed colormap: slate blue (still) through teal to a pale green (fast), OKLab lightness rising
// monotonically from 0.39 to 0.86 so both ends stand off a dark and a light page, and the hues (253° to 128°) stay
// clear of the temperature ramp's indigo, red and yellow. For the CFD's velocity fields.
export const SPEED_STOPS = ['#24476e', '#1f6390', '#1a80a8', '#1e9db3', '#3cb7ac', '#78cc98', '#bbe08c'];
const SPEED_LUT = makeLut(SPEED_STOPS), SPEED_CSS = SPEED_LUT.map(([r, g, b]) => `rgb(${r},${g},${b})`);
export const speedCss = (v, lo, hi) => SPEED_CSS[heatIndex(v, lo, hi)];
export const speedRgb = (v, lo, hi) => SPEED_LUT[heatIndex(v, lo, hi)];
export const SPEED_GRADIENT = gradient(SPEED_STOPS);
// A shaded color: rgb times a light factor (0..1.2), for the 3D view's faces.
export const shade = ([r, g, b], f) => `rgb(${Math.min(255, r * f) | 0},${Math.min(255, g * f) | 0},${Math.min(255, b * f) | 0})`;
