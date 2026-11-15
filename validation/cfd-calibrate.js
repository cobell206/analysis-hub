// Calibrating the laminar channel correlation against CFD (docs/calibration.md). Channels whose solid is effectively
// isothermal (k = 20 000 W/m·K), so the fins' conduction drops out and what's left is the convection the correlation
// predicts: the channel's mean Nusselt number on the log-mean temperature difference, from CFD (the coolant's energy
// gain, the wetted wall's mean temperature) and from the solver's composite (correlations.js nuMeanLaminar, 'T'
// wall) at the same x* = L/(Dh·Re·Pr). Swept over the channel's aspect ratio ε = s/H, Re and Pr.
// `node validation/cfd-calibrate.js [base|fine] [filter]`
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { channelCase } from '../server/cfd/channel.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { evenlyHeated } from '../server/cfd/compare.js';
import { nuMeanLaminar, nuFdSink, fReFd } from '../src/engine/thermal/correlations.js';
import { props } from '../src/engine/thermal/properties.js';
import { MATERIALS } from '../src/lib/thermal/design.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15;
MATERIALS.isothermal = { label: 'isothermal (calibration)', k: 2e4, rho: 2700, cp: 900 };
const RES = { U: 1e-6, p_rgh: 1e-6, h: 1e-7, hSolid: 1e-7 };

// [label, fluid, gap s mm, fin height H mm, Re, { t: fin mm, mat: the real material }]: fin 1 mm, L 100 mm, 10 fins
export const MATRIX = [
  ...[[2, 40], [3.5, 35], [5, 25], [8, 20]].flatMap(([s, H]) => [300, 800, 1600].map((Re) => [`air ε${(s / H).toFixed(2)} Re${Re}`, 'air', s, H, Re])),
  ...[[1.5, 15], [3, 10]].flatMap(([s, H]) => [200, 800].map((Re) => [`water ε${(s / H).toFixed(2)} Re${Re}`, 'water', s, H, Re])),
];
// liquids, wider (docs/calibration.md, "Liquids"): the fluid's Pr, the fin's conductance (material, thickness) and r
const liq = (fluid, s, H, Re, t = 1, mat = 'cu110') => [`${fluid} ε${(s / H).toFixed(2)} Re${Re} t${t} ${mat}`, fluid, s, H, Re, { t, mat }];
export const LIQUIDS = [
  liq('water', 1.5, 15, 800, 1, 'al6063'), liq('water', 3, 10, 800, 1, 'al6063'), liq('water', 1.5, 15, 200, 1, 'al6063'),
  liq('water', 1.5, 15, 800, 0.5), liq('water', 3, 10, 800, 0.5), liq('water', 1.5, 15, 800, 2), liq('water', 3, 10, 800, 2),
  liq('water', 2, 10, 400), liq('water', 2, 10, 400, 1, 'al6063'), liq('water', 1, 5, 800, 0.5),
  liq('eg50', 1.5, 15, 200), liq('eg50', 1.5, 15, 800), liq('eg50', 3, 10, 200), liq('eg50', 3, 10, 800), liq('eg50', 2, 10, 400, 1, 'al6063'),
  liq('pg50', 2, 10, 200), liq('pg50', 2, 10, 800, 1, 'al6063'),
  liq('silicone', 2, 10, 400), liq('silicone', 2, 10, 1200, 1, 'al6063'),
];

