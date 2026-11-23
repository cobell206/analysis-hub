// The joint handlers behind the MCP tools (server/mcp.js): each takes a joint (the one on the user's Fasteners page,
// the default, or an object), applies changes and runs the page's own solver (src/engine/joint), which is closed form
// and takes microseconds, so nothing here is queued or pooled. Units are the design's own, always metric: mm, N, N·m,
// MPa, GPa and per cent (the page's US units are a display choice the agent never sees).
import { solveJoint } from '../src/engine/joint/index.js';
import { DEFAULT_DESIGN, MAX_PLATES, NUT_FACTORS, SCATTER, designErrors, migrateJointDesign, requiredSafety } from '../src/lib/joint/design.js';
import { GRADES } from '../src/lib/joint/grades.js';
import { MATERIALS } from '../src/lib/joint/materials.js';
import { PIN_SIZES, SPRING_PINS } from '../src/lib/joint/pins.js';
import { THREADS, threadNamed } from '../src/lib/joint/threads.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const clone = (o) => structuredClone(o);
const r5 = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? +v.toPrecision(5) : null) : v);
const plain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
function checkPath(path) {
  if (path === 'bolt.tapped' || path.startsWith('bolt.tapped.')) throw bad('bolt.tapped moved to the last entry of bolt.members, with material and thickness t.');
}

// [id, the joint it belongs to, the factor it must have, what it compares]
export const JOINT_CHECKS = [
  ['tightening', 'bolt', '1', 'Yield while tightening: tension with the torsion from the threads\' torque, at the highest preload, against the bolt\'s yield strength'],
  ['tension', 'bolt', '1', 'The bolt\'s largest force (the highest preload plus its share of the axial load) against its proof load'],
  ['overload', 'bolt', 'safety', 'Load factor: how many times the axial load the bolt takes before it reaches its proof load (only with an axial load)'],
  ['separation', 'bolt', 'safety', 'The lowest preload over the clamp force the axial load takes away; at 1 the plates part (only with an axial load)'],
  ['slip', 'bolt', 'safety', 'Friction at the least clamp force against the transverse load at one interface (only with a transverse load)'],
  ['shear', 'bolt', 'safety', 'The bolt in shear if the joint slips, through its shank or its threads, against 0.577 of the proof strength (only with a transverse load)'],
  ['bearing', 'bolt', '1', 'The pressure under the head (and nut) against the plate\'s tensile strength'],
  ['strip', 'bolt', 'safety', 'Thread stripping in a tapped hole: the weaker thread\'s shear strength over the engagement against the bolt\'s largest force'],
  ['pinShear', 'pin', 'safety', 'The pin in shear at its shear planes against 0.577 of its yield strength (a spring pin: against the load it is made to break at)'],
  ['pinBending', 'pin', 'safety', 'The pin bending in a clevis against its yield strength (a solid pin in double shear)'],
  ['bearingInner, bearingOuter', 'pin', 'safety', 'The pin bearing on each part\'s hole against the yield strength of the weaker of the two'],
  ['tensionInner, tensionOuter', 'pin', 'safety', 'Tension in each part across the hole against its yield strength'],
  ['tearoutInner, tearoutOuter', 'pin', 'safety', 'Shear tear-out of each part from the hole to its end against 0.577 of its yield strength'],
];

// Over the default: objects merge field by field, lists and values replace. A field the default doesn't have is refused.
function merge(base, over, path) {
  const out = clone(base);
  for (const [k, v] of Object.entries(over)) {
    const at = path ? `${path}.${k}` : k;
    if (!Object.hasOwn(base, k)) throw bad(`Unknown joint field "${at}": describe_joint has the fields.`);
    out[k] = plain(v) && plain(base[k]) ? merge(base[k], v, at) : clone(v);
  }
  return out;
}

