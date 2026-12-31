// The materials of an FEA study: the beam page's table (lib/beam/design) in the solver's units, with each family's
// Poisson's ratio. E and yield in MPa, density in g/cm³.
import { MATERIALS as BASE } from '../beam/design.js';

const NU = [[/^(ss|st|s\d|a\d)/, 0.3], [/^al/, 0.33], [/^ti/, 0.34], [/^cu/, 0.34], [/^brass/, 0.34], [/^mg/, 0.35], [/^di/, 0.28]];

export const MATERIALS = Object.fromEntries(Object.entries(BASE).filter(([key]) => key !== 'custom').map(([key, m]) =>
  [key, { name: m.label, E: Math.round(m.E * 1000), nu: NU.find(([family]) => family.test(key))[1], yield: m.Sy, density: m.rho / 1000 }]));
