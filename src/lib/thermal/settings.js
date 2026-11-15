// Every setting of a heat sink design an input or an agent can change: its path in the design, what it is, its unit
// and limits. The Settings drawer and the MCP server (server/study.js) share it, so both refuse the same values.
// applyChanges edits a design the way the drawer does.
import { DEFAULT_DESIGN, FIN_LAYOUTS, finOfType, FIN_TYPES, FLOW_SPECS, FLUIDS, LIQUID_COOLANT, LOADS, MATERIALS, designErrors } from './design.js';

// [path, label, unit, min, max, integer?]
export const NUMBERS = [
  ['base.L', 'Base length, along the flow', 'mm', 10, 400],
  ['base.W', 'Base width, across the flow', 'mm', 10, 400],
  ['base.t', 'Base thickness', 'mm', 1, 30],
  ['fin.H', 'Fin or pin height', 'mm', 2, 150],
  ['fin.t', 'Fin thickness (plate, strip)', 'mm', 0.2, 10],
  ['fin.N', 'Number of fins (plate, strip)', '', 2, 120, true],
  ['fin.Ls', 'Strip length (strip)', 'mm', 1, 200],
  ['fin.D', 'Pin diameter (pins)', 'mm', 0.5, 20],
  ['fin.nx', 'Pin rows along the flow (pins)', '', 1, 60, true],
  ['fin.ny', 'Pins per row (pins)', '', 1, 60, true],
  ['tim', 'Interface resistance under each source', 'K·cm²/W', 0, 5],
  ['limit', 'Highest source temperature allowed', '°C', 30, 250],
  ['coolant.Tin', 'Coolant inlet temperature', '°C', 0, 80],
  ['coolant.U', 'Approach velocity (spec velocity)', 'm/s', 0.1, 30],
  ['coolant.Q', 'Volume flow (spec flow): CFM for air, L/min for liquids', 'CFM | L/min', 0.05, 2000],
  ['coolant.tip', 'Clearance over the fin tips (open duct)', 'mm', 0, 200],
  ['coolant.side', 'Clearance each side (open duct)', 'mm', 0, 200],
  ['coolant.fan.dp', 'Fan shut-off pressure (spec fan)', 'Pa', 1, 5000],
  ['coolant.fan.Q', 'Fan free delivery (spec fan)', 'CFM', 1, 2000],
  ['coolant.pump.dp', 'Pump shut-off pressure (spec pump)', 'kPa', 1, 500],
  ['coolant.pump.Q', 'Pump free delivery (spec pump)', 'L/min', 0.1, 200],
  ['load.tEnd', 'Run length when not automatic', 's', 5, 36000],
  ['load.tOn', 'Pulse on time', 's', 0.5, 36000],
  ['load.period', 'Cycle period', 's', 0.5, 36000],
  ['load.duty', 'Cycle duty at full power', '×', 0.05, 0.95],
  ['load.idle', 'Power when off (pulse, cycle)', '×', 0, 1],
];
// per source (sources.<i>.<key>)
export const SOURCE_NUMBERS = [
  ['P', 'Power', 'W', 0, 2000], ['x', 'Center along the flow', 'mm', 0, 400], ['y', 'Center across', 'mm', 0, 400],
  ['l', 'Length along the flow', 'mm', 1, 400], ['w', 'Width across', 'mm', 1, 400],
];
export const CHOICES = {
  'fin.type': FIN_TYPES.map((t) => t.value),
  'fin.layout': FIN_LAYOUTS.map((l) => l.value),
  material: Object.keys(MATERIALS),
  'coolant.fluid': Object.keys(FLUIDS),
  'coolant.spec': ['velocity', 'flow', 'fan', 'pump'],
  'coolant.duct': ['ducted', 'open'],
  'coolant.inlet': ['smooth', 'turbulent'],
  'coolant.exit': ['free', 'duct'],
  'load.kind': LOADS.map((l) => l.value),
  'load.auto': [true, false],
  'solver.res': ['coarse', 'normal', 'fine'],
};

export const LIMITS = Object.fromEntries(NUMBERS.map(([p, , , a, b, int]) => [p, { min: a, max: b, int: !!int }]));

