// The beam handlers behind the MCP tools (server/mcp.js): each takes a beam (the one on the user's Beam page, the
// default, or an object), applies changes and runs the page's own solver (src/engine/beam), which is exact and takes
// microseconds, so nothing here is queued or pooled. Units are the design's own, always metric: mm, N, kN/m, N·m,
// MPa, GPa, kg (the page's US units are a display choice the agent never sees).
import { solveBeam } from '../src/engine/beam/index.js';
import { DIM_LABELS, SHAPES } from '../src/engine/beam/section.js';
import { standardCase } from '../src/lib/beam/cases.js';
import { DEFAULT_DESIGN, LOAD_KINDS, MATERIALS, SUPPORTS, deflectionLimit, designErrors, requiredSafety } from '../src/lib/beam/design.js';
import { rankSections, verdict } from '../src/lib/beam/optimize.js';
import { STANDARD_SECTIONS, standardName, standardSection } from '../src/lib/beam/sections.js';

const bad = (message) => Object.assign(new Error(message), { expose: true });
const clone = (o) => structuredClone(o);
const r5 = (v) => (Number.isFinite(v) ? +v.toPrecision(5) : v);

// [id, unit, which way is better, what it is]
export const BEAM_METRICS = [
  ['sigma', 'MPa', 'lower', 'Largest bending stress, at the extreme fibre (where.sigma: its x)'],
  ['n', '', 'higher', 'Yield strength over the largest bending stress; under 1 the beam yields'],
  ['tau', 'MPa', 'lower', 'Largest shear stress, at the neutral axis where the shear force is largest'],
  ['safety', '', 'higher', 'The safety factor against yield: the smaller of n and the same in shear (yield/√3 over tau). The report\'s safety block says which governs and whether it meets the design\'s required factor (safety, default 1.5)'],
  ['deflection', 'mm', 'lower', 'Largest deflection, as a size (where.deflection: its x)'],
  ['ratio', '', 'higher', 'Length over the largest deflection (L/360 and the like)'],
  ['M', 'N·m', 'lower', 'Largest bending moment, as a size (signed in at/diagram: sagging positive)'],
  ['V', 'N', 'lower', 'Largest shear force, as a size'],
  ['load', 'N', '', 'Total downward load, own weight included when selfWeight is on'],
  ['mass', 'kg', 'lower', 'The beam\'s mass'],
];

// section.standard names a catalog section ("IPE 200"): it becomes that section's shape and sizes
function expandStandard(d) {
  const name = d.section?.standard;
  if (name === undefined) return;
  const s = standardSection(name);
  if (!s) throw bad(`No standard section named "${name}": describe_beam lists them.`);
  const { h, b, tw, tf, r, shape } = s;
  delete d.section.standard;
  Object.assign(d.section, { shape, h, b, tw, tf, r });
}

// A beam design from a partial one: missing fields from the default, each load given an id.
export function completeBeam(spec = {}) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw bad('A beam design is an object: describe_beam has its fields.');
  const d = clone(DEFAULT_DESIGN);
  for (const k of Object.keys(spec)) {
    if (!Object.hasOwn(d, k) && k !== 'supports') throw bad(`Unknown beam field "${k}": describe_beam has the fields.`);
    d[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? { ...d[k], ...spec[k] } : clone(spec[k]);
  }
  expandStandard(d);
  if (!Array.isArray(d.loads)) throw bad('loads: a list of loads.');
  d.loads = d.loads.map((l, i) => ({ ...l, id: i + 1 }));
  return d;
}

// Edits in order: { path, value } or { path, by }. Paths are the design's own: L, support, section.h, material,
// loads.0.P, or loads for the whole list.
export function applyBeamChanges(design, changes = []) {
  const d = clone(design);
  for (const c of changes) {
    if (!c?.path) throw bad('A change needs a path.');
    const keys = c.path.split('.');
    let o = d;
    const none = () => bad(`No setting at "${c.path}": describe_beam has the paths.`);
    for (const k of keys.slice(0, -1)) {
      if (!Object.hasOwn(o, k)) throw none();
      o = o[k];
      if (o === null || typeof o !== 'object') throw none();
    }
    const last = keys[keys.length - 1];
    if (c.path === 'section.standard') { d.section.standard = c.value; expandStandard(d); continue; }
    if (!Object.hasOwn(o, last) && !(keys.length === 1 && last === 'supports')) throw none();
    if (c.by !== undefined) {
      if (typeof o[last] !== 'number') throw bad(`${c.path} is not a number to change by.`);
      o[last] += c.by;
    } else if (c.value === undefined) throw bad(`The change to ${c.path} needs a value or by.`);
    else o[last] = clone(c.value);
  }
  if (Array.isArray(d.loads)) d.loads = d.loads.map((l, i) => ({ ...l, id: i + 1 }));
  return d;
}

