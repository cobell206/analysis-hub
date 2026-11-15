// The fully developed conjugate problem for one heat sink channel, exactly (to the grid), against what the solver
// assumes. The solver couples each wetted face to its coolant stream through one h, the channel's mean (the
// correlation's, for a wall whose temperature is the same all round the channel). A real fin is cooler at its tip than
// at its root, so the wall isn't: the coolant takes heat where the wall is hot and the flow is fast, not evenly. How
// much that changes the base temperature depends on the fin's conductance against the coolant's.
//
// The cross-section of a unit cell: half a fin (y 0 → t/2) and half the gap (→ t/2 + s/2), symmetric at both sides,
// the base (z 0 → tb) under them, an adiabatic no-slip shroud on the tips (z = tb + H), a uniform flux q into the
// base underside. Fully developed in x with the heating uniform along it (every temperature rises at the same rate):
//   fluid:  ∇²u = −1 (u = 0 on the walls);  k_f ∇²T = q·W·u / ∫u dA   (the flow carrying the heat away)
//   solid:  k_s ∇²T = 0
// with T and the flux continuous at the wetted wall. Against it, the solver's assumption on the same solid: no fluid,
// the wetted wall coupled to the coolant's mixing-cup temperature by one h from the three-wall Nu_H1 (correlations.js
// nuFdSink, tools/ductNu.js), which is exact when the solid conducts perfectly.
//
// Second-order finite volumes, conjugate gradients. `node tools/ductConjugate.js` checks the limit and prints a sweep.

const cg = (apply, b, D, N, x0) => {
  const x = x0 ? Float64Array.from(x0) : new Float64Array(N), r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), q = new Float64Array(N);
  apply(x, q);
  let bn = 0; for (let i = 0; i < N; i++) { r[i] = b[i] - q[i]; bn += b[i] * b[i]; }
  bn = Math.sqrt(bn) || 1;
  for (let i = 0; i < N; i++) { z[i] = r[i] / D[i]; p[i] = z[i]; }
  let rz = 0; for (let i = 0; i < N; i++) rz += r[i] * z[i];
  for (let it = 0; it < 50000; it++) {
    apply(p, q);
    let pq = 0; for (let i = 0; i < N; i++) pq += p[i] * q[i];
    const al = rz / pq; let rn = 0;
    for (let i = 0; i < N; i++) { x[i] += al * p[i]; r[i] -= al * q[i]; rn += r[i] * r[i]; }
    if (Math.sqrt(rn) < 1e-11 * bn) break;
    for (let i = 0; i < N; i++) z[i] = r[i] / D[i];
    let rz2 = 0; for (let i = 0; i < N; i++) rz2 += r[i] * z[i];
    const be = rz2 / rz; rz = rz2;
    for (let i = 0; i < N; i++) p[i] = z[i] + be * p[i];
  }
  return x;
};

// edges of n cells over [a, b], finer toward the ends by a geometric ratio
const graded = (a, b, n, g = 1) => {
  if (g === 1) return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
  // symmetric grading: cells grow by g from each end toward the middle
  const half = Math.ceil(n / 2), w = []; for (let i = 0; i < n; i++) w.push(g ** Math.min(i, n - 1 - i));
  const sum = w.reduce((p, v) => p + v, 0), e = [a]; for (let i = 0; i < n; i++) e.push(e[i] + ((b - a) * w[i]) / sum);
  e[n] = b; void half;
  return e;
};

