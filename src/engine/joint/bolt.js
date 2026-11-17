// The bolted joint: a preloaded bolt and the members it clamps as two springs (Shigley's Mechanical Engineering
// Design, chapter 8), with the tightening's scatter carried through: the checks that the preload itself drives are
// made at the highest preload the tightening can give, the ones the preload protects against at the lowest.
//
//   Preload and torque. T = F·(P / 2π + μt·d2 / (2·cos 30°) + μh·Dm / 2): the pitch's share stretches the bolt, the
//     rest is friction in the threads and under the head (Motosh; the form of ISO 16047 and VDI 2230). K = T / (d·F)
//     is the nut factor; given K instead, one friction for both is backed out of it.
//   Stiffness. The bolt: its shank and its threaded length in the grip in series, kb = Ad·At·E / (Ad·lt + At·ld).
//     The members: frusta of 30° half angle spreading from the head and from the nut to meet at the middle of the
//     grip, each k = π·E·d·tan α / ln[(2t·tan α + D − d)(D + d) / ((2t·tan α + D + d)(D − d))], in series. In a tapped
//     hole the grip ends half a diameter (or half the engagement, if less) into the tapped part.
//   Loads. Of an external axial load P the bolt takes C·P and the members lose (1 − C)·P, with C = kb / (kb + km),
//     until the members part at P = F / (1 − C).
//   Stripping. Each thread's shear area per length of engagement (lib/joint/threads) at 0.6 of its tensile strength.
//
// Inside: N, mm, MPa. Plain JavaScript with no dependencies: the page and Node run this file.
import { boltLengths, requiredSafety } from '../../lib/joint/design.js';
import { gradeOf } from '../../lib/joint/grades.js';
import { materialOf } from '../../lib/joint/materials.js';
import { stripAreas } from '../../lib/joint/threads.js';
import { patternLoads } from './pattern.js';

const TAN = Math.tan(Math.PI / 6), COS = Math.cos(Math.PI / 6);
// a thread strips at this share of its material's tensile strength; a bolt yields in shear at this share of its proof
const STRIP = 0.6, SHEAR = 1 / Math.sqrt(3);

// one frustum of the pressure cone: thickness t, small end D, around a bolt of diameter d (E in MPa: N/mm)
export const frustum = (E, d, D, t) => Math.PI * E * d * TAN / Math.log(((2 * t * TAN + D - d) * (D + d)) / ((2 * t * TAN + D + d) * (D - d)));

// The members' stiffness: layers [{ t, E (MPa) }] from under the head, the cone starting at dw at both ends.
// Returns { km, pieces: [{ z0, z1, D, k }] } (z from under the head; D: the piece's small end).
export function memberStiffness(layers, d, dw) {
  const grip = layers.reduce((s, l) => s + l.t, 0), mid = grip / 2, pieces = [];
  let z = 0;
  for (const l of layers) {
    const z0 = z, z1 = z + l.t;
    // a layer the middle of the grip cuts is two pieces, one in each cone
    for (const [a, b] of z0 < mid - 1e-12 && z1 > mid + 1e-12 ? [[z0, mid], [mid, z1]] : [[z0, z1]]) {
      const D = dw + 2 * TAN * (b <= mid + 1e-12 ? a : grip - b);
      pieces.push({ z0: a, z1: b, D, k: frustum(l.E, d, D, b - a) });
    }
    z = z1;
  }
  return { km: 1 / pieces.reduce((s, p) => s + 1 / p.k, 0), pieces };
}

