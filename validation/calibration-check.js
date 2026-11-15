// The calibrated solver (three-wall fully developed limit; wall blend from m_x·L, conjugate factor) against every
// independent reference:
// the CFD cases not used to fit it (the default channel on the fine mesh, the earlier airflow and fin-count matrix,
// the cold plate, the half sink with its source on the fine mesh) and Teertstra et al. Prints before (the spec's
// four-wall limit and blend rule) and after. `node validation/calibration-check.js`
import { solveSteady } from '../src/engine/thermal/index.js';
import { setChannelWalls } from '../src/engine/thermal/correlations.js';
import { evenlyHeated } from '../server/cfd/compare.js';
import { completeDesign } from '../src/lib/thermal/settings.js';
import { coldPlate } from './cfd-liquid.js';
import { sinkDesign } from './cfd-sink.js';
import { teertstraTable } from './teertstra.js';
import { MATERIALS } from '../src/lib/thermal/design.js';

const meanRise = (st, d) => { const m = st.mesh; let s = 0, a = 0; for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) { const w = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]); s += st.T[j * m.nx + i] * w; a += w; } return s / a - d.coolant.Tin; };
const hottestSource = (st, d) => { const { mesh, net, T } = st, s = mesh.sources[0], k = MATERIALS[d.material].k, q = s.P / ((s.x1 - s.x0) * (s.y1 - s.y0) * 1e-6); let hi = -Infinity; for (const [node] of net.srcCells[0]) hi = Math.max(hi, T[node] + (q * net.dzb0) / 2 / k); return hi - d.coolant.Tin; };
const air = (p) => { const d = completeDesign(); if (p.U) d.coolant.U = p.U; if (p.N) d.fin.N = p.N; return evenlyHeated(d); };
const CASES = [
  ['air, 20 fins, 3 m/s (fine mesh)', () => air({}), 15.13, meanRise],
  ['air, 20 fins, 1.5 m/s', () => air({ U: 1.5 }), 20.09, meanRise],
  ['air, 30 fins, 3 m/s', () => air({ N: 30 }), 8.99, meanRise],
  ['air, 24 fins, 3 m/s', () => air({ N: 24 }), 12.04, meanRise],
  ['water cold plate (fine mesh)', () => evenlyHeated(coldPlate()), 4.809, meanRise],
  ['half sink, 30 mm source, hottest point (fine mesh)', () => sinkDesign(), 21.89, hottestSource],
];
// spec: as the spec had it (four-wall limit, its blend rule); previous: the first calibration (three-wall limit, β
// 0.12); now: β from m_x·L and the conjugate factor. Against CFD with constant properties, as the CFD has them
// (props: false, the solver as it runs on the page, for comparison).
const MODES = { spec: { specRule: true, legacyBlend: true }, previous: { legacyBlend: true }, now: {} };
const run = (mode, make, f, constant = true) => {
  setChannelWalls(mode === 'spec' ? 'four' : 'sink');
  const d = make(), cp = constant ? { constProps: d.coolant.Tin + (d.coolant.fluid === 'air' ? 2.5 : 1) } : {};
  const st = solveSteady({ ...d, solver: { res: 'normal' } }, { ...MODES[mode], ...cp });
  return f(st, d);
};
console.log('| Reference | CFD rise (°C) | Spec | First calibration | Now | Now, with the coolant\'s real properties |\n|---|---|---|---|---|---|');
for (const [label, make, cfd, f] of CASES) {
  const pct = (v) => `${v.toFixed(2)} (${((v / cfd - 1) * 100).toFixed(1)}%)`;
  console.log(`| ${label} | ${cfd} | ${pct(run('spec', make, f))} | ${pct(run('previous', make, f))} | ${pct(run('now', make, f))} | ${pct(run('now', make, f, false))} |`);
}
setChannelWalls('sink');
const prev = teertstraTable('normal', { legacyBlend: true });
console.log('\n| Teertstra, U_a (m/s) | Re_b* | Nu_b vs their model, first calibration | now |\n|---|---|---|---|');
teertstraTable('normal').forEach((r, i) => console.log(`| ${r.Ua} | ${r.Re.toFixed(1)} | ${(prev[i].dev * 100).toFixed(1)}% | ${(r.dev * 100).toFixed(1)}% |`));