// lengths in mm, conductivities in W/m·K; nuH: the Nu_H1 the uniform-h model uses (default: the three-wall table)
// profile: the uniform model's h replaced face by face with the local h of the same channel with a perfectly conducting
// wall (its local flux over its wall-to-bulk difference): the corners' low h, which the solver could carry along a fin.
export async function ductConjugate({ s, H, t, tb, kf, ks, nuH, n = 1, profile = false }) {
  const MM = 1e-3, ye = [...graded(0, t / 2, Math.round(6 * n), 1), ...graded(t / 2, t / 2 + s / 2, Math.round(28 * n), 1.06).slice(1)];
  const ze = [...graded(0, tb, Math.round(8 * n), 1), ...graded(tb, tb + H, Math.round(120 * n), 1.03).slice(1)];
  const ny = ye.length - 1, nz = ze.length - 1, N = ny * nz, jf = Math.round(6 * n), kb = Math.round(8 * n);
  const dy = (j) => (ye[j + 1] - ye[j]) * MM, dz = (k) => (ze[k + 1] - ze[k]) * MM, id = (j, k) => k * ny + j;
  const solid = (j, k) => k < kb || j < jf;
  const W = (t / 2 + s / 2) * MM, q = 1000; // the flux scales out: results per unit q are reported as ΔT/q
  // velocity on the fluid cells
  const fl = []; for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) if (!solid(j, k)) fl.push(id(j, k));
  const fIdx = new Int32Array(N).fill(-1); fl.forEach((c, i) => { fIdx[c] = i; });
  const nf = fl.length, uLinks = [], uDiag = new Float64Array(nf);
  for (const c of fl) {
    const j = c % ny, k = (c - j) / ny, i = fIdx[c];
    const nb = [[j - 1, k, dz(k), (dy(j) + (j > 0 ? dy(j - 1) : 0)) / 2], [j + 1, k, dz(k), (dy(j) + (j < ny - 1 ? dy(j + 1) : 0)) / 2], [j, k - 1, dy(j), (dz(k) + (k > 0 ? dz(k - 1) : 0)) / 2], [j, k + 1, dy(j), (dz(k) + (k < nz - 1 ? dz(k + 1) : 0)) / 2]];
    for (const [jj, kk, area, dist] of nb) {
      if (jj >= ny) continue; // the gap's symmetry plane
      if (kk >= nz) { uDiag[i] += area / (dz(k) / 2); continue; } // the shroud: no slip
      if (solid(jj, kk)) { uDiag[i] += area / ((jj !== j ? dy(j) : dz(k)) / 2); continue; } // a wetted wall
      if (jj < 0 || kk < 0) continue;
      uDiag[i] += area / dist; uLinks.push([i, fIdx[id(jj, kk)], area / dist]);
    }
  }
  const uApply = (x, out) => { for (let i = 0; i < nf; i++) out[i] = uDiag[i] * x[i]; for (const [a, b, g] of uLinks) out[a] -= g * x[b]; };
  const uRhs = Float64Array.from(fl, (c) => dy(c % ny) * dz((c - (c % ny)) / ny));
  const u = cg(uApply, uRhs, uDiag, nf);
  let uA = 0; fl.forEach((c, i) => { uA += u[i] * uRhs[i]; });

  // temperature: the conjugate problem (Neumann all round: singular, compatible)
  const kOf = (j, k) => (solid(j, k) ? ks : kf);
  const links = [], D = new Float64Array(N);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
    const c = id(j, k);
    if (j < ny - 1) { const g = dz(k) / (dy(j) / 2 / kOf(j, k) + dy(j + 1) / 2 / kOf(j + 1, k)); links.push([c, id(j + 1, k), g]); D[c] += g; D[id(j + 1, k)] += g; }
    if (k < nz - 1) { const g = dy(j) / (dz(k) / 2 / kOf(j, k) + dz(k + 1) / 2 / kOf(j, k + 1)); links.push([c, id(j, k + 1), g]); D[c] += g; D[id(j, k + 1)] += g; }
  }
  const b = new Float64Array(N);
  for (let j = 0; j < ny; j++) b[id(j, 0)] += q * dy(j);
  fl.forEach((c, i) => { b[c] -= (q * W * u[i] * uRhs[i]) / uA; });
  const apply = (x, out) => { for (let i = 0; i < N; i++) out[i] = 0; for (const [a, c, g] of links) { const d = g * (x[a] - x[c]); out[a] += d; out[c] -= d; } };
  const Dp = D.map((v) => v || 1);
  const T = cg(apply, b, Dp, N);
  let Tb = 0; fl.forEach((c, i) => { Tb += u[i] * uRhs[i] * T[c]; }); Tb /= uA;
  const baseMean = (TT) => { let sT = 0; for (let j = 0; j < ny; j++) sT += (TT[id(j, 0)] + (q * dz(0)) / 2 / ks) * dy(j); return sT / W; };
  // the wetted wall's mean (the solid side of each wet face, extrapolated to the face)
  const wall = (TT, flux) => {
    let sT = 0, sA = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      if (!solid(j, k)) continue;
      for (const [jj, kk, area, half] of [[j + 1, k, dz(k), dy(j) / 2], [j, k + 1, dy(j), dz(k) / 2]]) {
        if (jj >= ny || kk >= nz || solid(jj, kk)) continue;
        sT += (TT[id(j, k)] - (flux ? flux(j, k, jj, kk) * half / ks : 0)) * area; sA += area;
      }
    }
    return sT / sA;
  };
  // the wall's own flux in the conjugate solution, from the face conductance split at the interface
  const gFace = (j, k, jj, kk) => (jj !== j ? dz(k) / (dy(j) / 2 / ks + dy(jj) / 2 / kf) : dy(j) / (dz(k) / 2 / ks + dz(kk) / 2 / kf));
  const exactFlux = (j, k, jj, kk) => (gFace(j, k, jj, kk) * (T[id(j, k)] - T[id(jj, kk)])) / (jj !== j ? dz(k) : dy(j));
  const exact = { base: baseMean(T) - Tb, wall: wall(T, exactFlux) - Tb };
  if (arguments[0].local) {
    // each wet face's local h: its flux over (its wall temperature − the mixing-cup temperature)
    const local = new Map();
    for (const [a, c] of links) {
      const sa = solid(a % ny, (a - (a % ny)) / ny), sc2 = solid(c % ny, (c - (c % ny)) / ny);
      if (sa === sc2) continue;
      const S = sa ? a : c, F = sa ? c : a, js = S % ny, k0 = (S - js) / ny, jj = F % ny, kk = (F - jj) / ny;
      const fx = exactFlux(js, k0, jj, kk), half = jj !== js ? dy(js) / 2 : dz(k0) / 2, Tw = T[S] - (fx * half) / ks;
      local.set(`${S}-${F}`, fx / (Tw - Tb));
    }
    return { local };
  }

  // the solver's assumption: the solid alone, one h on the wetted wall, to the mixing-cup temperature
  const { nuFdSink } = await import('../src/engine/thermal/correlations.js');
  const Dh = ((2 * s * H) / (s + H)) * MM, h = ((nuH ?? nuFdSink(s / H, 'H')) * kf) / Dh;
  const sc = []; for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) if (solid(j, k)) sc.push(id(j, k));
  const sIdx = new Int32Array(N).fill(-1); sc.forEach((c, i) => { sIdx[c] = i; });
  const ns = sc.length, sD = new Float64Array(ns), sLinks = [];
  for (const [a, c, g0] of links) {
    const A = sIdx[a], C = sIdx[c];
    if (A >= 0 && C >= 0) { const g = g0; sLinks.push([A, C, g]); sD[A] += g; sD[C] += g; continue; }
    if (A < 0 && C < 0) continue;
    // a wetted face: half the solid cell, then h
    const S = A >= 0 ? a : c, F = A >= 0 ? c : a, js = S % ny, ks0 = (S - js) / ny, jfF = F % ny;
    const area = jfF !== js ? dz(ks0) : dy(js), half = jfF !== js ? dy(js) / 2 : dz(ks0) / 2;
    sD[sIdx[S]] += area / (half / ks + 1 / h);
  }
  // the local h for the perfectly conducting wall, by face (the same grid): from a run with k_s → ∞
  let hLocal = null;
  if (profile) {
    const ref = await ductConjugate({ s, H, t, tb, kf, ks: 1e7, nuH, n, local: true });
    hLocal = ref.local;
    sD.fill(0); sLinks.length = 0;
    for (const [a, c, g0] of links) {
      const A = sIdx[a], C = sIdx[c];
      if (A >= 0 && C >= 0) { sLinks.push([A, C, g0]); sD[A] += g0; sD[C] += g0; continue; }
      if (A < 0 && C < 0) continue;
      const S = A >= 0 ? a : c, F = A >= 0 ? c : a, js = S % ny, ks0 = (S - js) / ny, jfF = F % ny;
      const area = jfF !== js ? dz(ks0) : dy(js), half = jfF !== js ? dy(js) / 2 : dz(ks0) / 2;
      sD[sIdx[S]] += area / (half / ks + 1 / hLocal.get(`${S}-${F}`));
    }
  }
  const sApply = (x, out) => { for (let i = 0; i < ns; i++) out[i] = sD[i] * x[i]; for (const [a, c, g] of sLinks) { out[a] -= g * x[c]; out[c] -= g * x[a]; } };
  const sb = new Float64Array(ns); for (let j = 0; j < ny; j++) sb[sIdx[id(j, 0)]] += q * dy(j);
  const Ts = cg(sApply, sb, sD, ns), Tfull = new Float64Array(N); sc.forEach((c, i) => { Tfull[c] = Ts[i]; });
  const uniFlux = (j, k, jj, kk) => { const half = jj !== j ? dy(j) / 2 : dz(k) / 2, hh = hLocal ? hLocal.get(`${id(j, k)}-${id(jj, kk)}`) : h; return Tfull[id(j, k)] / (half / ks + 1 / hh); };
  const uniform = { base: baseMean(Tfull), wall: wall(Tfull, uniFlux) };
  // the fin's parameter: mH = H·√(2h / (k_s·t))
  const mH = H * MM * Math.sqrt((2 * h) / (ks * t * MM));
  return { s, H, t, tb, kf, ks, h, mH, eta: Math.tanh(mH) / mH, exact, uniform, ratio: exact.base / uniform.base, cells: N };
}

