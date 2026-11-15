// Geometry the inputs show and the solver shares: wetted area, mass, the fins' and pins' places.
// Lengths in the design are mm; these return SI (m², kg) unless named otherwise.
import { MATERIALS, finPitch, isPin } from './design.js';

const MM = 1e-3;

// Plate and strip fins: each fin's center across the flow (mm), by the design's layout (finPitch: an even pitch with a
// half gap at each edge, or the outer fins flush with the edges).
export function finCenters(d) {
  const { pitch, first } = finPitch(d);
  return Array.from({ length: d.fin.N }, (_, i) => first + i * pitch);
}

// Pins: [{ x, y, row, col }] (mm). Staggered: every other row moved half a pitch across, its last pin dropped when
// it would hang off the base.
export function pinCenters(d) {
  const { L, W } = d.base, { nx, ny, D, type } = d.fin, SL = L / nx, ST = W / ny, out = [];
  for (let i = 0; i < nx; i++) {
    const shift = type === 'pin-staggered' && i % 2 ? ST / 2 : 0;
    for (let j = 0; j < ny; j++) {
      const y = (j + 0.5) * ST + shift;
      if (y + D / 2 > W) continue;
      out.push({ x: (i + 0.5) * SL, y, row: i, col: j });
    }
  }
  return out;
}

// Offset strips: [{ x0, x1, y }] per fin (mm). Each row of strips is Ls long; odd rows shift half a pitch.
export function stripSegments(d) {
  const { L, W } = d.base, { N, Ls, t } = d.fin, { pitch: p, first } = finPitch(d), out = [];
  const rows = Math.max(1, Math.round(L / Ls)), len = L / rows;
  for (let r = 0; r < rows; r++) {
    const shift = r % 2 ? p / 2 : 0;
    for (let i = 0; i < N; i++) {
      const y = first + i * p + shift;
      if (y + t / 2 > W) continue;
      out.push({ x0: r * len, x1: (r + 1) * len, y, row: r, fin: i });
    }
  }
  return out;
}

// Area wetted by the coolant (m²): the fins' sides and tips and the bare base between them.
export function wettedArea(d) {
  const { L, W } = d.base, f = d.fin;
  if (isPin(f.type)) {
    const pins = pinCenters(d).length, foot = Math.PI * f.D * f.D / 4;
    return (L * W - pins * foot + pins * (Math.PI * f.D * f.H + foot)) * MM * MM;
  }
  if (f.type === 'strip') {
    const segs = stripSegments(d), len = segs.length ? segs[0].x1 - segs[0].x0 : L;
    const fins = segs.length * (2 * len * f.H + len * f.t + 2 * f.t * f.H);
    return (L * W - segs.length * len * f.t + fins) * MM * MM;
  }
  return (L * W - f.N * L * f.t + f.N * (2 * L * f.H + L * f.t)) * MM * MM;
}

// Solid volume (m³) and mass (kg).
export function sinkVolume(d) {
  const { L, W, t } = d.base, f = d.fin;
  let fins;
  if (isPin(f.type)) fins = pinCenters(d).length * Math.PI * f.D * f.D / 4 * f.H;
  else if (f.type === 'strip') { const segs = stripSegments(d); fins = segs.reduce((a, s) => a + (s.x1 - s.x0), 0) * f.t * f.H; }
  else fins = f.N * L * f.t * f.H;
  return (L * W * t + fins) * MM * MM * MM;
}
export const sinkMass = (d) => sinkVolume(d) * MATERIALS[d.material].rho;
