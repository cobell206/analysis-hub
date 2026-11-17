// Screw threads: the standard sizes (ISO metric coarse and fine, Unified coarse and fine) and what follows from a
// diameter and a pitch. Every length is mm (a Unified thread's too: its diameter and 25.4 over its threads per inch).
//
// The 60° profile, with H = 0.866025·P the height of the sharp triangle:
//   pitch diameter d2 = d − 0.649519·P, the internal thread's minor diameter D1 = d − 1.082532·P (both threads),
//   the external thread's root diameter d3 = d − 1.226869·P (ISO 68-1, ISO 898-1) or d − 1.299038·P (ASME B1.1),
//   tensile stress area At = π/4·((d2 + d3) / 2)², which is π/4·(d − 0.9382·P)² and π/4·(d − 0.9743·P)²,
//   root area Ar = π/4·d3² (what a shear plane through the threads cuts: Shigley, Tables 8-1 and 8-2).

const M = (d, P, hole, fine) => ({ name: fine ? `M${d}×${P}` : `M${d}`, series: 'M', fine: !!fine, d, P, hole });
// a Unified size: its name, diameter (in), threads per inch and normal clearance hole (in)
const UN = (name, d, tpi, hole, fine) => ({ name, series: 'UN', fine: !!fine, d: d * 25.4, P: 25.4 / tpi, hole: hole * 25.4 });

// hole: the clearance hole, medium series of ISO 273 and the normal series of ASME B18.2.8
export const THREADS = [
  M(1.6, 0.35, 1.8), M(2, 0.4, 2.4), M(2.5, 0.45, 2.9), M(3, 0.5, 3.4), M(4, 0.7, 4.5), M(5, 0.8, 5.5), M(6, 1, 6.6), M(8, 1.25, 9),
  M(10, 1.5, 11), M(12, 1.75, 13.5), M(14, 2, 15.5), M(16, 2, 17.5), M(20, 2.5, 22), M(24, 3, 26), M(30, 3.5, 33), M(36, 4, 39),
  M(8, 1, 9, true), M(10, 1.25, 11, true), M(12, 1.25, 13.5, true), M(14, 1.5, 15.5, true), M(16, 1.5, 17.5, true), M(20, 1.5, 22, true),
  M(24, 2, 26, true), M(30, 2, 33, true), M(36, 3, 39, true),
  UN('#4-40', 0.112, 40, 0.1285), UN('#6-32', 0.138, 32, 0.1495), UN('#8-32', 0.164, 32, 0.177), UN('#10-24', 0.19, 24, 0.201),
  UN('1/4-20', 1 / 4, 20, 9 / 32), UN('5/16-18', 5 / 16, 18, 11 / 32), UN('3/8-16', 3 / 8, 16, 13 / 32), UN('7/16-14', 7 / 16, 14, 15 / 32),
  UN('1/2-13', 1 / 2, 13, 9 / 16), UN('5/8-11', 5 / 8, 11, 11 / 16), UN('3/4-10', 3 / 4, 10, 13 / 16), UN('7/8-9', 7 / 8, 9, 15 / 16), UN('1-8', 1, 8, 35 / 32),
  UN('#4-48', 0.112, 48, 0.1285, true), UN('#6-40', 0.138, 40, 0.1495, true), UN('#8-36', 0.164, 36, 0.177, true), UN('#10-32', 0.19, 32, 0.201, true),
  UN('1/4-28', 1 / 4, 28, 9 / 32, true), UN('5/16-24', 5 / 16, 24, 11 / 32, true), UN('3/8-24', 3 / 8, 24, 13 / 32, true), UN('7/16-20', 7 / 16, 20, 15 / 32, true),
  UN('1/2-20', 1 / 2, 20, 9 / 16, true), UN('5/8-18', 5 / 8, 18, 11 / 16, true), UN('3/4-16', 3 / 4, 16, 13 / 16, true), UN('7/8-14', 7 / 8, 14, 15 / 16, true), UN('1-12', 1, 12, 35 / 32, true),
];