// The solved joint. b: design.bolt (lib/joint/design), already checked by designErrors. Returns
//   thread, grade, geometry { grip, clamped, LT, shank, ld, lt, engagement, dw, dh, Dm, planes: [{ z, threads }] },
//   pattern (engine/joint/pattern's result when the design has one, else null),
//   stiffness { kb, km, C, pieces }, preload { nominal, min, max, proof (the proof load), share (nominal / proof) },
//   torque { total, pitch, thread, head (N·m), K, muThread, muHead }, load { axial, shear } (each bolt's),
//   force { bolt (the most the bolt carries), clamp (the least the members keep), separation (the axial load, each
//   bolt's, that parts them at the lowest preload) }, strip (a tapped hole: { external, internal (N), mode (the
//   thread that goes first), area (its shear area per mm engaged), Su (its tensile strength), needed (the engagement
//   at which the bolt breaks first) }), checks, flags, unchecked.
export function solveBolt(design) {
  const b = design.bolt, need = requiredSafety(design), L = boltLengths(b), t = L.thread, g = gradeOf(b, t.d), E = g.E * 1000;
  const tapped = b.fastening === 'tapped', members = b.members.map((m) => ({ ...m, mat: materialOf(m) })), under = tapped ? materialOf(b.tapped) : null;
  const { d, P: pitch, d2, At, Ar, Ad } = t, { clamped, dw, dh } = L, Le = L.engagement;

  // the grip: through the members, and in a tapped hole half a diameter (or half the engagement) further
  const grip = tapped ? clamped + Math.min(Le, d) / 2 : clamped;
  const layers = members.map((m) => ({ t: m.t, E: m.mat.E * 1000 }));
  if (tapped) layers.push({ t: grip - clamped, E: under.E * 1000 });
  const { km, pieces } = memberStiffness(layers, d, dw);
  const ld = Math.min(L.shank, grip), lt = grip - ld, kb = Ad * At * E / (Ad * lt + At * ld), C = kb / (kb + km);

  // friction and the nut factor, each from the other
  const tg = b.tighten, Dm = (dw + dh) / 2, lead = pitch / (2 * Math.PI), armT = d2 / (2 * COS), armH = Dm / 2;
  let muT, muH, K;
  if (tg.friction === 'coefficients') { muT = tg.muThread; muH = tg.muHead; K = (lead + muT * armT + muH * armH) / d; } else { K = tg.K; muT = muH = (K * d - lead) / (armT + armH); }

  // the preload aimed at, and how far the tightening can be from it
  const proof = g.Sp * At, Fi = tg.by === 'proof' ? tg.percent / 100 * proof : tg.by === 'torque' ? tg.torque * 1000 / (K * d) : tg.preload;
  const s = tg.scatter / 100, Fmin = Fi * (1 - s), Fmax = Fi * (1 + s);
  const torque = { total: K * d * Fi / 1000, pitch: lead * Fi / 1000, thread: muT * armT * Fi / 1000, head: muH * armH * Fi / 1000, K, muThread: muT, muHead: muH };

  // each bolt's loads: an equal share, or with a pattern the most any bolt of it takes (the largest tension and the
  // largest shear, which may be different bolts'); then what they do to the bolt and the clamp
  const pattern = b.pattern?.on ? patternLoads(b.pattern, b.load.axial, Math.abs(b.load.shear)) : null;
  const P = pattern ? pattern.worst.axial : b.load.axial / b.count, V = pattern ? pattern.worst.shear : Math.abs(b.load.shear) / b.count;
  const Fb = Math.max(Fmax + C * P, P), Fc = Math.max(0, Fmin - (1 - C) * P), sep = Fmin / (1 - C);

  // the planes the transverse load crosses: each interface between the parts, through the shank or the threads
  const planes = [];
  let z = 0;
  members.forEach((m, i) => { z += m.t; if (i < members.length - 1 || tapped) planes.push({ z, threads: z > L.shank - 1e-9 }); });
  const inThreads = planes.some((p) => p.threads), shearArea = inThreads ? Ar : Ad;

  const checks = [];
  const add = (id, label, demand, capacity, unit, required, basis, extra) => checks.push({ id, label, demand, capacity, unit, n: demand > 0 ? Math.max(0, capacity) / demand : Infinity, required, basis, ...extra });

  // while tightening: tension with the torsion the threads' torque puts in the bolt, at the highest preload
  const ds = Math.sqrt(4 * At / Math.PI), tauT = 16 * Fmax * (lead + muT * armT) / (Math.PI * ds ** 3);
  add('tightening', 'Yield while tightening', Math.hypot(Fmax / At, Math.sqrt(3) * tauT), g.Sy, 'MPa', 1,
    'Tension and the torsion from the threads\' torque (von Mises) at the highest preload, against the bolt\'s yield strength.');
  add('tension', 'Bolt tension', Fb, proof, 'N', 1, 'The highest preload plus the bolt\'s share of the axial load, against the proof load.');
  if (P > 0) {
    add('overload', 'Load factor', C * P, proof - Fmax, 'N', need, 'How many times the axial load the bolt can take before it reaches its proof load: what the highest preload leaves of the proof load, over the bolt\'s share of the load.');
    add('separation', 'Separation', (1 - C) * P, Fmin, 'N', need, 'The lowest preload over the clamp force the axial load takes away: at 1 the members part.');
  }
  if (V > 0) {
    add('slip', 'Slip', V, b.muSlip * Fc, 'N', need, 'Friction at the clamp force left at the lowest preload, against the transverse load at one interface.');
    add('shear', 'Bolt shear', V / shearArea, SHEAR * g.Sp, 'MPa', need, `If the joint slips the bolt carries the transverse load in shear, here through its ${inThreads ? 'threads (the root area)' : 'shank'}, against 0.577 of the proof strength.`, { threads: inThreads });
  }
  // the seats: under the head and, with a nut, under it too (taken as the head's size); the weaker governs
  const seats = [members[0], ...(tapped ? [] : [members[members.length - 1]])], seat = seats.reduce((a, m) => (m.mat.Su < a.mat.Su ? m : a));
  add('bearing', tapped ? 'Bearing under the head' : 'Bearing under the head and nut', Fb / (Math.PI / 4 * (dw * dw - dh * dh)), seat.mat.Su, 'MPa', 1,
    'The bolt\'s largest force over the ring between the hole and the bearing diameter, against the member\'s tensile strength: about where a seat starts to creep (VDI 2230\'s limits run from 0.8 to 1.5 times it). A hardened washer or a flanged head spreads it.');

  let strip = null;
  if (tapped) {
    const a = stripAreas(t), ext = STRIP * g.Su * a.external, int = STRIP * under.Su * a.internal, mode = int <= ext ? 'internal' : 'external';
    strip = { external: ext * Le, internal: int * Le, mode, needed: g.Su * At / Math.min(ext, int), area: a[mode], Su: mode === 'internal' ? under.Su : g.Su };
    add('strip', 'Thread stripping', Fb, Math.min(ext, int) * Le, 'N', need,
      `The ${mode === 'internal' ? 'tapped hole\'s' : 'screw\'s'} threads shear first: their area over the engagement at 0.6 of the tensile strength, against the bolt's largest force.`, { mode });
  }

  const flags = [];
  if (muT <= 0) flags.push('The nut factor is too low for this thread: it leaves no friction at all.');
  if (Fmax > proof) flags.push('The tightening can take the bolt past its proof load: aim lower, or tighten by a method with less scatter.');
  if (P > 0 && (1 - C) * P >= Fmin) flags.push('The members part at the lowest preload: the bolt then carries the whole axial load, and a joint that opens loosens.');
  if (V > 0 && b.muSlip * Fc < V) flags.push('Friction does not hold the transverse load at the lowest preload: the joint slips until the bolt bears on its hole.');
  if (strip && Le < strip.needed) flags.push(`The threads strip before the screw breaks (${+Le.toFixed(1)} mm engaged of the ${+strip.needed.toFixed(1)} mm that needs): a failure that gives no warning.`);
  if (!tapped && b.length < clamped + 0.8 * d) flags.push('The bolt is too short for a full nut (about 0.8 of a diameter beyond the members).');
  if (pattern?.line) flags.push('The bolts are in a line (or there is one): they can\'t resist the moment the loads put on the pattern, and it is left out.');
  // what this model never checks (not a fault of the design: said once, not flagged)
  const unchecked = [
    'Fatigue under a repeated load is not checked.',
    'Preload lost to embedding and relaxation, or changed by temperature, is not modelled.',
    'The load is taken along the bolt\'s axis and the members as wide enough for the 30° pressure cone: prying, bending and narrow flanges are not modelled.',
    tapped ? 'The engagement counts the screw\'s whole length in the hole: its chamfered point and a countersink take one to two pitches off it. Stripping uses the thread\'s limits at 6g/6H; a bolt drawn into a nut that dilates strips a little sooner.'
      : 'A standard nut of the bolt\'s class is taken as stronger than the bolt: its threads are not checked.',
    ...(pattern ? ['The pattern shares the loads as a rigid plate turning about the bolts\' centroid, and every check uses the largest tension and the largest shear together, though they may be different bolts\'. A flexible bracket, or one that pivots on its edge, loads its far bolts more.'] : []),
  ];

  return {
    kind: 'bolt', thread: t, grade: g, pattern,
    geometry: { grip, clamped, LT: L.LT, shank: L.shank, ld, lt, engagement: Le, dw, dh, Dm, planes },
    stiffness: { kb, km, C, pieces },
    preload: { nominal: Fi, min: Fmin, max: Fmax, proof, share: Fi / proof },
    torque, load: { axial: P, shear: V },
    force: { bolt: Fb, clamp: Fc, separation: sep },
    strip, checks, flags, unchecked,
  };
}