function check(d) {
  if (!SUPPORTS.some((s) => s.value === d.support) && d.support !== 'custom') throw bad(`support must be one of ${SUPPORTS.map((s) => s.value).join(', ')} (or custom, with supports).`);
  if (d.material !== 'custom' && !MATERIALS[d.material]) throw bad(`material must be one of ${Object.keys(MATERIALS).join(', ')}.`);
  for (const l of d.loads) if (!LOAD_KINDS.some((k) => k.value === l.kind)) throw bad(`A load's kind must be one of ${LOAD_KINDS.map((k) => k.value).join(', ')}.`);
  const errors = designErrors(d);
  if (errors.length) throw bad(errors.join(' '));
  return d;
}

// the shear, moment, slope, deflection and extreme-fibre stresses at x (mm): between two drawn points, just left of a jump
function read(r, x) {
  let i = r.x.findIndex((v) => v >= x);
  if (i < 0) i = r.x.length - 1;
  const j = Math.max(0, i - 1), u = i === j ? 0 : (x - r.x[j]) / ((r.x[i] - r.x[j]) || 1), mix = (a) => a[j] + u * (a[i] - a[j]);
  return { x: r5(x), V: r5(mix(r.V)), M: r5(mix(r.M) / 1000), slope: r5(mix(r.theta)), deflection: r5(mix(r.v)), sigmaTop: r5(mix(r.sigmaTop)), sigmaBot: r5(mix(r.sigmaBot)) };
}

// What an agent reads of a solved beam.
function report(d, { at, diagram } = {}) {
  const r = solveBeam(d), m = r.max, s = r.summary, sec = r.section, c = standardCase(d, s.EI);
  const out = {
    metrics: { sigma: r5(m.sigma.value), n: r5(s.n), tau: r5(m.tau.value), safety: r5(s.safety), deflection: r5(Math.abs(m.v.value)), ratio: r5(s.ratio), M: r5(Math.abs(m.M.value) / 1000), V: r5(Math.abs(m.V.value)), load: r5(s.load), mass: r5(s.mass) },
    safety: { required: requiredSafety(d), governs: s.governs, meets: s.safety >= requiredSafety(d) },
    where: { sigma: r5(m.sigma.x), deflection: r5(m.v.x), M: r5(m.M.x), V: r5(m.V.x) },
    reactions: r.reactions.map((q) => ({ x: r5(q.x), kind: q.kind, force: r5(q.F), ...(q.kind === 'fixed' ? { moment: r5(q.M) } : {}) })),
    section: { ...(standardName(d.section) ? { standard: standardName(d.section) } : {}), area: r5(sec.A), I: r5(sec.I), S: r5(sec.S), depth: r5(sec.H), centroid: r5(sec.yBar) },
    material: { E: r.material.E, yield: r.material.Sy, density: r.material.rho },
    // one load on a standard beam has textbook formulas: their values, which the solver matches to rounding
    // (moments N·m, forces N, deflections mm)
    ...(c ? { closedForm: { case: c.id, values: Object.fromEntries(Object.entries(c.values).map(([k, v]) => [k, r5(k[0] === 'M' ? v / 1000 : v)])) } } : {}),
    flags: r.flags, unchecked: r.unchecked,
    design: d,
  };
  if (at?.length) out.at = at.map((x) => { if (!(x >= 0 && x <= d.L)) throw bad(`at: ${x} is off the beam (0–${d.L} mm).`); return read(r, x); });
  if (diagram) out.diagram = Array.from({ length: diagram }, (_, i) => read(r, d.L * i / (diagram - 1)));
  return out;
}

// a ranked section as an agent reads it (lib/beam/optimize's rows, rounded)
const sectionRow = (r) => ({
  ...(r.name ? { name: r.name, series: r.series } : {}), mass: r5(r.mass), perMetre: r5(r.perMetre), safety: r5(r.safety), governs: r.governs,
  ratio: r5(r.ratio), deflection: r5(r.deflection), ...(r.depth ? { depth: r.depth, width: r.width } : {}), fails: r.fails, used: r5(r.used),
});