// a size by its name, forgiving of case, spaces and "x" for "×" ("m10x1.25", "1/4-20")
const key = (s) => String(s).toLowerCase().replace(/\s+/g, '').replace(/x/g, '×');
export const threadNamed = (name) => THREADS.find((t) => key(t.name) === key(name)) || null;

// What a diameter and a pitch give (the header's formulas). series 'UN' takes the Unified root.
export function threadGeometry({ d, P, series = 'M' }) {
  const d2 = d - 0.649519 * P, D1 = d - 1.082532 * P, d3 = d - (series === 'UN' ? 1.299038 : 1.226869) * P, q = Math.PI / 4;
  return { d, P, d2, D1, d3, At: q * ((d2 + d3) / 2) ** 2, Ar: q * d3 * d3, Ad: q * d * d };
}

// The thread a bolt names: a catalogue size, or 'custom' with its own diameter and pitch. hole: its clearance hole.
export function threadOf(bolt) {
  if (bolt.thread === 'custom') {
    const { d, P } = bolt.custom || {};
    return { name: 'Custom', series: 'M', d, P, hole: 1.1 * d, ...threadGeometry({ d, P }) };
  }
  const t = threadNamed(bolt.thread);
  return t ? { ...t, ...threadGeometry(t) } : null;
}

// The standard length of thread on a bolt of length L (mm): 2d + 6, + 12 over 125 mm and + 25 over 200 mm (ISO 888);
// 2d + 1/4 in, + 1/2 in over 6 in (ASME B18.2.1). A bolt no longer than that is threaded to its head.
export function threadLength(t, L) {
  const lt = t.series === 'UN' ? 2 * t.d + (L <= 152.4 ? 6.35 : 12.7) : 2 * t.d + (L <= 125 ? 6 : L <= 200 ? 12 : 25);
  return Math.min(L, lt);
}

// The thread's limits at the usual fit, 6g in 6H, by the tolerance formulas of ISO 965-1 (unrounded: within a few
// microns of its tables). Unified threads of class 2A in 2B are close to these, and take them too.
// Returns the external thread's smallest major and pitch diameters and the internal's largest minor and pitch diameters.
const STEPS = [0.99, 1.4, 2.8, 5.6, 11.2, 22.4, 45, 90];
export function threadLimits({ d, P }) {
  const g = threadGeometry({ d, P });
  let i = STEPS.findIndex((s, k) => d > s && d <= (STEPS[k + 1] ?? Infinity));
  if (i < 0) i = d <= STEPS[0] ? 0 : STEPS.length - 2;
  const D = Math.sqrt(STEPS[i] * STEPS[Math.min(i + 1, STEPS.length - 1)]);
  const um = 1e-3, es = -(15 + 11 * P) * um;
  const Td = (180 * P ** (2 / 3) - 3.15 / Math.sqrt(P)) * um, Td2 = 90 * P ** 0.4 * D ** 0.1 * um, TD2 = 1.32 * Td2;
  const TD1 = (P < 1 ? 433 * P - 190 * P ** 1.22 : 230 * P ** 0.7) * um;
  return { dMin: d + es - Td, d2Min: g.d2 + es - Td2, D1Max: g.D1 + TD1, D2Max: g.d2 + TD2 };
}

// The area in shear when a thread strips, per mm of engagement (mm² / mm): the external thread's, sheared at the
// internal thread's minor diameter, and the internal thread's, sheared at the external thread's major diameter
// (FED-STD-H28/2B and ASME B1.1, Appendix B), at the 6g / 6H limits that leave the least of each.
export function stripAreas(t) {
  const { P } = t, k = threadLimits(t), tan30 = 0.57735;
  return {
    external: Math.PI / P * k.D1Max * (P / 2 + tan30 * (k.d2Min - k.D1Max)),
    internal: Math.PI / P * k.dMin * (P / 2 + tan30 * (k.dMin - k.D2Max)),
  };
}