// The factor on h that makes the solver's assumption (one h, the solid's conduction resolved) give the exact base
// temperature: φ < 1 where the wall's unevenness costs heat transfer. hTarget (W/m²K): the mean h to evaluate at (the
// fluid's conductivity scaled so the channel's h is that: the same fin parameter as a developing flow's), else the
// fully developed h.
export async function conjugateFactor(c, hTarget) {
  const { nuFdSink } = await import('../src/engine/thermal/correlations.js');
  const Dh = ((2 * c.s * c.H) / (c.s + c.H)) * 1e-3, nu = nuFdSink(c.s / c.H, 'H');
  const kf = hTarget ? (hTarget * Dh) / nu : c.kf;
  const base = await ductConjugate({ ...c, kf });
  let lo = 0.05, hi = 1.2;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2, r = await ductConjugate({ ...c, kf, nuH: nu * m });
    if (base.exact.base / r.uniform.base > 1) hi = m; else lo = m;
    if (hi - lo < 1e-4) break;
  }
  return { phi: (lo + hi) / 2, mH: base.mH, eta: base.eta, ratio: base.ratio };
}

// The table correlations.js carries: φ against r = s/H and the fin parameter mH at the fully developed h (fin and base
// thickness don't move it, to 0.003). `node tools/ductConjugate.js table`
export async function conjugateTable() {
  const { nuFdSink } = await import('../src/engine/thermal/correlations.js');
  const R = [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.5, 2, 3], MH = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
  const out = [];
  for (const r of R) {
    const g = r <= 1 ? { s: 2, H: 2 / r, t: 1, tb: 4, kf: 0.6 } : { s: 6, H: 6 / r, t: 1, tb: 4, kf: 0.6 };
    const Dh = ((2 * g.s * g.H) / (g.s + g.H)) * 1e-3, h = (nuFdSink(r, 'H') * g.kf) / Dh;
    const row = [];
    for (const mH of MH) row.push(+(await conjugateFactor({ ...g, ks: (2 * h * (g.H * 1e-3) ** 2) / (mH * mH * g.t * 1e-3) })).phi.toFixed(4));
    out.push(row);
  }
  return { R, MH, phi: out };
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === 'table') {
  console.log('CONJ ' + JSON.stringify(await conjugateTable()));
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const pct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  console.log('Limit: a solid that conducts perfectly (the uniform-h model is exact there), and grid convergence');
  for (const ks of [1e7]) { const r = await ductConjugate({ s: 1.5, H: 15, t: 1, tb: 4, kf: 0.6, ks }); console.log(`  k_s ${ks}: exact/uniform ${r.ratio.toFixed(4)}`); }
  const a = await ductConjugate({ s: 1.5, H: 15, t: 1, tb: 4, kf: 0.6, ks: 390 }), b2 = await ductConjugate({ s: 1.5, H: 15, t: 1, tb: 4, kf: 0.6, ks: 390, n: 2 });
  console.log(`  water, copper, s 1.5 H 15: ratio ${a.ratio.toFixed(4)} (${a.cells} cells), ${b2.ratio.toFixed(4)} (${b2.cells} cells)`);
  console.log('\n| Case | mH | η | base rise, exact | uniform h | exact / uniform | conduction drop, exact / uniform | wall to bulk, exact / uniform | exact / local-h profile |\n|---|---|---|---|---|---|---|---|---|');
  const cases = [
    ['air, Al, s2 H40 t1', { s: 2, H: 40, t: 1, tb: 4, kf: 0.026, ks: 209 }],
    ['air, Al, s5 H25 t1', { s: 5, H: 25, t: 1, tb: 4, kf: 0.026, ks: 209 }],
    ['water, Cu, s1.5 H15 t1', { s: 1.5, H: 15, t: 1, tb: 4, kf: 0.608, ks: 390 }],
    ['water, Cu, s3 H10 t1', { s: 3, H: 10, t: 1, tb: 4, kf: 0.608, ks: 390 }],
    ['water, Al, s1.5 H15 t1', { s: 1.5, H: 15, t: 1, tb: 4, kf: 0.608, ks: 209 }],
    ['water, Cu, s1.5 H15 t0.5', { s: 1.5, H: 15, t: 0.5, tb: 4, kf: 0.608, ks: 390 }],
    ['water, Cu, s1.5 H15 t2', { s: 1.5, H: 15, t: 2, tb: 4, kf: 0.608, ks: 390 }],
    ['eg50, Cu, s1.5 H15 t1', { s: 1.5, H: 15, t: 1, tb: 4, kf: 0.385, ks: 390 }],
    ['water, Al, s1.5 H30 t0.5', { s: 1.5, H: 30, t: 0.5, tb: 4, kf: 0.608, ks: 209 }],
    ['cold plate: water, Cu, s1.5 H5 t0.5', { s: 1.5, H: 5, t: 0.5, tb: 3, kf: 0.608, ks: 390 }],
  ];
  for (const [label, c] of cases) {
    const r = await ductConjugate(c), ce = r.exact.base - r.exact.wall, cu = r.uniform.base - r.uniform.wall, pr = await ductConjugate({ ...c, profile: true });
    console.log(`| ${label} | ${r.mH.toFixed(2)} | ${r.eta.toFixed(3)} | ${r.exact.base.toFixed(3)} | ${r.uniform.base.toFixed(3)} | ${pct(r.ratio - 1)} | ${pct(ce / cu - 1)} | ${pct(r.exact.wall / r.uniform.wall - 1)} | ${pct(pr.ratio - 1)} |`);
  }
}
