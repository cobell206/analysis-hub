// The joint design: a bolted joint or a pinned joint (kind), each kept whole so switching between them loses nothing.
// Units are the inputs' own: mm, N, N·m (a torque), MPa, GPa, and per cent where a setting is a share.
//
// A bolted joint: one bolt of `count` that share the loads equally, through the plates listed from under the head.
// A nut clamps the whole stack, or the last plate is tapped. Tightening preloads the bolt before the axial and
// transverse loads act across the plate interfaces.
// A pinned joint: a pin through a tongue between two ears (double shear), or through two lapped plates (single shear).
import { gradeOf } from './grades.js';
import { materialOf, part } from './materials.js';
import { springPin } from './pins.js';
import { threadLength, threadOf } from './threads.js';

export const KINDS = [
  { value: 'bolt', label: 'Bolted joint', short: 'Bolted' },
  { value: 'pin', label: 'Pinned joint', short: 'Pinned' },
];
export const FASTENINGS = [{ value: 'nut', label: 'Nut' }, { value: 'tapped', label: 'Tapped hole' }];
export const TIGHTEN_BY = [{ value: 'proof', label: 'Proof share' }, { value: 'torque', label: 'Torque' }, { value: 'preload', label: 'Preload' }];
export const FRICTION = [{ value: 'nut', label: 'Nut factor' }, { value: 'coefficients', label: 'Friction' }];
export const PATTERNS = [{ value: 'grid', label: 'Grid' }, { value: 'circle', label: 'Circle' }, { value: 'custom', label: 'Points' }];
export const PIN_KINDS = [{ value: 'solid', label: 'Solid pin' }, { value: 'spring', label: 'Spring pin' }];
export const PIN_SHEAR = [{ value: 'double', label: 'Double shear' }, { value: 'single', label: 'Single shear' }];

// Nut factors K in T = K·d·F by the bolt's condition (Shigley, Table 8-15).
export const NUT_FACTORS = [
  { K: 0.3, label: 'Black finish, dry' },
  { K: 0.2, label: 'Zinc plated' },
  { K: 0.18, label: 'Lubricated' },
  { K: 0.16, label: 'Cadmium plated' },
  { K: 0.12, label: 'Anti-seize' },
];

// How far the preload can be from what was aimed at, either way, by the way of tightening: the uncertainties NASA
// designs to (NSTS 08307, carried into NASA-STD-5020).
export const SCATTER = [
  { scatter: 35, label: 'Torque wrench, dry threads' },
  { scatter: 25, label: 'Torque wrench, lubricated' },
  { scatter: 15, label: 'Hydraulic tensioner' },
  { scatter: 10, label: 'Load-indicating washer' },
  { scatter: 5, label: 'Measured stretch' },
];

// the required safety factor of a design that names none
export const SAFETY = 1.5;
export const requiredSafety = (d) => d.safety ?? SAFETY;
// Older tapped joints could have six clamped plates before the tapped plate.
export const MAX_PLATES = 7;

export const DEFAULT_DESIGN = {
  kind: 'bolt',
  // the factor every check on the applied loads must have
  safety: SAFETY,
  bolt: {
    // a size of lib/joint/threads by name, or 'custom' with custom's diameter and pitch
    thread: 'M10', custom: { d: 10, P: 1.5 },
    // a class of lib/joint/grades, or 'custom' with customGrade's strengths
    grade: '8.8', customGrade: { Sp: 600, Sy: 660, Su: 830, E: 207 },
    // the length under the head; fullThread: threaded to the head (else the standard thread length)
    length: 35, fullThread: false,
    // the bearing diameter under the head and the clearance hole: null takes 1.5 diameters and the standard hole
    head: null, hole: null,
    // how many bolts share the loads
    count: 1,
    fastening: 'nut',
    members: [part('a36', { t: 10 }), part('a36', { t: 10 })],
    // by: the tightening's target. friction 'nut': the nut factor K; 'coefficients': the threads' and the head's own.
    // scatter: how far the preload can be from the target either way, %
    tighten: { by: 'proof', percent: 65, torque: 50, preload: 25000, friction: 'nut', K: 0.2, muThread: 0.12, muHead: 0.12, scatter: 25 },
    // the whole joint's loads, N: axial pulls the members apart, shear acts across each interface between them;
    // muSlip: the friction between the members that resists it
    load: { axial: 8000, shear: 1000 },
    muSlip: 0.2,
    // on: the loads act at one point (x, y in the bolts' own coordinates; the transverse load at `angle` degrees from
    // the x axis and h above the joint's face) and each bolt takes its share of them (engine/joint/pattern), in place
    // of `count` bolts sharing equally. layout: a grid (nx by ny at spacings sx, sy), a circle (n bolts on diameter D)
    // or custom (points: [[x, y]])
    pattern: { on: false, layout: 'grid', nx: 2, ny: 2, sx: 60, sy: 40, n: 6, D: 80, points: [[-30, -20], [30, -20], [30, 20], [-30, 20]], x: 0, y: 0, h: 0, angle: 0 },
  },
  pin: {
    kind: 'solid',
    d: 10,
    // a solid pin's material ('custom': E, Sy, Su beside it)
    ...part('st4140'),
    shear: 'double',
    // the hole is this much larger than the pin; the gap is between the tongue and each ear
    clearance: 0.1, gap: 0.5,
    // each part: thickness t, width w across the hole, and e from the hole's centre to the end the load pulls toward.
    // inner: the tongue (or the first plate); outer: each ear (or the second plate)
    inner: part('a36', { t: 12, w: 30, e: 18 }),
    outer: part('a36', { t: 6, w: 30, e: 18 }),
    // the load along the joint, N
    load: 10000,
  },
};