const clone = (o) => JSON.parse(JSON.stringify(o));
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
function put(o, path, v) {
  const keys = path.split('.');
  let cur = o;
  for (let i = 0; i < keys.length - 1; i++) { if (cur[keys[i]] == null) throw bad(`No setting ${path}.`); cur = cur[keys[i]]; }
  cur[keys[keys.length - 1]] = v;
}
const bad = (message) => Object.assign(new Error(message), { expose: true });

// A design from a partial one: every missing field from the defaults (as the page restores a saved design).
export function completeDesign(partial = {}) {
  const d = clone(DEFAULT_DESIGN);
  for (const k of Object.keys(d)) {
    if (partial[k] === undefined) continue;
    d[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? { ...d[k], ...partial[k] } : clone(partial[k]);
  }
  d.coolant.fan = { ...DEFAULT_DESIGN.coolant.fan, ...partial.coolant?.fan };
  d.coolant.pump = { ...DEFAULT_DESIGN.coolant.pump, ...partial.coolant?.pump };
  return d;
}

// Applies changes in order: { path, value } or { path, by } (adds to a number). fin.type takes that type's default
// sizes (set the sizes after it); coolant.fluid switching between air and a liquid resets the flow as the drawer does.
// Throws (expose: true) on an unknown path or a value out of its limits.
export function applyChanges(design, changes = []) {
  const d = clone(design);
  for (const c of changes) {
    const path = c.path;
    if (!path) throw bad('A change needs a path.');
    const src = /^sources\.(\d+)\.(\w+)$/.exec(path);
    let v = c.value;
    if (c.by !== undefined) {
      const cur = get(d, path);
      if (typeof cur !== 'number') throw bad(`${path} is not a number to change by.`);
      v = cur + c.by;
    }
    if (path === 'fin.type') {
      if (!CHOICES['fin.type'].includes(v)) throw bad(`fin.type must be one of ${CHOICES['fin.type'].join(', ')}.`);
      d.fin = finOfType(v, d.fin);
      continue;
    }
    if (path === 'coolant.fluid') {
      if (!FLUIDS[v]) throw bad(`coolant.fluid must be one of ${Object.keys(FLUIDS).join(', ')}.`);
      const was = FLUIDS[d.coolant.fluid].liquid, now = FLUIDS[v].liquid;
      d.coolant.fluid = v;
      if (now && !was) Object.assign(d.coolant, LIQUID_COOLANT);
      if (!now && was) Object.assign(d.coolant, { spec: DEFAULT_DESIGN.coolant.spec, Q: DEFAULT_DESIGN.coolant.Q });
      continue;
    }
    if (CHOICES[path]) {
      if (!CHOICES[path].includes(v)) throw bad(`${path} must be one of ${CHOICES[path].join(', ')}.`);
      if (path === 'coolant.spec' && !FLOW_SPECS[FLUIDS[d.coolant.fluid].liquid ? 'liquid' : 'air'].some(([s]) => s === v)) throw bad(`${v} doesn't apply to ${d.coolant.fluid}.`);
      put(d, path, v);
      continue;
    }
    if (src) {
      const [, i, key] = src, s = d.sources[+i];
      if (!s) throw bad(`No source ${i}; there are ${d.sources.length}.`);
      if (key === 'name') { s.name = String(v).slice(0, 24); continue; }
      const lim = SOURCE_NUMBERS.find((n) => n[0] === key);
      if (!lim) throw bad(`A source has P, x, y, l, w and name; not ${key}.`);
      if (typeof v !== 'number' || v < lim[3] || v > lim[4]) throw bad(`${path} must be ${lim[3]}–${lim[4]} ${lim[2]}.`);
      s[key] = v;
      continue;
    }
    const lim = LIMITS[path];
    if (!lim) throw bad(`No setting ${path}. describe_model lists them.`);
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) throw bad(`${path} must be ${lim.min}–${lim.max}.`);
    if (lim.int && !Number.isInteger(v)) throw bad(`${path} must be a whole number.`);
    put(d, path, v);
  }
  return d;
}

// A design ready to solve, or the reasons it isn't.
export function checkDesign(d) {
  const e = designErrors(d);
  if (e.length) throw bad(e.join(' '));
  return d;
}