// material: 'isothermal' (the correlation alone) or the real one (aluminium in air, copper in water: the conjugate
// case, where the wall condition between isothermal and uniform flux matters)
export function calibrationDesign(fluid, s, H, Re, material = 'isothermal', opts = {}) {
  const t = opts.t ?? 1, N = 10, L = 100, Tin = 25, pr = props(fluid, Tin + 1);
  const Dh = (2 * s * H) / (s + H) * 1e-3, Uch = (Re * pr.mu) / (pr.rho * Dh);
  const mdot = pr.rho * Uch * N * s * 1e-3 * H * 1e-3, P = mdot * pr.cp * 2; // a 2 K coolant rise
  const changes = [
    { path: 'base.L', value: L }, { path: 'base.W', value: N * (s + t) }, { path: 'base.t', value: 4 },
    { path: 'fin.H', value: H }, { path: 'fin.t', value: t }, { path: 'fin.N', value: N },
    { path: 'coolant.fluid', value: fluid }, { path: 'coolant.Tin', value: Tin },
    { path: 'coolant.spec', value: 'flow' },
    { path: 'coolant.Q', value: (Uch * N * s * H * 1e-6) / (fluid === 'air' ? 4.719474e-4 : 1 / 60000) },
    { path: 'sources.0.P', value: Math.max(0.01, P) },
  ];
  const d = applyChanges(completeDesign(), changes);
  d.material = material === 'real' ? opts.mat ?? (fluid === 'air' ? 'al6063' : 'cu110') : 'isothermal';
  return { d: evenlyHeated(d), Dh, Uch, pr, L: L * 1e-3, s: s * 1e-3, H: H * 1e-3 };
}

// the composite's prediction for the channel
export function composite({ fluid, s, H, Re }) {
  const pr = props(fluid, 26), Dh = (2 * s * H) / (s + H) * 1e-3, eps = Math.min(s, H) / Math.max(s, H), xs = 0.1 / (Dh * Re * pr.Pr);
  // the solver's composite: the three-wall fully developed limit (nu4: with Shah & London's four-wall one, as it was)
  const n3 = nuFdSink(s / H, 'T');
  return { xs, eps, Pr: pr.Pr, nu: nuMeanLaminar(xs, pr.Pr, eps, 'T', n3), nu4: nuMeanLaminar(xs, pr.Pr, eps, 'T'), nuFd: n3, fRe: fReFd(eps) };
}

