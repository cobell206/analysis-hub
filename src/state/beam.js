// The beam page's store: the beam design (lib/beam/design) and the unit system it is shown in, both saved on this
// device, and the crosshair its diagram, plots and section view share. The solver (engine/beam) takes microseconds, so the page solves as it renders.
import { create } from 'zustand';
import { DEFAULT_DESIGN, newLoad } from '../lib/beam/design.js';
import { standardSection } from '../lib/beam/sections.js';
import { clone, loadJSON, saveJSON } from '../lib/format.js';

const KEY = 'analysis-beam-v1', UNITS_KEY = 'analysis-beam-units';

// a saved design over the defaults, so a field added later gets its default
function over(saved) {
  const d = clone(DEFAULT_DESIGN);
  if (!saved) return d;
  for (const k of Object.keys(d)) {
    if (saved[k] === undefined) continue;
    d[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? { ...d[k], ...saved[k] } : saved[k];
  }
  return d;
}

export const useBeam = create((set, get) => {
  const put = (design) => { set({ design }); saveJSON(KEY, design); };
  const edit = (fn) => { const d = clone(get().design); fn(d); put(d); };
  return {
    design: over(loadJSON(KEY, null)),
    // how quantities are written and typed: 'si' | 'us' (lib/beam/units). The design itself is always metric.
    units: loadJSON(UNITS_KEY, 'si') === 'us' ? 'us' : 'si',
    setUnits: (units) => { set({ units }); saveJSON(UNITS_KEY, units); },
    // the x under the pointer (mm), on the diagram or any plot
    hoverX: null,
    setHoverX: (hoverX) => set({ hoverX }),
    // a value at a dotted path: 'L', 'section.h', 'custom.E'
    set: (path, v) => edit((d) => { const keys = path.split('.'); let o = d; for (const k of keys.slice(0, -1)) o = o[k]; o[keys[keys.length - 1]] = v; }),
    // a new length keeps the loads and supports where they are along it, in proportion
    setLength: (L) => edit((d) => {
      const f = L / d.L;
      d.loads = d.loads.map((l) => (l.kind === 'dist' ? { ...l, x0: l.x0 * f, x1: l.x1 * f } : { ...l, x: l.x * f }));
      d.a *= f; d.b *= f; d.L = L;
    }),
    // a standard section by name (lib/beam/sections): its shape and every size
    setStandard: (name) => { const s = standardSection(name); if (s) edit((d) => { const { h, b, tw, tf, r, shape } = s; Object.assign(d.section, { shape, h, b, tw, tf, r }); }); },
    setLoad: (id, key, v) => edit((d) => { d.loads = d.loads.map((l) => (l.id === id ? { ...l, [key]: v } : l)); }),
    setLoadKind: (id, kind) => edit((d) => { d.loads = d.loads.map((l) => (l.id === id ? newLoad(kind, d.L, id) : l)); }),
    addLoad: () => edit((d) => { d.loads.push(newLoad('point', d.L, Math.max(0, ...d.loads.map((l) => l.id)) + 1)); }),
    removeLoad: (id) => edit((d) => { d.loads = d.loads.filter((l) => l.id !== id); }),
    reset: () => put(clone(DEFAULT_DESIGN)),
    // a whole design (a calculation opened from a project)
    load: (d) => put(over(d)),
  };
});
