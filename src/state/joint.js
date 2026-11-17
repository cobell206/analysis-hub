// The Fasteners page's store: the joint design (lib/joint/design: a bolted joint and a pinned joint, and which of
// them is shown), saved on this device. The solver (engine/joint) takes microseconds, so the page solves as it renders.
// The unit system is the Beam page's (state/beam): one choice for both.
import { create } from 'zustand';
import { DEFAULT_DESIGN } from '../lib/joint/design.js';
import { part } from '../lib/joint/materials.js';
import { clone, loadJSON, saveJSON } from '../lib/format.js';

const KEY = 'analysis-joint-v1';
const plain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

// a saved design over the defaults, field by field, so a field added later gets its default
function over(base, saved) {
  if (!plain(saved)) return base;
  const d = { ...base };
  for (const k of Object.keys(base)) if (saved[k] !== undefined) d[k] = plain(base[k]) ? over(base[k], saved[k]) : saved[k];
  return d;
}

export const useJoint = create((set, get) => {
  const put = (design) => { set({ design }); saveJSON(KEY, design); };
  const edit = (fn) => { const d = clone(get().design); fn(d); put(d); };
  return {
    design: over(clone(DEFAULT_DESIGN), loadJSON(KEY, null)),
    // a value at a dotted path: 'kind', 'bolt.length', 'bolt.members.0.t', 'pin.inner.w'
    set: (path, v) => edit((d) => { const keys = path.split('.'); let o = d; for (const k of keys.slice(0, -1)) o = o[k]; o[keys[keys.length - 1]] = v; }),
    // a new member under the last, a copy of it
    addMember: () => edit((d) => { const m = d.bolt.members; m.push(m.length ? { ...m[m.length - 1] } : part('a36', { t: 10 })); }),
    removeMember: (i) => edit((d) => { d.bolt.members.splice(i, 1); }),
    // the standard head and hole (null: they follow the thread), or the sizes given
    setSeat: (head, hole) => edit((d) => { d.bolt.head = head; d.bolt.hole = hole; }),
    reset: () => put(clone(DEFAULT_DESIGN)),
    // a whole design (a calculation opened from a project)
    load: (d) => put(over(clone(DEFAULT_DESIGN), d)),
  };
});