// The old tapped part had no thickness. Use its former engagement to preserve the solved geometry.
export function migrateJointDesign(design) {
  if (!design?.bolt || !Object.hasOwn(design.bolt, 'tapped')) return design;
  const { tapped, ...bolt } = design.bolt;
  const { members = DEFAULT_DESIGN.bolt.members } = bolt;
  if (bolt.fastening === 'tapped' && tapped?.material && Array.isArray(members)) {
    // A partial legacy design used the old 40 mm default.
    const { length = 40 } = bolt;
    const engagement = length - members.reduce((s, m) => s + (m?.t || 0), 0);
    bolt.length = length;
    bolt.members = [...members, part(tapped.material, { ...tapped, t: Math.max(engagement, 1e-6) })];
  }
  return { ...design, bolt };
}

export const plateName = (b, i) => (b.fastening === 'tapped' && i === b.members.length - 1 ? 'Tapped plate' : `Plate ${i + 1}`);

// what a pinned joint's two parts are called, by its arrangement
export const partNames = (pin) => (pin.shear === 'single' ? { inner: 'Plate 1', outer: 'Plate 2' } : { inner: 'Tongue', outer: 'Each ear' });

// The bolt's lengths, mm: clamped (the clamped plates' thickness), LT (of thread), shank (unthreaded, under the head),
// engagement (in a tapped hole), dw and dh (the head's bearing diameter and the hole). Null without a thread.
export function boltLengths(b) {
  const t = threadOf(b);
  if (!t || !(t.d > 0) || !(t.P > 0)) return null;
  const members = Array.isArray(b.members) ? b.members : [], tapped = b.fastening === 'tapped';
  const clamped = (tapped ? members.slice(0, -1) : members).reduce((s, m) => s + (m?.t || 0), 0);
  const LT = b.fullThread ? b.length : threadLength(t, b.length);
  return { thread: t, clamped, LT, shank: Math.max(0, b.length - LT), engagement: tapped ? Math.min(b.length - clamped, members.at(-1)?.t ?? 0) : 0, dw: b.head ?? 1.5 * t.d, dh: b.hole ?? t.hole };
}

const within = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
function materialErrors(p, name) {
  const m = materialOf(p);
  if (!m) return [`${name}: unknown material.`];
  return m.E > 0 && m.Sy > 0 && m.Su > 0 ? [] : [`${name} needs a Young's modulus, a yield strength and a tensile strength.`];
}

