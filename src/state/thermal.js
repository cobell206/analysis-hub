// The thermal page's store: the heat sink design (lib/thermal/design), the latest solution from the solver worker,
// the playback clock for the transient, and what the temperature views show. The design is saved on this device.
import { create } from 'zustand';
import { DEFAULT_DESIGN, FLUIDS, LIQUID_COOLANT, designErrors, finOfType } from '../lib/thermal/design.js';
import { clone, loadJSON, saveJSON } from '../lib/format.js';

const KEY = 'analysis-heatsink-v1', FLOW_KEY = 'analysis-flow-lines';
// the most probes at once (each has a color, --probe-1..4)
export const MAX_PROBES = 4;

// a saved design over the defaults, so a field added later gets its default
function restore() {
  const saved = loadJSON(KEY, null);
  if (!saved) return clone(DEFAULT_DESIGN);
  const d = clone(DEFAULT_DESIGN);
  for (const k of Object.keys(d)) {
    if (saved[k] === undefined) continue;
    d[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? { ...d[k], ...saved[k] } : saved[k];
  }
  d.coolant.fan = { ...DEFAULT_DESIGN.coolant.fan, ...saved.coolant?.fan };
  d.coolant.pump = { ...DEFAULT_DESIGN.coolant.pump, ...saved.coolant?.pump };
  return d;
}

// set a value at a dotted path in a copy of o
function setPath(o, path, v) {
  const out = clone(o), keys = path.split('.');
  let cur = out;
  for (let i = 0; i < keys.length - 1; i++) cur = cur[keys[i]];
  cur[keys[keys.length - 1]] = v;
  return out;
}

export const useThermal = create((set, get) => ({
  design: restore(),
  // solver (state/solver): the latest steady result and the design and id it is for, the last completed run, the
  // status and error, and the fin comparison, sensitivity rows and curve, each with its design's id
  solve: { status: 'idle', result: null, error: null },
  // transient playback: the time on screen (s), playing, speed (sim seconds per real second)
  pb: { t: null, playing: false, speed: 60 },
  // the temperature view: its slice ({ axis: null | 'x' | 'y' | 'z', at: mm, null: halfway }), placing probes (a click
  // pins one), the flow lines (kept on this device), the CFD view's mode (an open sink's: 'lines', its streamlines in 3D, or 'planes', its flat views); what
  // it shows ('solid' | 'fluid' | 'cfd'), the selected fin or pin column, the shared crosshair
  field: { slice: { axis: null, at: null }, placing: false, flowLines: loadJSON(FLOW_KEY, true) !== false, cfdView: 'lines' },
  show: 'solid',
  pick: null,
  hoverX: null,
  // the probes on the temperature views: [{ n (1..MAX_PROBES), src (the part: lib/thermal/probe), p [x, y, z] mm }],
  // kept as points so they stay put when the design changes
  probes: [],
  // the sensitivity row picked for its curve (a setting path); null, or one this design hasn't: the top row
  sensPick: null,
  // the fins before a switch from the fin type comparison, to go back to
  finBefore: null,

  set: (path, v) => {
    const design = setPath(get().design, path, v);
    set({ design }); saveJSON(KEY, design);
  },
  // switching fin type keeps the envelope and takes that type's own fin sizes; from the fin type comparison (keep), the
  // fins it replaces are kept to go back to (finBefore, until restoreFin or another switch)
  setFinType: (type, keep = false) => {
    const d = get().design, design = { ...clone(d), fin: finOfType(type, d.fin) };
    set({ design, pick: null, ...(keep ? { finBefore: clone(d.fin) } : {}) }); saveJSON(KEY, design);
  },
  restoreFin: () => {
    const before = get().finBefore;
    if (!before) return;
    const design = { ...clone(get().design), fin: before };
    set({ design, pick: null, finBefore: null }); saveJSON(KEY, design);
  },
  // switching between air and a liquid changes how the flow is set (and its units)
  setFluid: (fluid) => {
    const d = clone(get().design), wasLiquid = FLUIDS[d.coolant.fluid].liquid, liquid = FLUIDS[fluid].liquid;
    d.coolant.fluid = fluid;
    if (liquid && !wasLiquid) Object.assign(d.coolant, LIQUID_COOLANT);
    if (!liquid && wasLiquid) Object.assign(d.coolant, { spec: DEFAULT_DESIGN.coolant.spec, Q: DEFAULT_DESIGN.coolant.Q });
    set({ design: d }); saveJSON(KEY, d);
  },
  setSource: (id, key, v) => {
    const d = clone(get().design);
    d.sources = d.sources.map((s) => (s.id === id ? { ...s, [key]: v } : s));
    set({ design: d }); saveJSON(KEY, d);
  },
  addSource: () => {
    const d = clone(get().design), id = Math.max(0, ...d.sources.map((s) => s.id)) + 1;
    d.sources.push({ id, name: `Source ${id}`, x: d.base.L * 0.3, y: d.base.W * 0.5, w: 15, l: 15, P: 20 });
    set({ design: d }); saveJSON(KEY, d);
  },
  removeSource: (id) => {
    const d = clone(get().design);
    d.sources = d.sources.filter((s) => s.id !== id);
    set({ design: d }); saveJSON(KEY, d);
  },
  reset: () => { const design = clone(DEFAULT_DESIGN); set({ design, pick: null, finBefore: null }); saveJSON(KEY, design); },
  // a whole design (an agent's proposal the user loaded)
  load: (d) => { const design = clone(d); set({ design, pick: null, finBefore: null }); saveJSON(KEY, design); },

  setPb: (p) => set((s) => ({ pb: { ...s.pb, ...p } })),
  setField: (p) => set((s) => ({ field: { ...s.field, ...p } })),
  setFlowLines: (flowLines) => { set((s) => ({ field: { ...s.field, flowLines } })); saveJSON(FLOW_KEY, flowLines); },
  setShow: (show) => set({ show }),
  setSensPick: (sensPick) => set({ sensPick }),
  setPick: (pick) => set({ pick }),
  setHoverX: (hoverX) => set({ hoverX }),
  // a probe at point p in part src, with the lowest free number; past MAX_PROBES the oldest goes
  addProbe: (src, p) => set((s) => {
    const kept = s.probes.slice(Math.max(0, s.probes.length - MAX_PROBES + 1));
    const n = [...Array(MAX_PROBES).keys()].map((k) => k + 1).find((k) => !kept.some((q) => q.n === k));
    return { probes: [...kept, { n, src, p }] };
  }),
  removeProbe: (n) => set((s) => ({ probes: s.probes.filter((q) => q.n !== n) })),
}));

export const useDesignErrors = () => designErrors(useThermal((s) => s.design));
