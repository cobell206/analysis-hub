// Orthographic surface pictures with two samples per axis and a depth test at each sample.
import { png, rect, text } from './pictureInk.js';
import { drawLabels } from './pictureLabels.js';

// The view3d speed ramp, sampled here so the server needs only Node's built-ins.
const stops = [0x440154, 0x48186a, 0x472d7b, 0x424086, 0x3b528b, 0x33638d, 0x2c728e, 0x26828e,
  0x21918c, 0x1fa088, 0x28ae80, 0x3fbc73, 0x5ec962, 0x84d44b, 0xaddc30, 0xd8e219, 0xfde725];
const over = 0xff408c, edge = 0x1d2329;
const channel = (rgb, shift) => rgb >> shift & 255;
const pack = (r, g, b) => Math.round(r) << 16 | Math.round(g) << 8 | Math.round(b);
const linear = (v) => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const luminance = (rgb) => 0.2126 * linear(rgb >> 16) + 0.7152 * linear(rgb >> 8 & 255) + 0.0722 * linear(rgb & 255);
function makeRamp() {
  const colours = [];
  let previous = 0;
  for (let i = 0; i < 256; i++) {
    const k = i >> 4, t = (i - 16 * k) / (k === 15 ? 15 : 16);
    const mix = (shift) => channel(stops[k], shift) * (1 - t) + channel(stops[k + 1], shift) * t;
    let rgb = pack(mix(16), mix(8), mix(0));
    // Match the house scale's correction for small reversals caused by rounding.
    if (luminance(rgb) < previous) rgb += 0x100;
    previous = luminance(rgb);
    colours.push(rgb);
  }
  return colours;
}
const ramp = makeRamp();

// Spread consecutive face numbers around the hue circle, keeping the colours muted.
function faceColour(id) {
  const angle = id * 2.39996323;
  return pack(155 + 49 * Math.cos(angle), 155 + 49 * Math.cos(angle - 2.0944), 155 + 49 * Math.cos(angle + 2.0944));
}

function shade(rgb, light) {
  return pack(Math.min(255, (rgb >> 16) * light), Math.min(255, (rgb >> 8 & 255) * light),
    Math.min(255, (rgb & 255) * light));
}

const views = {
  front: [0, 0], back: [180, 0], left: [-90, 0], right: [90, 0], top: [0, 90], bottom: [0, -90],
  iso: [-35, 27.4],
};

// Azimuth is in degrees from the front toward the right. Larger depth is closer.
function camera(view, up) {
  const [azimuth, elevation] = typeof view === 'object' ? [view?.azimuth, view?.elevation] : views[view] ?? [];
  if (!Number.isFinite(azimuth) || !Number.isFinite(elevation) || !['y', 'z'].includes(up))
    throw new Error('Invalid view or up axis');
  const a = azimuth * Math.PI / 180, e = elevation * Math.PI / 180;
  const s = Math.sin(a), c = Math.cos(a), h = Math.sin(e), d = Math.cos(e);
  return (x, y, z) => {
    const front = up === 'z' ? -y : z, vertical = up === 'z' ? z : y;
    const forward = x * s + front * c;
    return [x * c - front * s, forward * h - vertical * d, forward * d + vertical * h];
  };
}

function project(surface, image, { view, up, deform, field, range, yield: limit }) {
  const { positions, displacement, stress, triangles, faceIds } = surface;
  const n = positions?.length / 3;
  if (!n || !triangles?.length) throw new Error('Empty surface');
  if (!Number.isInteger(n) || triangles.length !== faceIds?.length * 3 || displacement?.length !== 3 * n ||
      stress?.length !== n || !Number.isFinite(deform)) throw new Error('Invalid surface or deformation');
  const rotate = camera(view, up), points = new Float64Array(3 * n), values = new Float64Array(n);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) {
    const j = 3 * i, dx = displacement[j], dy = displacement[j + 1], dz = displacement[j + 2];
    const [x, y, z] = rotate(positions[j] + deform * dx, positions[j + 1] + deform * dy, positions[j + 2] + deform * dz);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(stress[i]))
      throw new Error('Surface values must be finite');
    points[j] = x; points[j + 1] = y; points[j + 2] = z;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    const value = field === 'displacement' ? Math.hypot(dx, dy, dz) : stress[i];
    values[i] = value;
    min = Math.min(min, value); max = Math.max(max, value);
  }
  if (range !== undefined && (!Array.isArray(range) || range.length !== 2)) throw new Error('Invalid range');
  const [lo, hi] = range ?? [min, max];
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo || !Number.isFinite(hi - lo) ||
      (limit !== undefined && !Number.isFinite(limit))) throw new Error('Invalid range or yield');
  const { width, start, end } = image;
  const extent = Math.max((right - left) / width, (bottom - top) / (end - start));
  if (!(extent > 0)) throw new Error('Surface has no visible extent');
  const scale = 1.8 / extent, cx = (left + right) / 2, cy = (top + bottom) / 2;
  const origin = points[2];
  const screen = (x, y, z) => [(x - cx) * scale + width, (y - cy) * scale + start + end, (z - origin) * scale];
  for (let i = 0; i < points.length; i += 3)
    points.set(screen(points[i], points[i + 1], points[i + 2]), i);
  const threshold = field === 'stress' ? limit : undefined;
  const fraction = (value) => lo === hi ? 0.5 : Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
  const colour = (value) => value > threshold ? over : ramp[Math.round(255 * fraction(value))];
  return { points, values, colour, fraction, lo, hi, max, threshold, at: (point) => screen(...rotate(...point)) };
}

