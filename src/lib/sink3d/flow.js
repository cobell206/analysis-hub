// The flow lines: an illustration of the coolant's way through the sink, not a flow solution. Each runs straight in,
// along a gap between the fins (round the pins where they stand in the way) and loosens past the outlet; its colour is
// the solver's coolant temperature where it is. Paths are the same every time for a mesh.
import { cellOf, dims } from '../thermal/mesh.js';
import { fluidStart } from './geometry.js';

const LINES = 44, BANDS = 4, STEPS = 150, SIDES = 6;
const smooth = (a, b, v) => { const u = Math.min(1, Math.max(0, (v - a) / (b - a))); return u * u * (3 - 2 * u); };
// a fixed sequence of numbers 0..1
function sequence(seed) { let s = seed; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

// The ways through the sink, as distances across it: midway between the fins (over every row, so an offset strip's or
// a staggered pin bank's lie between both rows' fins).
export function lanesThrough(m) {
  const pins = m.type.startsWith('pin'), ys = m.fins.map((f) => (pins ? f.y : (f.y0 + f.y1) / 2)).sort((a, b) => a - b);
  const at = ys.filter((y, i) => !i || y - ys[i - 1] > 1e-3), gaps = at.slice(1).map((y, i) => (y + at[i]) / 2);
  return gaps.length ? gaps : [at[0] / 2, (at[0] + m.W) / 2];
}

// Round the pins: the line's place across at x, moved clear of a pin in the row it passes, and eased between rows.
function detour(m, y, clear) {
  if (!m.type.startsWith('pin')) return () => y;
  const rows = new Map();
  for (const f of m.fins) rows.set(f.x, [...(rows.get(f.x) ?? []), f.y]);
  const D = m.fins[0].D, stops = [...rows].sort((a, b) => a[0] - b[0]).map(([x, ys]) => {
    const near = ys.reduce((b, v) => (Math.abs(v - y) < Math.abs(b - y) ? v : b)), side = y < near ? -1 : 1;
    const next = Math.min(...ys.filter((v) => (v - near) * side > 1e-6).map((v) => Math.abs(v - near) / 2));
    return { x, y: near + side * Math.max(Math.abs(y - near), Math.min(D / 2 + clear, next)) };
  });
  return (x) => {
    const k = stops.findIndex((s) => s.x >= x);
    if (k === 0) return stops[0].y;
    if (k < 0) return stops.at(-1).y;
    const a = stops[k - 1], b = stops[k], r = Math.min(D / 2, (b.x - a.x) * 0.4);
    return a.y + (b.y - a.y) * smooth(a.x + r, b.x - r, x);
  };
}

// How far the line that goes through at y is from the metal at its nearest, mm: its centre at x ∈ [0, L] against the
// fins' footprints (strips and plates: rectangles, pins: circles), the lines being level with them.
function clearance(m, way) {
  const pins = m.type.startsWith('pin'), n = 400;
  let c = Infinity;
  for (let i = 0; i <= n && c > 0; i++) {
    const x = (m.L * i) / n, y = way(x);
    for (const f of m.fins) {
      const d = pins ? Math.hypot(f.x - x, f.y - y) - f.D / 2 : Math.hypot(Math.max(f.x0 - x, 0, x - f.x1), Math.max(f.y0 - y, 0, y - f.y1));
      if (d < c) c = d;
    }
  }
  return Math.max(0, c);
}
const HAIR = 0.05;       // a line with less room than this (mm) is left out: it would be a hair, and inside the metal

// The lines' centres: [{ pts: [[x, y, z]...], y, z (where it goes through), r0 (radius, mm), r1 (radius in the sink) }].
// A line that would touch the metal is narrowed to the room it has (80%), and left out where it has none: the lines
// go along the gaps between the fins, and a gap can be thin, or none (offset strips thicker than half a pitch).
export function flowPaths(m) {
  const { L, W, tb, H } = m, size = (L + W) / 2, next = sequence(7), all = lanesThrough(m);
  // the outermost gaps left clear when there are plenty, and evenly fewer lanes than there are gaps when there are many
  const lanes = all.length > 5 ? all.slice(1, -1) : all, count = Math.min(lanes.length, 22), out = [], ways = new Map();
  const pins = m.type.startsWith('pin'), gap = lanes.length > 1 ? Math.min(...lanes.slice(1).map((y, i) => y - lanes[i])) : W / 4;
  const r0 = 0.0036 * size, r1 = Math.min(r0, 0.22 * gap), share = Math.min(1, LINES / (count * BANDS));
  for (let n = 0; n < count; n++) for (let b = 0; b < BANDS; b++) {
    const keep = next(), high = next(), a = next(), z1 = next(), phase = next() * 9;
    if (keep > share) continue;
    const y = lanes[Math.round(((n + 0.5) / count) * lanes.length - 0.5)], z = tb + (H * (b + 0.3 + 0.4 * high)) / BANDS;
    if (!ways.has(y)) { const w = detour(m, y, pins ? 2 * r1 : 0); ways.set(y, { w, room: clearance(m, w) }); }
    const { w: way, room } = ways.get(y);
    if (room < HAIR) continue;
    const x0 = -(0.5 + 0.4 * a) * L, x1 = (1.32 + 0.36 * z1) * L, pts = [], radius = Math.min(r1, 0.8 * room);
    for (let i = 0; i <= STEPS; i++) {
      const x = x0 + ((x1 - x0) * i) / STEPS, inlet = smooth(0, -1.2 * L, x), past = smooth(1.02 * L, 2.1 * L, x), s = x / size;
      pts.push([x,
        way(x) + (y - W / 2) * 0.25 * inlet + size * past * (0.09 * Math.sin(4.5 * s + phase) + 0.07 * Math.sin(8.3 * s + 1.7 * phase)),
        z + (z - tb - H * 0.6) * 0.35 * inlet + size * past * (0.08 * Math.sin(3.8 * s + 2 * phase) + 0.05 * Math.sin(7.1 * s + phase) + 0.1)]);
    }
    out.push({ pts, y, z, r0, r1: radius });
  }
  return out;
}

// The lines as thin tubes: { position, normal, along (mm from the tail, offset line by line), alpha (faded at both
// ends), way (y and z where the line goes through, by which a slice keeps or drops it whole), cell (into the field's joined arrays, geometry.js; -1 before the inlet), index }.
export function flowPart(m) {
  const { nx } = dims(m), start = fluidStart(m), paths = flowPaths(m);
  const position = [], normal = [], along = [], alpha = [], way = [], cell = [], index = [];
  const laneAt = (y) => { const k = m.lanes.findIndex((l) => y < l.y1); return m.lanes[k < 0 ? m.lanes.length - 1 : k]; };
  paths.forEach(({ pts, y, z, r0, r1 }, line) => {
    const first = alpha.length, x0 = pts[0][0], x1 = pts.at(-1)[0];
    let run = line * 37;
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], d = b.map((v, k) => v - a[k]), len = Math.hypot(...d) || 1;
      if (i) run += Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
      // a frame across the line: level, and square to it (the lines never run straight up)
      const flat = Math.hypot(d[0], d[1]) || 1, u = [-d[1] / flat, d[0] / flat, 0], t = d.map((v) => v / len);
      const v = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
      const inside = smooth(-0.06 * m.L, 0, p[0]) * smooth(1.06 * m.L, m.L, p[0]), r = r0 + (r1 - r0) * inside;
      const fade = smooth(x0, x0 + 0.35 * m.L, p[0]) * smooth(x1, x1 - 0.35 * m.L, p[0]);
      const c = p[0] < 0 ? -1 : start + laneAt(p[1]).off + Math.min(nx - 1, cellOf(m.xb, p[0]));
      for (let s = 0; s < SIDES; s++) {
        const q = (s / SIDES) * 2 * Math.PI, n = [0, 1, 2].map((k) => Math.cos(q) * u[k] + Math.sin(q) * v[k]);
        position.push(p[0] + r * n[0], p[1] + r * n[1], p[2] + r * n[2]); normal.push(n[0], n[1], n[2]);
        along.push(run); alpha.push(fade); way.push(y, z); cell.push(c);
      }
      if (i) for (let s = 0; s < SIDES; s++) {
        const e = first + (i - 1) * SIDES, f = e + SIDES, g = (s + 1) % SIDES;
        index.push(e + s, f + g, f + s, e + s, e + g, f + g);
      }
    });
  });
  return { position: new Float32Array(position), normal: new Float32Array(normal), along: new Float32Array(along), alpha: new Float32Array(alpha), way: new Float32Array(way), cell: new Int32Array(cell), index: new Uint32Array(index) };
}
// Each vertex's coolant temperature: the inlet's before the sink, then the stream's cell there.
export function fillFlow(out, cell, all, inlet) { for (let v = 0; v < cell.length; v++) out[v] = cell[v] < 0 ? inlet : all[cell[v]]; }