// a thread written any way ("m10x1.25") becomes its catalogue name
function tidy(d) {
  const name = d.bolt?.thread;
  if (typeof name === 'string' && name !== 'custom') { const t = threadNamed(name); if (!t) throw bad(`No thread named "${name}": describe_joint lists them.`); d.bolt.thread = t.name; }
  if (plain(d.bolt) && typeof d.bolt.grade === 'number') d.bolt.grade = String(d.bolt.grade);
  return d;
}

// A joint design from a partial one: missing fields from the default.
export function completeJoint(spec = {}) {
  if (!plain(spec)) throw bad('A joint design is an object: describe_joint has its fields.');
  return tidy(merge(DEFAULT_DESIGN, migrateJointDesign(spec), ''));
}

// Edits in order: { path, value } or { path, by }. Paths are the design's own: kind, safety, bolt.thread,
// bolt.members.0.t, bolt.tighten.percent, pin.d, pin.inner.t, or bolt.members for the whole list.
export function applyJointChanges(design, changes = []) {
  const d = clone(migrateJointDesign(design));
  for (const c of changes) {
    if (!c?.path) throw bad('A change needs a path.');
    checkPath(c.path);
    const keys = c.path.split('.'), none = () => bad(`No setting at "${c.path}": describe_joint has the paths.`);
    let o = d;
    for (const k of keys.slice(0, -1)) {
      if (!Object.hasOwn(o, k)) throw none();
      o = o[k];
      if (o === null || typeof o !== 'object') throw none();
    }
    const last = keys[keys.length - 1];
    if (!Object.hasOwn(o, last)) throw none();
    if (c.by !== undefined) {
      if (typeof o[last] !== 'number') throw bad(`${c.path} is not a number to change by.`);
      o[last] += c.by;
    } else if (c.value === undefined) throw bad(`The change to ${c.path} needs a value or by.`);
    else o[last] = clone(c.value);
  }
  return tidy(migrateJointDesign(d));
}

function check(d) {
  const errors = designErrors(d);
  if (errors.length) throw bad(errors.join(' '));
  return d;
}

// What an agent reads of a solved joint.
function report(d) {
  const r = solveJoint(d), g = r.governing;
  const out = {
    kind: r.kind,
    ok: r.ok,
    governing: { id: g.id, label: g.label, n: r5(g.n), required: g.required },
    checks: r.checks.map((c) => ({ id: c.id, label: c.label, n: r5(c.n), required: c.required, ok: c.ok, demand: r5(c.demand), capacity: r5(c.capacity), unit: c.unit, basis: c.basis })),
  };
  if (r.kind === 'bolt') {
    const { thread: t, grade: gr, geometry: geo, stiffness: k, preload: p, torque: q, force: f } = r;
    Object.assign(out, {
      metrics: { preload: r5(p.nominal), preloadMin: r5(p.min), preloadMax: r5(p.max), proofShare: r5(100 * p.share), torque: r5(q.total), C: r5(k.C), boltForce: r5(f.bolt), clampForce: r5(f.clamp), separationLoad: r5(f.separation) },
      thread: { name: t.name, d: r5(t.d), pitch: r5(t.P), pitchDiameter: r5(t.d2), stressArea: r5(t.At), rootArea: r5(t.Ar) },
      grade: { label: gr.label, proof: r5(gr.Sp), yield: r5(gr.Sy), tensile: r5(gr.Su), E: gr.E, proofLoad: r5(p.proof) },
      torque: { total: r5(q.total), pitch: r5(q.pitch), threadFriction: r5(q.thread), headFriction: r5(q.head), K: r5(q.K), muThread: r5(q.muThread), muHead: r5(q.muHead) },
      stiffness: { bolt: r5(k.kb), members: r5(k.km), C: r5(k.C) },
      perBolt: { axial: r5(r.load.axial), shear: r5(r.load.shear) },
      ...(r.pattern ? { pattern: { bolts: r.pattern.bolts.map((q, i) => ({ bolt: i + 1, x: r5(q.x), y: r5(q.y), axial: r5(q.axial), shear: r5(q.shear) })), worst: { axial: r5(r.pattern.worst.axial), axialAt: r.pattern.worst.axialAt, shear: r5(r.pattern.worst.shear), shearAt: r.pattern.worst.shearAt }, moments: { Mx: r5(r.pattern.moments.Mx / 1000), My: r5(r.pattern.moments.My / 1000), Mz: r5(r.pattern.moments.Mz / 1000) } } } : {}),
      geometry: { grip: r5(geo.grip), threadLength: r5(geo.LT), shank: r5(geo.shank), head: r5(geo.dw), hole: r5(geo.dh), ...(geo.planes.length ? { shearThrough: geo.planes.some((x) => x.threads) ? 'threads' : 'shank' } : {}) },
      ...(r.strip ? { strip: { engagement: r5(geo.engagement), needed: r5(r.strip.needed), screwThreads: r5(r.strip.external), holeThreads: r5(r.strip.internal), first: r.strip.mode === 'internal' ? 'hole' : 'screw' } } : {}),
    });
  } else {
    Object.assign(out, {
      metrics: { load: r5(r.load), ...(r.moment === null ? {} : { pinMoment: r5(r.moment / 1000) }) },
      pin: { d: r.pin.d, hole: r5(r.pin.hole), shearPlanes: r.pin.planes, ...(r.pin.spring ? { doubleShearLoad: r.pin.spring.doubleShear } : { yield: r.pin.material.Sy }) },
      parts: Object.fromEntries(Object.entries(r.parts).map(([k, q]) => [k, { name: q.name, load: r5(q.load), yield: q.material.Sy, tearoutArea: r5(q.shearArea) }])),
    });
  }
  return { ...out, safety: requiredSafety(d), flags: r.flags, unchecked: r.unchecked, design: d };
}