export async function cfdNu(label, fluid, s, H, Re, mesh = 'base', material = 'isothermal', opts = {}) {
  const c = calibrationDesign(fluid, s, H, Re, material, opts), { files, meta } = channelCase(c.d, mesh, { residual: RES, procs: 4, endTime: 3000 });
  const dir = path.join(root, 'cfd', 'runs', 'calibrate', `${material}-${mesh}-${label.replace(/[^\w.]+/g, '-')}`);
  writeCase(dir, files);
  const r = await runCase(dir);
  if (!r.ok) throw new Error(`${label}: ${r.out.slice(-800)}`);
  const m = readMonitors(dir), last = (re) => { const e = Object.entries(m).find(([k]) => re.test(k))[1]; return e[e.length - 1][1]; };
  const Tin = meta.Tin + K, Tout = last(/outletT/), Tw = last(/wallT/), mdot = last(/outletFlow/);
  const Q = mdot * meta.props.cp * (Tout - Tin), lmtd = (Tout - Tin) / Math.log((Tw - Tin) / (Tw - Tout));
  const A = c.L * c.H + (c.L * c.s) / 2; // the unit cell's wetted wall: one fin face and half the floor
  const h = Q / (A * lmtd), nu = (h * c.Dh) / meta.props.k;
  const log = fs.readFileSync(path.join(dir, 'log.chtMultiRegionSimpleFoam'), 'utf8');
  return { nu, baseRise: last(/baseBottom\//) - Tin, wallRise: last(/wallT/) - Tin, iterations: (log.match(/^Time = /gm) || []).length, converged: /converged in all regions/.test(log), cells: meta.cells, seconds: r.ms / 1000 };
}

// the solver on the same channel: its base underside mean rise with the wall condition auto (the blend), 'T' or 'H'
export async function solverRises(fluid, s, H, Re, material, opts = {}) {
  const { solveSteady } = await import('../src/engine/thermal/index.js');
  const c = calibrationDesign(fluid, s, H, Re, material, opts), out = {};
  // constant properties, as the CFD has them; T and H bare (no conjugate factor), 'auto' the model as it runs
  const cp = { constProps: c.d.coolant.Tin + (fluid === 'air' ? 2.5 : 1) };
  for (const wall of ['auto', 'T', 'H']) {
    const st = solveSteady({ ...c.d, solver: { res: 'normal' } }, wall === 'auto' ? cp : { ...cp, wall, legacyBlend: true }), m = st.mesh;
    let sum = 0, a = 0; for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) { const w = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]); sum += st.T[j * m.nx + i] * w; a += w; }
    out[wall] = sum / a - c.d.coolant.Tin;
    if (wall === 'auto') {
      out.beta = st.beta.reduce((p, q) => p + q, 0) / st.beta.length;
      let sw = 0, aw = 0; st.net.conv.forEach((cv) => { sw += cv.A * st.T[cv.node]; aw += cv.A; });
      out.wallRise = sw / aw - c.d.coolant.Tin; // the wetted wall's mean (node temperatures: within 0.2% of the surface's)
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // node validation/cfd-calibrate.js iso|real [base|fine] [filter]
  // node validation/cfd-calibrate.js iso|real [base|fine] [filter] [matrix|liquids]
  const material = process.argv[2] === 'real' ? 'real' : 'isothermal', mesh = process.argv[3] || 'base', filter = process.argv[4] === '-' ? '' : process.argv[4];
  const set = process.argv[5] === 'liquids' ? LIQUIDS : MATRIX, tag = process.argv[5] === 'liquids' ? '-liquids' : '';
  const rows = [];
  if (material === 'isothermal') console.log('| Case | x* | ε | Pr | Nu, CFD | Nu, composite | composite / CFD | iterations |\n|---|---|---|---|---|---|---|---|');
  else console.log('| Case | x* | β (solver) | rise, CFD (K) | solver, blend | solver, T | solver, H | β that matches CFD | iterations |\n|---|---|---|---|---|---|---|---|---|');
  for (const [label, fluid, s, H, Re, opts = {}] of set.filter((m) => !filter || m[0].includes(filter))) {
    const p = composite({ fluid, s, H, Re });
    try {
      const c = await cfdNu(label, fluid, s, H, Re, mesh, material, opts);
      if (material === 'isothermal') {
        rows.push({ label, fluid, s, H, Re, opts, ...p, nuCfd: c.nu });
        console.log(`| ${label} | ${p.xs.toFixed(4)} | ${p.eps.toFixed(3)} | ${p.Pr.toFixed(2)} | ${c.nu.toFixed(3)} | ${p.nu.toFixed(3)} | ${(p.nu / c.nu).toFixed(3)} | ${c.iterations}${c.converged ? '' : ' (cap)'} |`);
      } else {
        const r = await solverRises(fluid, s, H, Re, 'real', opts), pct = (v) => `${v.toFixed(3)} (${((v / c.baseRise - 1) * 100).toFixed(1)}%)`;
        const bEff = (c.baseRise - r.T) / (r.H - r.T);
        rows.push({ label, fluid, s, H, Re, opts, ...p, cfd: c.baseRise, cfdWall: c.wallRise, rise: r, bEff }); // rise: the solver's, kept apart (its H is a wall condition, not the fin height)
        console.log(`| ${label} | ${p.xs.toFixed(4)} | ${r.beta.toFixed(2)} | ${c.baseRise.toFixed(3)} | ${pct(r.auto)} | ${pct(r.T)} | ${pct(r.H)} | ${bEff.toFixed(2)} | ${c.iterations}${c.converged ? '' : ' (cap)'} |`);
      }
    } catch (e) { console.log(`| ${label} | FAILED ${e.message.slice(-200)} |`); }
  }
  fs.mkdirSync(path.join(root, 'cfd', 'runs', 'calibrate'), { recursive: true });
  fs.writeFileSync(path.join(root, 'cfd', 'runs', 'calibrate', `${material}-${mesh}${tag}${filter ? '-' + filter.replace(/[^\w.]+/g, '_') : ''}.json`), JSON.stringify(rows, null, 1));
}