function raster(image, surface, data, field, highlight) {
  const { points, values, colour } = data, { triangles, faceIds } = surface;
  const stride = image.width * 2, count = stride * image.height * 2;
  const depth = new Float64Array(count).fill(-Infinity), owner = new Uint32Array(count);
  const rgb = new Uint32Array(count).fill(image.paper), normals = new Float64Array(triangles.length);
  const selected = new Set(highlight);
  for (let j = 0; j < triangles.length; j += 3) {
    const a = triangles[j], b = triangles[j + 1], c = triangles[j + 2];
    if (a >= values.length || b >= values.length || c >= values.length) throw new Error('Invalid triangle index');
    const x = points[3 * a], y = points[3 * a + 1], z = points[3 * a + 2];
    const bx = points[3 * b] - x, by = points[3 * b + 1] - y, bz = points[3 * b + 2] - z;
    const cx = points[3 * c] - x, cy = points[3 * c + 1] - y, cz = points[3 * c + 2] - z;
    const det = bx * cy - by * cx;
    if (Math.abs(det) < 1e-10) continue;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, length = Math.hypot(nx, ny, det);
    normals[j] = nx / length; normals[j + 1] = ny / length; normals[j + 2] = det / length;
    const id = faceIds[j / 3], marked = selected.has(id);
    const flat = field === 'faces' ? faceColour(id) : undefined;
    const light = 1 + 0.08 * (ny - nx) * Math.sign(det) / length + (marked ? 0.24 : 0);
    const value = values[a], dv = values[b] - value, dw = values[c] - value;
    const first = Math.ceil(y + Math.min(0, by, cy) - 0.5), last = Math.floor(y + Math.max(0, by, cy) - 0.5);
    for (let row = first; row <= last; row++) {
      const py = row + 0.5 - y;
      // Limit each row to the two intersected edges, especially for long, thin elements.
      const ab = py / by, ac = py / cy, bc = (py - by) / (cy - by);
      const start = ab >= 0 && ab <= 1 ? ab * bx : ac * cx;
      const end = bc > 0 && bc <= 1 ? bx + bc * (cx - bx) : ac * cx;
      const left = Math.ceil(x + Math.min(start, end) - 0.500000001);
      const right = Math.floor(x + Math.max(start, end) - 0.499999999);
      for (let col = left; col <= right; col++) {
        const px = col + 0.5 - x;
        const u = (px * cy - py * cx) / det, v = (py * bx - px * by) / det;
        if (u < -1e-10 || v < -1e-10 || u + v > 1 + 1e-10) continue;
        const i = row * stride + col, closer = z + u * bz + v * cz;
        if (closer <= depth[i]) continue;
        depth[i] = closer;
        owner[i] = j / 3 + 1;
        const base = flat ?? colour(value + u * dv + v * dw);
        rgb[i] = base === over ? over : shade(base, light);
      }
    }
  }
  return { stride, depth, owner, normals, rgb, faceIds, selected };
}

// Compare only visible neighbours so hidden creases and flat mesh diagonals leave no lines.
function crease(samples, i, other, dx, dy) {
  const { owner, normals, depth, faceIds, selected } = samples;
  if (owner[i] === owner[other]) return false;
  if (!owner[other]) return true;
  const a = 3 * (owner[i] - 1), b = 3 * (owner[other] - 1);
  const nx = normals[a], ny = normals[a + 1], nz = normals[a + 2];
  return nx * normals[b] + ny * normals[b + 1] + nz * normals[b + 2] < 0.94 ||
    Math.abs(nx * dx + ny * dy + nz * (depth[other] - depth[i])) > 0.5 ||
    (selected.size && selected.has(faceIds[a / 3]) !== selected.has(faceIds[b / 3]));
}

