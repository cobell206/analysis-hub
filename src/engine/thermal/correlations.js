// Heat transfer and pressure drop for each fin type, the bypass of an open sink, and the flow's operating point. SI
// throughout (the design's mm are converted here). Section numbers (§) are docs/thermal-solver.md's, where each
// formula's source, range and accuracy are.
//
//   Plate fins (§4.4.1–4.4.2): laminar, the recalibrated three-asymptote composite for the mean Nusselt number of
//     simultaneously developing flow, referenced to the local bulk temperature, for an isothermal (T) and a uniform-flux
//     (H) wall, blended per stream by how much the wall warms along the flow; cell values by differencing x·h_m(x).
//     Liquids get (μb/μw)^0.14. Turbulent: Gnielinski with its entry factor; between Re 2300 and 4000 a linear blend.
//     Friction: the Muzychka–Yovanovich apparent friction factor, Petukhov at Jones's equivalent Re; no laminar entry
//     loss beyond it (turbulent: 0.42(1 − σ²)), the exit's recovery on the jets' developed profile (§4.6.1 as built,
//     checked against duct CFD: docs/bypass.md); the drop to the exit plane, or mixed out where a duct carries on.
//   Offset strip fins (§4.4.4): Manglik & Bergles j and f, uniform over the core.
//   Round pins (§4.4.3): Žukauskas (1987 constants) blended across his Re bands, row by row; Khan, Culham & Yovanovich
//     as the optimistic bound on h. The pressure drop: Gaddis & Gnielinski (docs/pins.md: Khan et al.'s single fit,
//     used before, reads 1.4–3× Žukauskas & Ulinskas's own relations and the 2D CFD at pitches above 2·D).
//   Open sinks (§4.6.2): a two-path total-pressure balance between the fins and the bypass, with the wake's suction
//     on the fins' exit (BYPASS.wake, fitted to measurements and checked against CFD: docs/bypass.md). Fan and pump curves quadratic (§4.6.3).
import { FLUIDS, MATERIALS, finPitch, isPin } from '../../lib/thermal/design.js';
import { pinCenters } from '../../lib/thermal/geometry.js';