function boltErrors(b) {
  const e = [], t = threadOf(b);
  if (!t) return ['Unknown thread size.'];
  if (!(t.d > 0) || !(t.P > 0) || !(t.P < t.d / 2)) return ['The thread needs a diameter and a pitch under half of it.'];
  const g = gradeOf(b, t.d);
  if (!g) e.push('Unknown bolt grade.');
  else if (!(g.Sp > 0 && g.Sy > 0 && g.Su > 0 && g.E > 0)) e.push('The bolt grade needs its proof, yield and tensile strengths and a Young\'s modulus.');
  if (!(b.length > 0)) return [...e, 'The bolt needs a length.'];
  if (!FASTENINGS.some((f) => f.value === b.fastening)) e.push('fastening: nut or tapped.');
  const members = Array.isArray(b.members) ? b.members : [];
  if (members.length < 2 || members.length > MAX_PLATES) e.push(`A bolted joint needs 2–${MAX_PLATES} plates.`);
  members.forEach((m, i) => { const name = plateName(b, i); if (!(m?.t > 0)) e.push(`${name} needs a thickness.`); e.push(...materialErrors(m, name)); });
  const l = boltLengths(b);
  if (b.length <= l.clamped) e.push(b.fastening === 'tapped' ? 'The screw is too short to reach the tapped plate.' : 'The bolt is too short to reach through the plates.');
  else if (l.shank > l.clamped) e.push(b.fastening === 'tapped' ? 'The unthreaded shank reaches into the tapped plate. Use a shorter screw or one threaded to its head.' : 'The bolt\'s unthreaded shank is longer than the plates are thick: the nut runs out of thread. Use a shorter bolt or one threaded to its head.');
  if (!(l.dh >= t.d)) e.push('The hole is smaller than the bolt.');
  if (!(l.dw > l.dh)) e.push('The head must bear on more than the hole.');
  if (!(Number.isInteger(b.count) && b.count >= 1)) e.push('The number of bolts must be a whole number, 1 or more.');
  const pt = b.pattern;
  if (pt?.on) {
    const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    if (pt.layout === 'grid') { if (!whole(pt.nx, 1, 12) || !whole(pt.ny, 1, 12) || !(pt.sx > 0) || !(pt.sy > 0)) e.push('A grid of bolts needs 1–12 columns and rows and their spacings.'); } else if (pt.layout === 'circle') { if (!whole(pt.n, 2, 64) || !(pt.D > 0)) e.push('A circle of bolts needs 2–64 bolts and a diameter.'); } else if (pt.layout !== 'custom') e.push('pattern.layout: grid, circle or custom.');
    else if (!Array.isArray(pt.points) || pt.points.length < 1 || pt.points.length > 64 || pt.points.some((q) => !Array.isArray(q) || !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) e.push('pattern.points: 1–64 bolts, each [x, y].');
    if (![pt.x, pt.y, pt.h, pt.angle].every(Number.isFinite)) e.push('The pattern\'s load point, height and angle must be numbers.');
  }
  const tg = b.tighten || {};
  if (!TIGHTEN_BY.some((x) => x.value === tg.by)) e.push('tighten.by: proof, torque or preload.');
  else if (tg.by === 'proof' ? !within(tg.percent, 1, 100) : !(tg[tg.by] > 0)) e.push(tg.by === 'proof' ? 'The share of the proof load must be 1–100 %.' : `The ${tg.by} must be more than zero.`);
  if (tg.friction === 'coefficients') { if (!within(tg.muThread, 0.01, 1) || !within(tg.muHead, 0.01, 1)) e.push('The friction coefficients must be 0.01–1.'); } else if (tg.friction !== 'nut') e.push('tighten.friction: nut or coefficients.');
  else if (!within(tg.K, 0.03, 1)) e.push('The nut factor must be 0.03–1.');
  if (!within(tg.scatter, 0, 60)) e.push('The preload scatter must be 0–60 %.');
  if (!(b.load?.axial >= 0)) e.push('The axial load pulls the joint apart: it can\'t be negative.');
  if (typeof b.load?.shear !== 'number') e.push('The transverse load must be a number.');
  if (!within(b.muSlip, 0, 1)) e.push('The friction between the plates must be 0–1.');
  return e;
}

function pinErrors(p) {
  const e = [];
  if (!(p.d > 0)) return ['The pin needs a diameter.'];
  if (!PIN_SHEAR.some((s) => s.value === p.shear)) e.push('pin.shear: double or single.');
  if (p.kind === 'spring') { if (!springPin(p.d)) e.push('No spring pin of that diameter: describe_joint lists them.'); } else if (p.kind !== 'solid') e.push('pin.kind: solid or spring.');
  else e.push(...materialErrors(p, 'The pin'));
  if (!within(p.clearance, 0, p.d)) e.push('The hole\'s clearance must be zero to one pin diameter.');
  if (!(p.gap >= 0)) e.push('The gap can\'t be negative.');
  if (typeof p.load !== 'number') e.push('The load must be a number.');
  const hole = p.d + (p.clearance || 0), names = partNames(p);
  for (const k of ['inner', 'outer']) {
    const q = p[k], n = names[k];
    if (!(q?.t > 0)) e.push(`${n} needs a thickness.`);
    if (!(q?.w > hole)) e.push(`${n} must be wider than the hole.`);
    if (!(q?.e > hole / 2)) e.push(`${n}: the hole runs off its end.`);
    e.push(...materialErrors(q, n));
  }
  return e;
}

// What stops the design being solved, as sentences (none: it can be).
export function designErrors(d) {
  if (!KINDS.some((k) => k.value === d?.kind)) return ['kind: bolt or pin.'];
  const e = d.safety !== undefined && !within(d.safety, 1, 20) ? ['The required safety factor must be 1–20.'] : [];
  return [...e, ...(d.kind === 'bolt' ? boltErrors(d.bolt || {}) : pinErrors(d.pin || {}))];
}