// screen: the page link (server/screen.js), for the joint on the user's Fasteners page
export function jointHandlers(screen) {
  const resolve = async (spec = 'current') => {
    if (spec === 'default') return completeJoint();
    if (spec === 'current') {
      const c = await screen?.currentJoint?.();
      if (!c) throw bad('No Fasteners page has sent its joint since the server started: open the Fasteners page, or pass design "default" or a joint object.');
      return completeJoint(c.design);
    }
    if (plain(spec)) return completeJoint(spec);
    throw bad('design: "current", "default" or a joint object.');
  };
  // A legacy bolt.tapped is converted by the design's own fastening; set by a change or a sweep, it would be dropped.
  const refuseLegacyFastening = (spec, paths) => {
    if (plain(spec) && plain(spec.bolt) && Object.hasOwn(spec.bolt, 'tapped') && paths.some((p) => p === 'bolt' || p === 'bolt.fastening')) {
      throw bad('bolt.tapped is the old shape and a change to bolt.fastening would drop it: put the tapped plate last in bolt.members (material and thickness t) and set bolt.fastening in the design.');
    }
  };
  const prepare = async ({ design, changes }, also = []) => {
    refuseLegacyFastening(design, [...(changes || []).map((c) => c?.path), ...also]);
    return check(applyJointChanges(await resolve(design), changes || []));
  };
  const materials = Object.entries(MATERIALS).filter(([k]) => k !== 'custom').map(([value, m]) => ({ value, label: m.label, E: m.E, Sy: m.Sy, Su: m.Su }));
  const names = (series, fine) => THREADS.filter((t) => t.series === series && t.fine === fine).map((t) => t.name).join(', ');

  return {
    describe: () => ({
      units: 'Lengths mm, forces N, torque N·m, stresses and strengths MPa, Young\'s modulus GPa, stiffness N/mm, shares in per cent. The loads are the whole joint\'s (a bolted joint\'s are shared equally by bolt.count bolts); the results are one bolt\'s.',
      kinds: 'kind "bolt": a preloaded bolt through a stack of plates. kind "pin": a pin through a tongue between two ears, or through two plates. A design keeps both; kind says which is solved.',
      fields: {
        kind: 'bolt | pin',
        safety: 'The factor every check on the applied loads must have (1–20, default 1.5). Checks the preload itself drives need 1: the tightening\'s scatter is already in them.',
        bolt: {
          thread: `A size by name, or "custom" with custom: { d, P } (diameter and pitch, mm). ISO coarse: ${names('M', false)}. ISO fine: ${names('M', true)}. Unified coarse: ${names('UN', false)}. Unified fine: ${names('UN', true)}.`,
          grade: Object.entries(GRADES).filter(([k]) => k !== 'custom').map(([value, g]) => ({ value, label: g.label, sizes: g.rows.map((x) => ({ ...(x.upTo ? { upTo: x.upTo } : {}), proof: r5(x.Sp), yield: r5(x.Sy), tensile: r5(x.Su) })) })).concat({ value: 'custom', label: 'Custom: set customGrade.Sp, .Sy, .Su (MPa) and .E (GPa)' }),
          length: 'The bolt\'s length under its head, mm. With a tapped plate of thickness t2 and clamped thickness h, engagement is min(length − h, t2). The screw may protrude through the tapped plate.',
          fullThread: 'true: threaded to the head. Else the standard thread length (2d + 6 mm, more on long bolts), and a bolt no longer than that is threaded to the head anyway.',
          'head, hole': 'The bearing diameter under the head and the clearance hole, mm. null (the default): 1.5 diameters, and the standard hole for the thread.',
          count: 'How many bolts share the loads equally',
          fastening: 'nut (all plates clamped) | tapped (last plate tapped, preceding plates clamped)',
          members: `2–${MAX_PLATES} plates from under the head: [{ material, t }] (t: thickness, mm). A washer can be a plate.`,
          tighten: {
            by: 'proof: percent of the proof load (the torque is a result) | torque: torque, N·m (the preload is a result) | preload: preload, N',
            friction: 'nut: the nut factor K in T = K·d·F | coefficients: muThread and muHead',
            K: NUT_FACTORS,
            scatter: SCATTER.concat({ note: 'The preload can be this far from the target, either way, %: yield and stripping are checked at the highest preload, separation and slip at the lowest. 0 gives the textbook factors.' }),
          },
          load: '{ axial, shear }: the joint\'s loads, N. axial pulls the plates apart (not negative). shear acts across each plate interface: for a plate between two others (double shear), give half the load.',
          muSlip: 'Friction between the plates, for slip',
          pattern: 'on: true resolves the loads over a bolt pattern in place of count bolts sharing equally. layout: grid (nx by ny bolts at spacings sx, sy) | circle (n bolts on diameter D) | custom (points: [[x, y], …]), mm. The loads act at (x, y) in the bolts\' own coordinates (a grid\'s and a circle\'s origin is their centre): the transverse load at angle degrees from the x axis and h above the joint\'s face, the axial load along the bolts. Each bolt\'s tension and shear come back in pattern.bolts; every check uses the largest of each.',
        },
        pin: {
          kind: 'solid (material, or custom with E, Sy, Su) | spring (a slotted spring pin, ISO 8752, checked against the load it is made to break at)',
          d: `Diameter, mm. Standard solid pins: ${PIN_SIZES.join(', ')}. Spring pins: ${SPRING_PINS.map((p) => p.d).join(', ')}.`,
          shear: 'double (a tongue between two ears: the pin has two shear planes) | single (two plates)',
          'clearance, gap': 'How much larger the hole is than the pin, and the gap between the tongue and each ear, mm',
          'inner, outer': 'The tongue and each ear (or the two plates): { material, t, w, e }: thickness, width across the hole, and from the hole\'s centre to the end the load pulls toward, mm',
          load: 'The load along the joint, N',
        },
        materials: materials.concat({ value: 'custom', label: 'Custom: E (GPa), Sy and Su (MPa) beside material, on the same part' }),
      },
      paths: 'changes edit a design in order: { path, value } or { path, by }. Paths: kind, safety, bolt.thread, bolt.grade, bolt.length, bolt.count, bolt.fastening, bolt.members (the whole list) or bolt.members.<i>.t / .material (i from 0), bolt.tighten.<field>, bolt.load.axial, bolt.load.shear, bolt.muSlip, bolt.pattern.<field>, pin.d, pin.kind, pin.material, pin.shear, pin.gap, pin.clearance, pin.inner.<field>, pin.outer.<field>, pin.load.',
      legacy: 'In a supplied design, legacy bolt.tapped is converted to a final plate of thickness length − h (with a positive minimum) for tapped fastening and dropped for nut fastening; a change or sweep of bolt.fastening on such a design is refused. A design with fastening tapped and no bolt.tapped is read in the new shape: its last plate is the tapped one. Use bolt.members paths for changes and sweeps.',
      default: DEFAULT_DESIGN,
      checks: JOINT_CHECKS.map(([id, kind, required, meaning]) => ({ id, kind, required, meaning })),
      result: 'checks: each { id, label, n (capacity over demand), required, ok, demand, capacity, unit, basis }. governing: the check with the least n over required. ok: every check meets its factor. A bolted joint also gives metrics (preload and its range N, proofShare %, torque N·m, C the bolt\'s share of an axial load, boltForce, clampForce and separationLoad N), the torque\'s split, the stiffnesses and, in a tapped hole, strip (the engagement and the engagement needed for the screw to break before the threads strip) and, with a pattern, pattern (each bolt\'s tension and shear, the largest of each and the moments about the bolts\' centroid, N·m).',
      solver: 'Closed forms. Bolted: Shigley\'s Mechanical Engineering Design, chapter 8 (the bolt and the plates as springs, the plates as 30° frusta). Effective grip for tapped fastening is h + min(t2, d) / 2 (Table 8-7). Torque follows the thread\'s pitch and friction (ISO 16047), and stripping uses the shear areas of FED-STD-H28 at the 6g/6H limits. Pinned: pin shear and bending, bearing, tension at the hole and tear-out (the shear planes of ASME BTH-1). A bolt pattern shares its loads as a rigid plate about the bolts\' centroid (Shigley, section 8-12). The tests hold the bolted joint to Shigley\'s worked examples. A solve takes well under a millisecond.',
      accuracy: 'Exact within the model; the model is a designer\'s first check, not a design code. Strengths are specified minimums for bolts and typical values for most materials. The preload is only as good as the friction: a nut factor is rarely known within 20 %, which is what scatter stands for. flags name what this design strains; unchecked names what is never checked (fatigue, embedding and thermal loss of preload, prying and bending, stress concentration at a lug\'s hole).',
    }),
    evaluate: async (a) => report(await prepare(a)),
    // one setting over a list of values, numbers or names: each value's factors, or why it can't be solved
    sweep: async ({ design, changes, path, values, from, to, steps }) => {
      checkPath(path);
      const base = await prepare({ design, changes }, [path]);
      let list = values;
      if (!list) {
        const cur = path.split('.').reduce((v, k) => (v == null ? v : v[k]), base);
        if (typeof cur !== 'number') throw bad(`${path} is not a number setting: give values (names, for a thread, a grade or a material).`);
        const lo = from ?? cur / 2, hi = to ?? cur * 2, n = steps ?? 11;
        list = Array.from({ length: n }, (_, i) => r5(lo + (hi - lo) * i / (n - 1)));
      }
      if (list.length < 1 || list.length > 101) throw bad('A sweep takes 1 to 101 values.');
      return {
        path,
        rows: list.map((value) => {
          try {
            const r = report(check(applyJointChanges(base, [{ path, value }])));
            return { value, ok: r.ok, governing: r.governing.id, n: r.governing.n, factors: Object.fromEntries(r.checks.map((c) => [c.id, c.n])), ...(r.metrics ? { metrics: r.metrics } : {}), flags: r.flags };
          } catch (e) { if (!e.expose) throw e; return { value, error: e.message }; }
        }),
      };
    },
  };
}