function resolve(image, samples) {
  const { rgb, stride, owner, faceIds, selected } = samples;
  for (let i = stride; i < rgb.length - stride; i++) {
    if (owner[i] && (crease(samples, i, i - 1, -1, 0) || crease(samples, i, i + 1, 1, 0) ||
        crease(samples, i, i - stride, 0, -1) || crease(samples, i, i + stride, 0, 1)))
      rgb[i] = selected.has(faceIds[owner[i] - 1]) ? 0xffffff : edge;
  }
  for (let y = image.start; y < image.end; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = 2 * (y * stride + x), a = rgb[i], b = rgb[i + 1], c = rgb[i + stride], d = rgb[i + stride + 1];
      const average = (shift) => (channel(a, shift) + channel(b, shift) + channel(c, shift) + channel(d, shift)) / 4;
      image.pixels[y * image.width + x] = pack(average(16), average(8), average(0));
    }
  }
}

const number = (value) => String(Number(value.toPrecision(5)));

function legend(image, data, unit) {
  const { width, size, end, ink } = image, { lo, hi, max, colour, fraction, threshold } = data;
  const peak = `Max ${number(max)} ${unit}`, limit = threshold === undefined ? '' : `> ${number(threshold)} ${unit}`;
  const margin = 9 * size, y = end + 5 * size;
  const right = width - margin - (Math.max(peak.length, limit.length + 2) + 2) * 6 * size;
  text(image, Math.max(0, right + 12 * size), y, peak);
  if (limit) {
    rect(image, right + 12 * size, y + 12 * size, 8 * size, 7 * size, over);
    text(image, right + 24 * size, y + 12 * size, limit);
  }
  const span = right - margin;
  if (span < 10 * size) return;
  for (let x = 0; x <= span; x++)
    rect(image, margin + x, y, 1, 8 * size, colour(lo + (hi - lo) * x / span));
  const marker = margin + Math.round(span * fraction(max));
  for (let i = 0; i < 4 * size; i++) rect(image, marker - i, y - 1 - i, 2 * i + 1, 1, ink);
  const rough = (hi - lo) / Math.max(1, Math.min(6, Math.floor(span / (54 * size))));
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find((factor) => factor * power >= rough) * power;
  let previous = 0;
  const first = Math.ceil(lo / step);
  for (let i = 0; i < 10; i++) {
    const value = lo === hi ? lo : (first + i) * step;
    if (value > hi || !Number.isFinite(value)) break;
    const label = number(value), x = margin + Math.round(lo === hi ? span / 2 : span * (value - lo) / (hi - lo));
    const left = Math.max(0, x - label.length * 3 * size);
    if (left < previous || left + label.length * 6 * size > right + 10 * size) continue;
    rect(image, x, y + 8 * size, 1, 3 * size, ink);
    text(image, left, y + 13 * size, label);
    previous = left + (label.length + 1) * 6 * size;
    if (lo === hi) break;
  }
}

export function drawSurface(surface, options = {}) {
  const { width = 1200, height = 800, view = 'iso', up = 'z', field = 'stress', deform = 0,
    highlight = [], labels = [], title = '', theme = 'dark' } = options;
  if (![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 2400))
    throw new Error('Image dimensions must be integers from 1 to 2400');
  if (!['stress', 'displacement', 'faces'].includes(field) || !['dark', 'light'].includes(theme))
    throw new Error('Invalid field or theme');
  const light = theme === 'light', paper = light ? 0xe2d8ef : 0x140d1f, ink = light ? 0x2a1840 : 0xf2ebfb;
  const size = width >= 600 && height >= 360 ? 2 : 1;
  const start = title && height >= 60 ? 16 * size : 0;
  const end = field !== 'faces' && height >= 60 ? height - 26 * size : height;
  const image = { width, height, paper, ink, size, start, end, pixels: new Uint32Array(width * height).fill(paper) };
  const data = project(surface, image, { ...options, view, up, deform, field });
  const samples = raster(image, surface, data, field, highlight);
  resolve(image, samples);
  if (start) text(image, 9 * size, 5 * size, title);
  if (end < height) legend(image, data, field === 'stress' ? 'MPa' : 'mm');
  if (labels.length) drawLabels(image, samples, data.at, labels);
  return png(image);
}