// screen: the page link (server/screen.js), for the beam on the user's Beam page
export function beamHandlers(screen) {
  const resolve = async (spec = 'current') => {
    if (spec === 'default') return completeBeam();
    if (spec === 'current') {
      const c = await screen?.currentBeam?.();
      if (!c) throw bad('No Beam page has sent its beam since the server started: open the Beam page, or pass design "default" or a beam object.');
      return completeBeam(c.design);
    }
    if (typeof spec === 'object') return completeBeam(spec);
    throw bad('design: "current", "default" or a beam object.');
  };
  const prepare = async ({ design, changes }) => check(applyBeamChanges(await resolve(design), changes || []));

  return {
    describe: () => ({
      units: 'Lengths and positions mm (from the left end), forces N, distributed loads kN/m (the same as N/mm), moments N·m, stresses MPa, Young\'s modulus GPa, density kg/m³, mass kg. Loads are downward when positive, a moment clockwise when positive. Results: reactions upward positive (a fixed end\'s moment counter-clockwise positive), deflection upward positive (so a sagging beam reads negative), bending moment sagging positive, stress tension positive.',
      fields: {
        L: 'Length, mm',
        support: SUPPORTS.map((s) => `${s.value}: ${s.label}`).concat('custom: with supports, a list of { x, kind: "pin" | "fixed" } for any number of spans'),
        'a, b': 'The two supports of an overhanging beam, mm from the left end',
        section: { shape: SHAPES.map((s) => ({ value: s.value, label: s.label, sizes: s.dims })), sizes: Object.fromEntries(Object.entries(DIM_LABELS).map(([k, v]) => [k, `${v}, mm`])), note: 'Bent about its horizontal axis. A T has its flange on top. An I-beam may have a root radius r (mm) between web and flange.', standard: `Or { standard: name } for a rolled section, sizes and root radius from the catalog: ${['IPE', 'HEA', 'HEB'].map((f) => `${f} ${STANDARD_SECTIONS.filter((s) => s.series === f).map((s) => s.name.split(' ')[1]).join(', ')}`).join('; ')}. sweep_beam can't step through names: optimize_beam ranks them all.` },
        material: Object.entries(MATERIALS).filter(([k]) => k !== 'custom').map(([value, m]) => ({ value, ...m })).concat({ value: 'custom', label: 'Custom: set custom.E (GPa), custom.Sy (MPa), custom.rho (kg/m³)' }),
        selfWeight: 'true adds the beam\'s own weight as a uniform load',
        loads: ['{ kind: "point", x, P }: P newtons at x', '{ kind: "dist", x0, x1, w0, w1 }: from w0 at x0 to w1 at x1, kN/m (equal for a uniform load, one zero for a triangle)', '{ kind: "moment", x, M }: M newton-metres at x'],
      },
      paths: 'changes edit a design in order: { path, value } or { path, by }. Paths: L, support, a, b, material, safety (the required safety factor, 1–20), selfWeight, section.shape, section.<size>, section.standard (a catalog name), custom.E, loads.<i>.<field> (i from 0), or loads with a whole list.',
      default: DEFAULT_DESIGN,
      metrics: BEAM_METRICS.map(([id, unit, better, meaning]) => ({ id, unit, better, meaning })),
      solver: 'Euler–Bernoulli bending by the direct stiffness method, integrated in closed form between the loads: exact for these loads, to rounding (the tests hold it to the textbook formulas). A solve takes well under a millisecond.',
      accuracy: 'Exact within the theory. The theory assumes small deflections, plane sections and an elastic material, and leaves out shear deflection, buckling of any kind, stress concentrations and twisting. flags name the assumptions this design strains (over yield, a short deep beam, a large deflection); unchecked names what is never checked for its shape. It is not a design-code check: no load factors, no code limits.',
    }),
    evaluate: async (a) => report(await prepare(a), a),
    // the best standard section: the Beam page's own ranking (lib/beam/optimize), the whole catalog tried
    optimize: async ({ design, changes, objective = 'mass', series, top = 10 }) => {
      const d = await prepare({ design, changes }), { passing, failing } = rankSections(d, { series, objective });
      return {
        objective, criteria: { safety: requiredSafety(d), deflectionLimit: deflectionLimit(d) || null },
        current: { standard: standardName(d.section), ...sectionRow(verdict(d)) },
        best: passing[0] ? sectionRow(passing[0]) : null,
        passing: passing.slice(0, top).map(sectionRow), failing: failing.slice(0, top).map(sectionRow),
        counts: { passing: passing.length, failing: failing.length },
        unchecked: 'Only yielding and the deflection limit are checked: buckling of any kind (lateral-torsional buckling of the compression flange often governs a slender I-section) is not.',
      };
    },
    // one number setting over a range: the metrics at each value, or why that value can't be solved
    sweep: async ({ design, changes, path, values, from, to, steps }) => {
      const base = await prepare({ design, changes });
      let list = values;
      if (!list) {
        const cur = path.split('.').reduce((v, k) => (v == null ? v : v[k]), base);
        if (typeof cur !== 'number') throw bad(`${path} is not a number setting: describe_beam has the paths.`);
        const lo = from ?? cur / 2, hi = to ?? cur * 2, n = steps ?? 11;
        list = Array.from({ length: n }, (_, i) => r5(lo + (hi - lo) * i / (n - 1)));
      }
      if (list.length < 1 || list.length > 101) throw bad('A sweep takes 1 to 101 values.');
      return {
        path,
        rows: list.map((value) => {
          try { const r = report(check(applyBeamChanges(base, [{ path, value }]))); return { value, metrics: r.metrics, flags: r.flags }; } catch (e) { if (!e.expose) throw e; return { value, error: e.message }; }
        }),
      };
    },
  };
}
