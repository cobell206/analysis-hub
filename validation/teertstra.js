// Validation E1 (docs/thermal-solver.md §5.2): Teertstra, Yovanovich & Culham's ducted plate-fin sink, our solver
// against their channel model, which matched their measurements with 2.1% RMS and 6% at most over the range run here.
// (The raw data points aren't in the spec; their model stands in for them, within that band.)
//
// Their sink: 15 channels of s = 2.18 mm between fins t = 1.25 mm, L = 115 mm, H = 49 mm, k = 200 W/m·K, ducted, air
// at channel velocity U = 1.877·U_a for an approach velocity U_a of 2–8 m/s, heated evenly over the base. They reduce
// each test to a channel Nusselt number on the mean fin-root temperature T_s:
//   Nu_b = Q_ch·s / (k·2·L·H·(T_s − T_a))   against   Re_b* = (ρ·U·s/μ)·(s/L)
// and their model is Nu_b = η·Nu_i (Nu_i the composite of §4.11, η the fin efficiency). Their definition counts the
// fins' heat only, so ours is reported both ways: the fins' heat (like for like) and all of it (the floor too).
//
// `node validation/teertstra.js` prints the table; test/validation.test.js holds it to its tolerance.
import { solveSteady } from '../src/engine/thermal/index.js';
import { wallMix } from '../src/engine/thermal/assemble.js';
import { props } from '../src/engine/thermal/properties.js';
import { DEFAULT_DESIGN } from '../src/lib/thermal/design.js';

const MM = 1e-3, S = 2.18, T = 1.25, L = 115, H = 49, NCH = 15, K = 200, TA = 22, P = 100;

export function teertstraDesign(Ua, res = 'normal') {
  const W = NCH * (S + T); // 15 fins at a pitch of s + t: 15 channels' worth of gap (two half channels at the edges)
  const Uch = 1.877 * Ua, Q = Uch * NCH * S * MM * H * MM;
  const d = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
  return Object.assign(d, {
    base: { L, W, t: 6 },
    fin: { type: 'plate', H, t: T, N: NCH },
    material: 'al6063t6', // k = 200
    tim: 0,
    sources: [{ id: 1, name: 'Heater', x: L / 2, y: W / 2, l: L, w: W, P }],
    coolant: { ...d.coolant, fluid: 'air', Tin: TA, spec: 'flow', Q: Q / 4.719474e-4, duct: 'ducted' },
    load: { ...d.load, kind: 'steady' },
    solver: { res },
  });
}

// Their model at approach velocity Ua: Re_b*, Nu_i, η and Nu_b = η·Nu_i (properties at the inlet).
export function teertstraModel(Ua) {
  const pr = props('air', TA), U = 1.877 * Ua, s = S * MM;
  const Re = ((pr.rho * U * s) / pr.mu) * (s / (L * MM));
  const Nu = (((Re * pr.Pr) / 2) ** -3 + (0.664 * Math.sqrt(Re) * pr.Pr ** (1 / 3) * Math.sqrt(1 + 3.65 / Math.sqrt(Re))) ** -3) ** (-1 / 3);
  const h = (Nu * pr.k) / s, m = Math.sqrt(((2 * h) / (K * T * MM)) * (1 + T / L)), eta = Math.tanh(m * H * MM) / (m * H * MM);
  return { Re, Nu, eta, Nub: eta * Nu };
}

// Our solver at approach velocity Ua, reduced their way.
export function teertstraSolver(Ua, res = 'normal', opts = {}) {
  const st = solveSteady(teertstraDesign(Ua, res), opts), { mesh, net, T: Tn, h, C } = st, fl = net.nB + net.nF, { nx, ny, nzf, nzb, xb, yb, zb, zf } = mesh;
  // the mean fin-root temperature: the interface between each fin's first cell and the base cell under it, by length
  let rootSum = 0, rootW = 0;
  for (const f of mesh.fins) for (let i = f.ix0; i < f.ix1; i++) {
    const under = [];
    for (let j = 0; j < ny; j++) { const m = (yb[j] + yb[j + 1]) / 2; if (m > f.y0 && m < f.y1) under.push(j); }
    const Tb = under.reduce((a, j) => a + Tn[((nzb - 1) * ny + j) * nx + i], 0) / under.length;
    const Tf = Tn[net.nB + f.off + (i - f.ix0) * nzf], hb = (zb[nzb] - zb[nzb - 1]) / 2, hf = (zf[1] - zf[0]) / 2;
    const w = xb[i + 1] - xb[i];
    rootSum += w * (Tb + ((Tf - Tb) * hb) / (hb + hf)); rootW += w;
  }
  const Ts = rootSum / rootW;
  // the fins' heat: each fin face's conductance against its coolant cell's mean temperature (as the solver couples it)
  const cell = new Map();
  net.conv.forEach((c, q) => { const key = c.lane * nx + c.ix, G = c.A / (1 / h[q] + (c.rw || 0)); const e = cell.get(key) || { G: 0 }; e.G += G; cell.set(key, e); });
  let qFins = 0, qAll = 0;
  net.conv.forEach((c, q) => {
    const G = c.A / (1 / h[q] + (c.rw || 0)), ln = mesh.lanes[c.lane], o = fl + ln.off + c.ix;
    const a = wallMix(cell.get(c.lane * nx + c.ix).G / C[c.lane][c.ix]), up = c.ix ? Tn[o - 1] : TA;
    const dq = G * (Tn[c.node] - (a * up + (1 - a) * Tn[o]));
    qAll += dq; if (c.kind === 'fin') qFins += dq;
  });
  const k = props('air', TA).k, A = 2 * L * MM * H * MM, nu = (q) => ((q / NCH) * S * MM) / (k * A * (Ts - TA));
  return { Nub: nu(qFins), NubAll: nu(qAll), Ts, qFins, qAll, unknowns: net.n };
}

export function teertstraTable(res = 'normal', opts = {}) {
  return [2, 3, 4, 5, 6, 7, 8].map((Ua) => {
    const m = teertstraModel(Ua), s = teertstraSolver(Ua, res, opts);
    return { Ua, Re: m.Re, eta: m.eta, model: m.Nub, fins: s.Nub, all: s.NubAll, dev: s.Nub / m.Nub - 1, devAll: s.NubAll / m.Nub - 1 };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pct = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
  console.log('| U_a (m/s) | Re_b* | η (model) | Nu_b, their model | Nu_b, ours (fins) | vs model | Nu_b, ours (fins + floor) | vs model |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const r of teertstraTable(process.argv[2] || 'normal')) console.log(`| ${r.Ua} | ${r.Re.toFixed(1)} | ${r.eta.toFixed(3)} | ${r.model.toFixed(3)} | ${r.fins.toFixed(3)} | ${pct(r.dev)} | ${r.all.toFixed(3)} | ${pct(r.devAll)} |`);
}