const MM = 1e-3, CFM = 4.719474e-4, LPM = 1 / 60000;
// The wall condition and the conjugate factor for plate channels (faceH; docs/calibration.md, fitted on half of 35
// conjugate CFD channels, air and liquids, checked on the other half):
//  β, the share of the way from the isothermal-wall correlation to the uniform-flux one, from how well the solid evens
//    out the wall along the flow: m_x·L = L·√(h·P_wet / (k_s·A_solid)) per channel; β = 1 − exp(−(m_x·L / 6.2)^0.9)
//    (air sinks 0.1–0.35, liquid cold plates 0.4–0.85)
//  φ = φ_FD^0.6 on h: the uneven wall round a real fin (cooler at the tip, the corners' low h) against the one h the
//    solver couples it with; φ_FD exact for fully developed flow (tools/ductConjugate.js), from r and the fin's mH
export const BLEND_MODEL = { lambda: 6.2, n: 0.9, phiExp: 0.6 };
export const BLEND = 0.12; // the previous calibration's constant (opts.legacyBlend), kept for before/after comparisons
// φ_FD against r = s/H (rows) and mH = H·√(2h/(k_s·t)) at the three-wall Nu_H1 h (columns); φ = 1 at mH = 0
const CONJ = {"R":[0.02,0.05,0.1,0.15,0.2,0.3,0.4,0.5,0.7,1,1.5,2,3],"MH":[0.25,0.5,0.75,1,1.25,1.5,1.75,2,2.5,3,4,5],"phi":[[0.9998,0.9968,0.9888,0.9721,0.9437,0.9031,0.852,0.7942,0.6727,0.5602,0.3877,0.2762],[0.9999,0.9946,0.9824,0.9603,0.9257,0.8792,0.8233,0.7621,0.6383,0.5274,0.3621,0.2574],[0.997,0.9878,0.9695,0.9393,0.8964,0.8422,0.7807,0.7162,0.5918,0.4851,0.3322,0.2381],[0.9956,0.9829,0.959,0.9219,0.8721,0.8122,0.747,0.6809,0.5581,0.4566,0.3154,0.2306],[0.9942,0.9783,0.9496,0.9068,0.8515,0.7878,0.7206,0.6542,0.5348,0.439,0.3088,0.2324],[0.9923,0.971,0.9345,0.8834,0.8214,0.7539,0.6862,0.6222,0.5124,0.4282,0.3184,0.2565],[0.991,0.9659,0.9241,0.8684,0.8039,0.7367,0.6719,0.6124,0.5139,0.4409,0.349,0.2991],[0.9902,0.9624,0.9179,0.8605,0.7966,0.7323,0.6721,0.6182,0.5313,0.4687,0.3919,0.3514],[0.9874,0.9582,0.9136,0.8595,0.8027,0.7484,0.6996,0.6575,0.5918,0.546,0.4909,0.4616],[0.9905,0.965,0.9284,0.8869,0.8458,0.8081,0.7752,0.7472,0.7037,0.6728,0.6338,0.6117],[0.9926,0.981,0.9649,0.9477,0.9317,0.9181,0.907,0.8981,0.8852,0.8762,0.8647,0.8574],[0.9994,0.999,0.9993,1.0001,1.0011,1.0015,1.0011,1,0.9958,0.9904,0.9794,0.9703],[1.0036,1.0149,1.0297,1.0437,1.0542,1.0606,1.0631,1.0628,1.0573,1.049,1.0324,1.0198]]};
export function conjugatePhiFd(r, mH) {
  if (!(mH > 0)) return 1;
  const { R, MH, phi } = CONJ, lr = Math.log(clamp(r, R[0], R.at(-1))), m = Math.min(mH, MH.at(-1));
  let i = 0; while (i < R.length - 2 && Math.log(R[i + 1]) < lr) i++;
  const u = (lr - Math.log(R[i])) / (Math.log(R[i + 1]) - Math.log(R[i]));
  const col = (row) => { const xs = [0, ...MH], ys = [1, ...row]; let j = 0; while (j < xs.length - 2 && xs[j + 1] < m) j++; const v = (m - xs[j]) / (xs[j + 1] - xs[j]); return ys[j] + v * (ys[j + 1] - ys[j]); };
  return col(phi[i]) + u * (col(phi[i + 1]) - col(phi[i]));
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---- geometry the coolant sees ----
export function channelGeometry(d, mesh) {
  const { L, W } = d.base, f = d.fin, c = d.coolant, H = f.H * MM, Lm = L * MM, Wm = W * MM;
  const open = c.duct === 'open' && !FLUIDS[c.fluid].liquid;
  const laneArea = mesh.lanes.map((l) => (l.y1 - l.y0) * MM * H);
  // the duct around an open sink: the clearances over the tips and beside it; the base below the duct's floor
  const Wd = Wm + (open ? 2 * c.side * MM : 0), Hd = H + (open ? c.tip * MM : 0), Ad = Wd * Hd;
  const g = { type: f.type, L: Lm, W: Wm, H, front: Wm * H, laneArea, open, Ad, Abp: Ad - Wm * H, Pbp: 2 * (Wd + Hd) + Wm + 2 * H, smooth: c.inlet !== 'turbulent', exit: c.exit === 'duct' ? 'duct' : 'free' };
  if (isPin(f.type)) {
    const D = f.D * MM, ST = (W / f.ny) * MM, SL = (L / f.nx) * MM;
    return { ...g, D, ST, SL, NL: f.nx, n: pinCenters(d).length, Ach: Wm * H, sigma: (ST - D) / ST };
  }
  const t = f.t * MM, s = finPitch(d).gap * MM, freeW = Wm - f.N * t;
  const out = { ...g, t, s, N: f.N, Ach: freeW * H, sigma: freeW / Wm, Dh: (2 * s * H) / (s + H), eps: Math.min(s, H) / Math.max(s, H) };
  if (f.type === 'strip') {
    out.ls = (L / Math.max(1, Math.round(L / f.Ls))) * MM;
    out.DhMB = (4 * s * H * out.ls) / (2 * (s * out.ls + H * out.ls + t * H) + t * s);
  }
  return out;
}

// ---- laminar channels (§4.4.1) ----
const nuFdT = (e) => 7.541 * (1 - 2.61 * e + 4.97 * e * e - 5.119 * e ** 3 + 2.702 * e ** 4 - 0.548 * e ** 5);
const nuFdH = (e) => 8.235 * (1 - 2.0421 * e + 3.0853 * e * e - 2.4765 * e ** 3 + 1.0578 * e ** 4 - 0.1861 * e ** 5);
export const fReFd = (e) => 24 * (1 - 1.3553 * e + 1.9467 * e * e - 1.7012 * e ** 3 + 0.9564 * e ** 4 - 0.2537 * e ** 5);

// The fully developed Nusselt number of a heat sink channel: both fins and the base heated, the shroud on the tips
// adiabatic, for the isothermal (T) and uniform-flux (H1) walls, against r = gap / fin height (r > 1: fins shorter
// than the gap). Shah & London's fit above heats all four walls: for r = 0.1–0.5 it is 4–14% low, for r > 1 up to 40%
// high. Computed exactly (to 0.2%) by tools/ductNu.js, which reproduces Shah & London's four-wall values to 0.3%;
// it explains the composite's under-prediction against CFD at long x* (docs/calibration.md). [r, Nu_T, Nu_H]
const SINK_FD = [[0.01,7.3839,8.1032],[0.02,7.2316,7.9732],[0.04,6.942,7.7234],[0.06,6.6728,7.4865],[0.08,6.4225,7.2618],[0.1,6.1898,7.0486],[0.125,5.9225,6.7975],[0.15,5.6794,6.5625],[0.2,5.259,6.1375],[0.25,4.914,5.7674],[0.3,4.6286,5.4449],[0.4,4.1927,4.9277],[0.5,3.8751,4.5424],[0.6,3.63,4.2493],[0.8,3.2715,3.8383],[1,3.0254,3.5704],[1.25,2.8217,3.3575],[1.6,2.6636,3.201],[2,2.5929,3.1426],[3,2.6464,3.2426],[5,2.9778,3.6456],[10,3.6011,4.2972]];
export function nuFdSink(r, wall) {
  const col = wall === 'T' ? 1 : 2, lr = Math.log(clamp(r, SINK_FD[0][0], SINK_FD.at(-1)[0]));
  let k = 0;
  while (k < SINK_FD.length - 2 && Math.log(SINK_FD[k + 1][0]) < lr) k++;
  const a = SINK_FD[k], b = SINK_FD[k + 1], u = (lr - Math.log(a[0])) / (Math.log(b[0]) - Math.log(a[0]));
  return a[col] + u * (b[col] - a[col]);
}
// 'sink' (the channel as it is: three walls heated) or 'four' (Shah & London's fit, as the spec had it), for comparison
let channelWalls = 'sink';
export const setChannelWalls = (v) => { channelWalls = v; };

// The mean Nusselt number from the inlet to x* = x/(Dh Re Pr), against the local bulk temperature; wall 'T' or 'H'.
// nfd: the fully developed limit to blend toward (default Shah & London's four-wall value at eps).
export function nuMeanLaminar(xs, Pr, eps, wall, nfdIn) {
  const T = wall === 'T', CL = T ? 0.641 : 0.7755;
  const fPr = T ? 0.564 / (1 + (1.664 * Pr ** (1 / 6)) ** 4.5) ** (2 / 9) : 0.886 / (1 + (1.909 * Pr ** (1 / 6)) ** 4.5) ** (2 / 9);
  const nfd = nfdIn ?? (T ? nuFdT(eps) : nuFdH(eps)), n = 3.5, m = 0.84 + 2.47 * Pr ** 0.085;
  const a = ((2 * fPr) / Math.sqrt(xs)) ** m, b = (CL * (fReFd(eps) / xs) ** (1 / 3)) ** n;
  return (a + (b + nfd ** n) ** (m / n)) ** (1 / m);
}
// The apparent (Fanning) friction factor of developing laminar flow over a length at x+ = L/(Dh Re): f·Re.
export const fAppRe = (xp, eps) => Math.hypot(3.44 / Math.sqrt(xp), fReFd(eps));

// ---- turbulent (§4.4.2) ----
const darcy = (Re) => (0.79 * Math.log(Re) - 1.64) ** -2;
export const gammaT = (Re) => clamp((Re - 2300) / 1700, 0, 1);
function nuGnielinski(Re, Pr) {
  const f = darcy(Math.max(Re, 2300));
  return ((f / 8) * (Re - 1000) * Pr) / (1 + 12.7 * Math.sqrt(f / 8) * (Pr ** (2 / 3) - 1));
}

// Where a plate channel's flow may start its transition (m from the inlet). Behind a turbulent inlet (a fan's swirl,
// blunt fin edges) from the start, as the duct criterion Re_Dh > 2300 assumes. Behind a smooth inlet not before the
// boundary layers have grown across the channel (the hydrodynamic entry length, 0.05·Re·Dh) or a flat plate's
// boundary layer would transition (Re_x = 3·10⁵), whichever comes first. Teertstra's measurements stay laminar to
// Re_Dh ≈ 3600 in a 115 mm channel, and laminar CFD agrees with the laminar correlations there (docs/validation.md).
export function transitionAt(g, pr, U) {
  if (!g.smooth) return 0;
  const Re = (pr.rho * U * g.Dh) / pr.mu;
  return Math.min(0.05 * Re * g.Dh, (3e5 * pr.mu) / (pr.rho * Math.max(U, 1e-9)));
}
// the share of the turbulent blend at x: none before the transition point, all of it a fifth of that distance on
const developed = (x, xt) => (xt <= 0 ? 1 : clamp((x - xt) / (0.2 * xt), 0, 1));

// The plate channel's cell-averaged h between x0 and x1 (m) for wall condition 'T' or 'H': laminar and turbulent
// each cell-averaged, blended by the transition factor at the cell's middle.
function plateCellH(g, pr, U, x0, x1, wall, Kturb) {
  const Re = (pr.rho * U * g.Dh) / pr.mu, gt = gammaT(Re) * developed((x0 + x1) / 2, transitionAt(g, pr, U));
  const cell = (xNu) => ((xNu(x1) - xNu(x0)) / (x1 - x0)) * (pr.k / g.Dh);
  const nfd = channelWalls === 'sink' ? nuFdSink(g.s / g.H, wall) : undefined;
  const lam = cell((x) => (x <= 0 ? 0 : x * nuMeanLaminar(x / (g.Dh * Math.max(Re, 1) * pr.Pr), pr.Pr, g.eps, wall, nfd)));
  if (!gt) return lam;
  const turb = cell((x) => (x <= 0 ? 0 : nuGnielinski(Re, pr.Pr) * Kturb * (x + g.Dh ** (2 / 3) * x ** (1 / 3))));
  return (1 - gt) * lam + gt * turb;
}

// the plate core's loss on the channel's dynamic head: friction, entry, exit; muRatio μ_wall/μ_bulk (liquids). Past
// the transition point the friction blends toward Petukhov's, over the share of the length that is past it.
//   Entry: laminar, none of its own. The apparent friction starts from a uniform profile at the channels' mouth and
//     carries the entry's excess shear and the profile's growing momentum; duct CFD of two shrouded sinks (σ 0.64 and
//     0.76, Re_Dh 480–1900) leaves the entry ≈ 0 beyond it (docs/bypass.md). Turbulent: a sudden contraction's
//     0.42(1 − σ²), blended in with the turbulent share.
//   Exit: the channels' jets carry a momentum flux β·ρU² (β → 1.2 as the laminar profile develops between plates, 1
//     for a turbulent one); mixing out in a duct of the sink's face recovers ρ(βσU² − σ²U²), so Ke = 1 − 2βσ + σ²
//     (Borda–Carnot's (1 − σ)² at β = 1). The CFD's exit profiles: β 1.19 and 1.16 against this 1.19 and 1.18.
function plateCore(g, pr, U, muRatio = 1) {
  const Re = Math.max(1e-6, (pr.rho * U * g.Dh) / pr.mu), xt = transitionAt(g, pr, U);
  const gt = gammaT(Re) * (xt > 0 ? clamp(1 - xt / g.L, 0, 1) : 1), xp = g.L / (g.Dh * Re);
  const fLam = (fAppRe(xp, g.eps) / Re) * muRatio ** 0.58;
  const ReJ = Re * (2 / 3 + (11 / 24) * g.eps * (2 - g.eps));
  const f = gt ? (1 - gt) * fLam + (gt * darcy(Math.max(ReJ, 2300)) * muRatio ** 0.25) / 4 : fLam;
  const beta = 1 + (1 - gt) * 0.2 * Math.sqrt(Math.min(1, xp / 0.011)), sg = g.sigma;
  return { Re, friction: 4 * f * (g.L / g.Dh), Kc: gt * 0.42 * (1 - sg * sg), Ke: 1 - 2 * beta * sg + sg * sg, beta, gt, xt };
}

// ---- offset strips (§4.4.4) ----
export function stripJF(g, Re) {
  const a = g.s / g.H, dl = g.t / g.ls, gm = g.t / g.s;
  const j = 0.6522 * Re ** -0.5403 * a ** -0.1541 * dl ** 0.1499 * gm ** -0.0678 * (1 + 5.269e-5 * Re ** 1.34 * a ** 0.504 * dl ** 0.456 * gm ** -1.055) ** 0.1;
  const f = 9.6243 * Re ** -0.7422 * a ** -0.1856 * dl ** 0.3053 * gm ** -0.2659 * (1 + 7.669e-8 * Re ** 4.429 * a ** 0.92 * dl ** 3.767 * gm ** 0.236) ** 0.1;
  return { j, f };
}
function stripCore(g, pr, U) {
  const Re = Math.max(1, (pr.rho * U * g.DhMB) / pr.mu), { f } = stripJF(g, Re);
  return { Re, friction: 4 * f * (g.L / g.DhMB), Kc: 0.42 * (1 - g.sigma ** 2), Ke: (1 - g.sigma) ** 2 };
}

// ---- pin banks (§4.4.3) ----
export function vmaxRatio(g) {
  let r = g.ST / (g.ST - g.D);
  if (g.type === 'pin-staggered') r = Math.max(r, g.ST / (2 * (Math.hypot(g.SL, g.ST / 2) - g.D)));
  return r;
}
// Žukauskas's bands [Re up to, C, m]
function zukBands(g) {
  if (g.type === 'pin-inline') return [[100, 0.9, 0.4], [1000, 0.52, 0.5], [2e5, 0.27, 0.63], [Infinity, 0.021, 0.84]];
  const r = g.ST / g.SL;
  return [[500, 1.04, 0.4], [1000, 0.71, 0.5], [2e5, r < 2 ? 0.35 * r ** 0.2 : 0.4, 0.6], [Infinity, 0.022, 0.84]];
}
// Nu_D on a fully developed row, blended in ln Re over ±20% around each band's boundary
export function nuZukauskas(g, Re, Pr, Prw) {
  const B = zukBands(g), nu = (k) => B[k][1] * Re ** B[k][2];
  let v = nu(B.findIndex((b) => Re < b[0]));
  for (let q = 0; q < B.length - 1; q++) {
    const lo = B[q][0] / 1.2, hi = B[q][0] * 1.2;
    if (Re > lo && Re < hi) { const w = Math.log(Re / lo) / Math.log(hi / lo); v = (1 - w) * nu(q) + w * nu(q + 1); }
  }
  return v * Pr ** 0.36 * (Pr / Prw) ** 0.25;
}
export function nuKhan(g, Re, Pr) {
  const a = g.ST / g.D, b = g.SL / g.D;
  const C1 = g.type === 'pin-inline' ? (0.25 + Math.exp(-0.55 * b)) * a ** 0.285 * b ** 0.212 : (0.61 * a ** 0.091 * b ** 0.053) / (1 - 2 * Math.exp(-1.09 * b));
  return C1 * Re ** 0.5 * Pr ** (1 / 3);
}
// Martin & Gnielinski's heat transfer from the pressure drop (the generalized Lévêque equation; KIT, "Calculation of
// heat transfer from pressure drop in tube bundles", eqs. 1–7): Nu_D = 0.404·Pr^⅓·(x_f·ξ·Re²·d_h/L)^⅓, ξ Gaddis &
// Gnielinski's for many rows, d_h = (4a/π − 1)·D (4ab/π for b < 1, where ξ is also taken per b), L the longitudinal
// pitch in line, the diagonal staggered. x_f, the friction's share of the drop, 0.5 for both (their fit to 1606 in-line
// and 1457 staggered measured points: 0.54 and 0.46, RMS 19.5% and 13.7%). Unlike Žukauskas it has the pitch: against
// the 2D periodic cell, in-line at Re_D 50, a = 2–3, within 8% where Žukauskas reads 23–59% over (docs/pins.md); their
// in-line data fall lower still below Re_D ~500.
export function nuLeveque(g, Re, Pr, xf = 0.5) {
  const a = g.ST / g.D, b = g.SL / g.D, inline = g.type === 'pin-inline';
  const dh = b >= 1 ? (4 * a) / Math.PI - 1 : (4 * a * b) / Math.PI - 1, L = inline ? b : Math.hypot(a / 2, b);
  const xi = pinF(g, Re, 10) / (b < 1 ? b : 1);
  return 0.404 * Pr ** (1 / 3) * (xf * xi * Re * Re * (dh / L)) ** (1 / 3);
}
// The relation a pin bank's Nu comes from: in line, Martin & Gnielinski's (Žukauskas's has no pitch and over-reads
// the cell and their data at low Re); staggered, Žukauskas's (the cell within 9% at Re_D 50–150, where Martin &
// Gnielinski's reads 27–37% under it). The other is the spread's other end; opts.pin picks one ('zukauskas' |
// 'leveque' | 'khan').
export const pinNuDefault = (type) => (type === 'pin-inline' ? 'leveque' : 'zukauskas');
export const PIN_NU = { zukauskas: 'Žukauskas (1987)', leveque: 'Martin & Gnielinski, from the pressure drop', khan: 'Khan et al. (2006)' };
// each row's own factor, Žukauskas's mean-over-N-rows correction taken apart (§4.4.3)
const ROWS = { 'pin-inline': [0.7, 0.9, 0.98], 'pin-staggered': [0.64, 0.88, 1.0] };
export const rowFactor = (type, row) => (row < 3 ? ROWS[type][row] : 1.03);
// A pin bank's pressure-drop coefficient per row, ξ = 2Δp/(N_L·ρ·V²), V in the narrowest section (vmaxRatio):
// Gaddis & Gnielinski (Int. Chem. Eng. 25, 1985; the VDI Heat Atlas's), as printed by Martin & Gnielinski (KIT,
// "Calculation of heat transfer from pressure drop in tube bundles", Appendix 9.1). A laminar part, a turbulent part
// blended in with Re, and for fewer than ten rows the entry and exit's share f_n,t (given for 5–10 rows, extended
// below). a = S_T/D, b = S_L/D; for staggered banks with b < ½√(2a + 1) the narrowest section is the diagonal, c.
// Valid 1 ≤ Re ≤ 3.5·10⁵. Against 2D periodic CFD of a staggered cell (docs/pins.md): −25 … −29% at Re 50–150.
export function pinF(g, Re, N = g.NL || 10) {
  const a = g.ST / g.D, b = g.SL / g.D, stag = g.type === 'pin-staggered', diag = stag && b < 0.5 * Math.sqrt(2 * a + 1), c = Math.hypot(a / 2, b);
  const lam = (280 * Math.PI * ((b ** 0.5 - 0.6) ** 2 + 0.75)) / ((diag ? c : a) ** 1.6 * (4 * a * b - Math.PI) * Re);
  const fn = N < 10 ? (diag ? ((2 * (c - 1)) / (a * (a - 1))) ** 2 : 1 / (a * a)) * (1 / Math.max(N, 1) - 0.1) : 0;
  if (stag) {
    const ft = 2.5 + 1.2 / (a - 0.85) ** 1.08 + 0.4 * (b / a - 1) ** 3 - 0.01 * (a / b - 1) ** 3;
    return lam + (ft / Re ** 0.25 + fn) * (1 - Math.exp(-(Re + 200) / 1000));
  }
  const ft = (0.22 + (1.2 * (1 - 0.94 / b) ** 0.6) / (a - 0.85) ** 1.3) * 10 ** (0.47 * (b / a - 1.5)) + 0.03 * (a - 1) * (b - 1);
  return lam + (ft / Re ** ((0.1 * b) / a) + fn) * (1 - Math.exp(-(Re + 1000) / 2000));
}
// Khan et al.'s single fit to Žukauskas & Ulinskas's relations (Khan's thesis, Waterloo 2004, eqs. 6.59–6.60), on the
// same head: kept for comparison. It follows them within ~15% for a ≤ 2 but turns up past a ≈ 2.7 (378.6/a^(13.1/a)
// has its minimum at a = e): 1.9× theirs at a = b = 2.5, Re 1000.
export function pinFKhan(g, Re) {
  const a = g.ST / g.D, b = g.SL / g.D;
  if (g.type === 'pin-inline') {
    const K1 = 1.009 * ((a - 1) / (b - 1)) ** (1.09 / Re ** 0.0553);
    return K1 * (0.233 + 45.78 / ((a - 1) ** 1.1 * Re));
  }
  const K1 = 1.175 * (b / (a * Re ** 0.3124)) + 0.5 * Re ** 0.0807;
  return (K1 * (378.6 / a ** (13.1 / a))) / Re ** (0.68 / a ** 1.29);
}

// The sink's loss at velocity U through the fins (plates and strips: the channels' mean velocity; pins: the superficial
// velocity over the finned face), as coefficients on ρU²/2: B (entry and core), Ke (exit), and the core alone; Re and
// the velocity the correlations use.
export function sinkLoss(g, pr, U, muRatio = 1) {
  if (isPin(g.type)) {
    const V = U * vmaxRatio(g), Re = Math.max(1, (pr.rho * V * g.D) / pr.mu), B = g.NL * pinF(g, Re) * (V / Math.max(U, 1e-12)) ** 2;
    return { B, Ke: 0, core: B, minor: 0, Re, Uc: V, gt: 0 };
  }
  const c = g.type === 'strip' ? stripCore(g, pr, U) : plateCore(g, pr, U, muRatio);
  return { B: c.Kc + c.friction, Ke: c.Ke, core: c.friction, minor: c.Kc + c.Ke, Re: c.Re, Uc: U, gt: c.gt ?? 0, xt: c.xt ?? 0 };
}

// ---- the flow (§4.6) ----
// The wake behind an open sink: its low pressure draws the fins' exit below the bypass's, by C_w of the bypass's
// dynamic head (a bluff body's base pressure, eased by the air bleeding through the fins). Without it the two-path
// balance sent 85–95% of the air round a sink with wide clearances. 0.3: what CFD of two sinks in their ducts wants
// for the split (Butterbaugh & Kang's 40 open points 0.3, Hossain's 20 0.31; from about 0 in tight ducts to 0.5 in
// wide ones, a trend one constant can't follow), and with the outside's heat (bypassH) what the measured resistances
// want too. Before the outside was counted they wanted 0.45–0.6, making up its heat with more air through the fins.
// outside: the outside faces' h over a laminar flat plate's (1: the CFD's heat within −2 … +3.5% at its own split).
// docs/bypass.md, validation/bypass.js, validation/bypass-cfd.js.
export const BYPASS = { wake: 0.3, outside: 1 };
// The bypass's loss from the upstream total pressure over its first L (m), in its dynamic heads: the contraction into
// it, friction along it, and its head (lost at its exit).
function bypassLossAt(g, pr, Ub, L) {
  const sb = g.Abp / g.Ad, Dbp = (4 * g.Abp) / g.Pbp;
  const Re = Math.max(1, (pr.rho * Ub * Dbp) / pr.mu), gt = gammaT(Re), fD = (1 - gt) * (96 / Re) + gt * darcy(Math.max(Re, 2300));
  return 1 + 0.42 * (1 - sb * sb) + fD * (L / Dbp);
}
// The channel velocity at which both paths lose the same total pressure, with U∞·Ad = U·Ach + Ub·Abp; g.L the length
// the two run side by side.
function balance(g, pr, Q, muRatio) {
  const gap = (U) => { const Ub = (Q - U * g.Ach) / g.Abp; return (1 + sinkLoss(g, pr, U, muRatio).B) * U * U - (bypassLossAt(g, pr, Ub, g.L) + BYPASS.wake) * Ub * Ub; };
  let lo = 0, hi = Q / g.Ach;
  for (let it = 0; it < 60; it++) { const m = (lo + hi) / 2; if (gap(m) > 0) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

// Leakage over the fin tips (docs/bypass.md): under a tip clearance the channels' tops are open to the bypass, so the
// two streams share one static pressure at every plane along the sink and the split holds plane by plane: at x, the
// channels' loss from the upstream total pressure (entry and friction over [0, x]) against the bypass's over the same
// stretch. Friction mounts along the channels, so their share falls: the front of the channels carries more air than
// the split's single velocity, the back less, the difference leaving over the tips into the bypass with its heat. Near
// a slow sink's saturation (the air between the fins close to their temperature) that front air is what carries the
// heat. The share at each x (mm) over the share at mid-length, where the split itself stands (C_w was set on the
// CFD's share there). Nothing fitted; plate fins (with side clearance only, the outer fins wall the channels in and
// the share holds along the sink, as the CFD has it). Against the CFD's share along 40 tip-clearance ducts within
// 0.05 at most (0.14 at worst), and with it the heated CFD's heat within ±3%; but the measured resistances want it
// left out (Hossain's rms 0.017 K/W without, 0.031 with), so the result leaves it out and the spread has it (solveSteady
// opts.leak).
export function tipLeak(g, pr, Q, xs, muRatio = 1) {
  const at = (x) => balance({ ...g, L: Math.max(x * MM, 1e-6) }, pr, Q, muRatio);
  const mid = at((g.L / MM) / 2);
  return Float64Array.from(xs, (x) => (mid > 0 ? at(x) / mid : 1));
}

// A total flow Q's split between the fins and an open sink's bypass, and the pressure drop the fan sees.
function split(g, pr, Q, muRatio) {
  const q = (U) => 0.5 * pr.rho * U * U;
  if (!g.open || Q <= 0) {
    // where the drop is taken to: the sink's exit plane, its jets discharging (into open air, a case, a plenum: their
    // head is lost), or once they have mixed out in a duct that carries on at the sink's face
    const U = Q / g.Ach, s = sinkLoss(g, pr, U, muRatio), dp = g.exit === 'duct' ? (s.B + s.Ke) * q(U) : (1 + s.B) * q(U) - q(Q / g.Ad);
    return { U, Ub: 0, Qf: Q, s, dp, core: s.core * q(U), minor: dp - s.core * q(U) };
  }
  const Uinf = Q / g.Ad, bypassLoss = (Ub) => bypassLossAt(g, pr, Ub, g.L);
  const U = balance(g, pr, Q, muRatio), Ub = (Q - U * g.Ach) / g.Abp, s = sinkLoss(g, pr, U, muRatio);
  // the static pressure drop once the streams have mixed: each stream's drop from the upstream total pressure to its
  // exit (the fins' into the wake, the bypass's at its own), area-weighted, less the momentum they carry out
  const exitDrop = (g.Ach * q(U) * (1 + s.B) + g.Abp * q(Ub) * bypassLoss(Ub)) / g.Ad;
  const dp = exitDrop + q(Uinf) - (pr.rho * (g.Ach * U * U + g.Abp * Ub * Ub)) / g.Ad;
  return { U, Ub, Qf: U * g.Ach, s, dp, core: s.core * q(U), minor: dp - s.core * q(U) };
}

// muRatio: μ_wall / μ_bulk for a liquid's friction (1 for gases and the first pass)
export function flowSolve(d, g, pr, muRatio = 1) {
  const c = d.coolant, liquid = FLUIDS[c.fluid].liquid;
  let supply = null, Q, Qmax = 0;
  if (c.spec === 'velocity') Q = c.U * g.Ad;
  else if (c.spec === 'flow') Q = c.Q * (liquid ? LPM : CFM);
  else {
    const p0 = c.spec === 'fan' ? c.fan.dp : c.pump.dp * 1000;
    Qmax = c.spec === 'fan' ? c.fan.Q * CFM : c.pump.Q * LPM;
    supply = (q) => p0 * (1 - (q / Qmax) ** 2);
    let lo = 0, hi = Qmax;
    for (let it = 0; it < 60; it++) { const m = (lo + hi) / 2; if (split(g, pr, m, muRatio).dp > supply(m)) hi = m; else lo = m; }
    Q = (lo + hi) / 2;
  }
  const sp = split(g, pr, Q, muRatio), s = sp.s;
  const mdot = pr.rho * sp.Qf, tot = g.laneArea.reduce((a, b) => a + b, 0);
  const qTop = Math.max(Q * 1.6, Qmax);
  const pin = isPin(g.type), Re = s.Re, gt = s.gt;
  const regime = pin ? (Re < 1000 ? 'Laminar wakes' : 'Turbulent wakes') : g.type === 'strip' ? (Re < 1000 ? 'Laminar' : 'Transitional') : gt === 0 ? 'Laminar' : gt === 1 ? 'Turbulent' : 'Transitional';
  return {
    Qtotal: Q, Qfins: sp.Qf, bypass: Q > 0 ? 1 - sp.Qf / Q : 0, Ub: sp.Ub, dp: sp.dp, parts: { core: sp.core, minor: sp.minor },
    coreLabel: pin ? 'Across the pin rows' : 'Along the channels', U: s.Uc, Uch: sp.U, Re, gt, xt: s.xt, regime,
    corr: pin ? `${PIN_NU[pinNuDefault(g.type)]}, row by row` : g.type === 'strip' ? 'Manglik & Bergles (1995)' : gt === 0 ? 'the developing laminar channel composite' : gt === 1 ? 'Gnielinski, with its entry length' : 'a blend of the laminar composite and Gnielinski',
    mdot, laneM: g.laneArea.map((a) => (mdot * a) / tot), pr, pumping: Q * sp.dp,
    curves: {
      sink: Array.from({ length: 41 }, (_, i) => { const q = (qTop * i) / 40; return [q, i ? split(g, pr, q, muRatio).dp : 0]; }),
      supply: supply ? Array.from({ length: 21 }, (_, i) => { const q = (Qmax * i) / 20; return [q, Math.max(0, supply(q))]; }) : null,
      op: { Q, dp: sp.dp },
    },
  };
}

// ---- h on every convection face (W/m²·K) ----
// opts.wall: 'auto' (the calibrated blend), 'T' or 'H'; opts.beta: a blend of its own; opts.pin: 'zukauskas' |
// 'leveque' | 'khan' (otherwise pinNuDefault).
// Returns { h, beta (per lane) }.
// An open sink's outside in the bypass (network's out faces: the outer fins' outside faces beside a side clearance, the
// tips under a tip clearance): each face's h as a laminar flat plate from the sink's leading edge in the bypass stream,
// the mean of h_x = 0.332·Re_x^½·Pr^⅓·k/x over the face's own stretch [x0, x1], times BYPASS.outside (the plate's
// boundary layer starts behind the sink's front corner, where the bypass separates; fitted to duct CFD, docs/bypass.md).
// Re_L stays below 5·10⁵ for any heat sink (300 mm at 15 m/s is 3·10⁵), so laminar.
export function bypassH(net, flow, pr) {
  const Ub = Math.max(flow.Ub || 0, 1e-6), c = 0.664 * pr.k * Math.cbrt(pr.Pr) * Math.sqrt((pr.rho * Ub) / pr.mu) * BYPASS.outside;
  return Float64Array.from(net.out, (o) => { const x0 = Math.max(0, o.x0) * MM, x1 = Math.max(o.x1 * MM, x0 + 1e-9); return (c * (Math.sqrt(x1) - Math.sqrt(x0))) / (x1 - x0); });
}

export function faceH(d, mesh, g, net, flow, propsAt, Tf, T, opts = {}) {
  const h = new Float64Array(net.conv.length), { xb } = mesh, liquid = FLUIDS[d.coolant.fluid].liquid;
  // each coolant cell's area-weighted wall temperature (the last pass's), for the property ratios and the T/H blend
  const wSum = new Float64Array(mesh.nFluid), wT = new Float64Array(mesh.nFluid);
  net.conv.forEach((c) => { const q = mesh.lanes[c.lane].off + c.ix; wSum[q] += c.A; wT[q] += c.A * T[c.node]; });
  const wall = (q) => (wSum[q] > 0 ? wT[q] / wSum[q] : Tf[q]);
  // Plate channels: each cell's h for the isothermal (T) and uniform-flux (H) wall, then the blend β and the conjugate
  // factor φ (BLEND_MODEL above) for the whole sink. opts.wall 'T' / 'H': the ends; opts.beta: a β of its own;
  // opts.betaShift: the model's β moved (the uncertainty band); opts.legacyBlend: the previous calibration (β 0.12, no
  // φ); opts.specRule: the spec's rule (the wall's rise along the flow over the coolant's), for before and after.
  const plate = g.type === 'plate', hT = new Float64Array(mesh.nFluid).fill(NaN), hH = new Float64Array(mesh.nFluid).fill(NaN);
  let b0 = 0, phi = 1, mxL = 0, mH = 0;
  if (plate) {
    const U = flow.Qfins / g.Ach;
    for (const ln of mesh.lanes) for (let ix = 0; ix < mesh.nx; ix++) {
      const q = ln.off + ix, pr = propsAt(Tf[q]), pw = propsAt(wall(q)), x0 = xb[ix] * MM, x1 = xb[ix + 1] * MM;
      const cst = opts.constProps != null, Kt = cst ? 1 : liquid ? (pr.Pr / pw.Pr) ** 0.11 : ((Tf[q] + 273.15) / (wall(q) + 273.15)) ** 0.45;
      const mu = liquid && !cst ? (pr.mu / pw.mu) ** (0.14 * (1 - gammaT((pr.rho * U * g.Dh) / pr.mu))) : 1;
      hT[q] = plateCellH(g, pr, U, x0, x1, 'T', Kt) * mu; hH[q] = plateCellH(g, pr, U, x0, x1, 'H', Kt) * mu;
    }
    // the sink's mean isothermal-wall h, for m_x·L
    let hA = 0, A = 0; net.conv.forEach((c) => { const v = hT[mesh.lanes[c.lane].off + c.ix]; if (v > 0) { hA += v * c.A; A += c.A; } });
    const ks = MATERIALS[d.material].k, tb = d.base.t * MM, Asol = (g.s + g.t) * tb + g.t * g.H, Pw = 2 * g.H + g.s;
    mxL = g.L * Math.sqrt(((A > 0 ? hA / A : 0) * Pw) / (ks * Asol));
    const BM = BLEND_MODEL, legacy = opts.legacyBlend;
    b0 = opts.wall === 'T' ? 0 : opts.wall === 'H' ? 1 : opts.beta ?? (legacy ? BLEND : clamp(1 - Math.exp(-((mxL / BM.lambda) ** BM.n)) + (opts.betaShift || 0), 0, 1));
    if (!legacy) {
      const r = g.s / g.H, kf = propsAt(d.coolant.Tin).k, hFd = (nuFdSink(r, 'H') * kf) / g.Dh;
      mH = g.H * Math.sqrt((2 * hFd) / (ks * g.t));
      // capped at 1: fins shorter than their gap (r > 1.5) come out slightly above, outside what CFD has checked
      phi = Math.min(1, conjugatePhiFd(r, mH)) ** BM.phiExp;
    }
  }
  const beta = mesh.lanes.map((ln) => {
    if (!opts.specRule || opts.wall) return b0;
    const rise = Tf[ln.off + mesh.nx - 1] - d.coolant.Tin;
    return rise > 1e-6 ? clamp((wall(ln.off + mesh.nx - 1) - wall(ln.off)) / rise, 0, 1) : 0;
  });
  const cache = new Float64Array(mesh.nFluid).fill(NaN);
  const cellH = (lane, ix, row) => {
    const q = mesh.lanes[lane].off + ix;
    if (!isPin(g.type) && !Number.isNaN(cache[q])) return cache[q];
    const pr = propsAt(Tf[q]), pw = propsAt(wall(q));
    let v;
    if (plate) {
      const b = beta[lane];
      v = phi * ((1 - b) * hT[q] + b * hH[q]);
      if (opts.hScale) v *= opts.hScale; // validation: a factor on the channel's h (validation/conjugate-fit.js)
    } else if (g.type === 'strip') {
      const U = flow.Qfins / g.Ach, Re = Math.max(1, (pr.rho * U * g.DhMB) / pr.mu), { j } = stripJF(g, Re);
      v = j * pr.rho * U * pr.cp * pr.Pr ** (-2 / 3);
    } else {
      const V = (flow.Qfins / g.Ach) * vmaxRatio(g), Re = Math.max(1, (pr.rho * V * g.D) / pr.mu);
      const which = opts.pin || pinNuDefault(g.type);
      const nu = which === 'khan' ? nuKhan(g, Re, pr.Pr) : (which === 'leveque' ? nuLeveque(g, Re, pr.Pr) : nuZukauskas(g, Re, pr.Pr, pw.Pr)) * rowFactor(g.type, row);
      v = (nu * pr.k) / g.D;
    }
    cache[q] = v;
    return v;
  };
  net.conv.forEach((c, q) => {
    const row = c.row ?? Math.min((g.NL || 1) - 1, Math.floor((((xb[c.ix] + xb[c.ix + 1]) / 2) * MM) / (g.SL || 1)));
    h[q] = cellH(c.lane, c.ix, row);
  });
  return { h, beta, phi, mxL, mH };
}

// The validity flags of a solution (§4.9), each a sentence for the page.
// The range the plate-channel model was calibrated over against conjugate CFD (docs/calibration.md): laminar, ducted,
// gap/height 0.05–0.4, the fin parameter mH (at the fully developed h) up to 2, m_x·L up to 12, Pr 0.7–50.
export const calibrated = (g, flow, st) => g.type === 'plate' && !g.open && flow.gt === 0 && flow.Re < 2300 && g.s / g.H >= 0.05 && g.s / g.H <= 0.4 && (st?.mH ?? 0) <= 2 && (st?.mxL ?? 0) <= 12 && flow.pr.Pr <= 50;

export function flags(d, g, flow, st) {
  const out = [], pr = flow.pr, Re = flow.Re;
  if (g.type === 'plate' && !g.open && flow.gt === 0 && Re < 2300 && st && !calibrated(g, flow, st)) out.push(`Outside the range the channel model was checked against CFD (gap/height 0.05–0.4, fin parameter mH up to 2, Pr up to 50; this sink: ${(g.s / g.H).toFixed(2)}, ${st.mH.toFixed(1)}, ${pr.Pr.toFixed(0)}). Expect ±10%.`);
  if (g.open) out.push(`Air bypasses an open sink. The split is a two-path model with the wake's suction, set from CFD of two sinks in their ducts (the share through the fins within about 10%, the drop a fan sees within about 20%, 35% at worst), and the sink's outside loses heat to the bypass as CFD shows. It matches two wind tunnel studies' resistances relative to a shrouded sink, and its absolute level is only checked to ±20%: treat the result as indicative.${d.coolant.tip > 0.5 && g.type === 'plate' ? ' Under a tip clearance, CFD has air leaking out over the fin tips along the sink, which carries more heat out of slow channels; the measurements don\'t show that gain, so the result leaves it out and the spread\'s low end has it.' : ''}`);
  if (g.type === 'plate' && flow.gt > 0 && flow.gt < 1) out.push(`Transitional channel flow (Re ${Math.round(Re)}): no correlation is reliable here, ±25%.`);
  if (g.type === 'plate' && g.smooth && Re > 2300 && flow.gt === 0) out.push(`Re ${Math.round(Re)} is above the duct transition (2300), but with a smooth inlet the flow stays laminar while it develops (the channel is ${Math.round(g.L * 1000)} mm, the entry length ${Math.round(flow.xt * 1000)} mm). Behind a fan, set the inlet to turbulent: the answer moves toward the turbulent one.`);
  if (g.type === 'strip') {
    const a = g.s / g.H, dl = g.t / g.ls, gm = g.t / g.s;
    if (Re < 120 || Re > 1e4) out.push(`Offset strips at Re ${Math.round(Re)}, outside the 120–10,000 Manglik & Bergles fitted.`);
    if (a < 0.134 || a > 0.997 || dl < 0.012 || dl > 0.048 || gm < 0.041 || gm > 0.121) out.push('Strip proportions outside Manglik & Bergles\'s tested cores (gap/height 0.13–1, thickness/length 0.012–0.048, thickness/gap 0.04–0.12).');
    if (pr.Pr > 15) out.push(`Pr ${pr.Pr.toFixed(0)}, above the strip correlation's 15.`);
  }
  if (isPin(g.type)) {
    if (g.H / g.D < 3) out.push('Short pins (under 3 diameters tall): the end walls dominate and tube-bank correlations over-predict.');
    if (pr.Pr > 500) out.push(`Pr ${pr.Pr.toFixed(0)}, above Žukauskas's 500.`);
    const a = g.ST / g.D, b = g.SL / g.D;
    if (a < 1.05 || b < 1.05 || a > 3 || b > 3) out.push(`Pin pitch ${a.toFixed(2)} × ${b.toFixed(2)} diameters, outside the 1.05–3 the pin-bank pressure drop was fitted for.`);
  }
  return out;
}

// Expected accuracy against a careful experiment (§5.4), for R_th and ΔP.
export function expected(g, flow, st) {
  if (g.open) return { rth: '±15–25%', dp: '±20%' };
  // inside the calibrated range: within 3.3% of CFD on 35 channels and 2% of Teertstra's sink, against experiments
  // that are themselves ±3–5% (docs/calibration.md)
  if (st && calibrated(g, flow, st)) return { rth: '±5%', dp: '±15%' };
  if (isPin(g.type)) return { rth: '±15–20%', dp: '±25–30%' };
  if (g.type === 'strip') return { rth: '±20%', dp: '±20%' };
  if (flow.gt > 0 && flow.gt < 1) return { rth: '±25%', dp: '±25%' };
  if (g.type === 'plate' && flow.Re > 2300 && flow.gt === 0) return { rth: '±15%', dp: '±20%' };
  if (flow.gt === 1) return { rth: '±15%', dp: '±15–20%' };
  return { rth: '±10%', dp: '±15%' };
}
