// Fully developed laminar Nusselt numbers for a rectangular duct whose walls are heated or adiabatic, exactly (to the
// grid), for the composite's fully developed limit (src/engine/thermal/correlations.js). A heat sink channel is two
// fin walls and the base heated, the shroud on the tips adiabatic; Shah & London's polynomial assumes all four heated.
//
// Cross-section y ∈ [0, a] (across the gap), z ∈ [0, b] (up the fins); ε = a/b. No-slip on all four walls.
//   velocity:  ∇²u = −1, u = 0 on the walls; ũ = u/ū
//   T (isothermal walls, axially): −∇²φ = μ ũ φ, φ = 0 on heated walls, ∂φ/∂n = 0 on adiabatic ones; the smallest μ
//      gives Nu_T = μ A Dh / P_h
//   H1 (axially uniform flux, peripherally uniform wall temperature): ∇²ψ = ũ, ψ = 0 on heated walls, ∂ψ/∂n = 0 on
//      adiabatic ones; Nu_H = −A Dh / (P_h ψ_b), ψ_b the mixing-cup mean ∫ũψ/∫ũ
// with Dh = 4A/P on the whole perimeter (the composite's) and P_h the heated perimeter. Second-order finite volumes,
// conjugate gradients, inverse iteration for μ. `node tools/ductNu.js` checks it against Shah & London and prints the
// three-wall table.

// heated: { left, right, bottom, top } (left/right: the y walls, the fins; bottom: the base; top: the shroud)
export function ductNu(eps, heated = { left: true, right: true, bottom: true, top: true }, n = 48) {
  const a = 1, b = a / eps;
  // cells: n across the gap, enough up the height for cells no flatter than 1:4
  const ny = n, nz = Math.max(n, Math.round(n / eps / 4)), dy = a / ny, dz = b / nz, N = ny * nz;
  const id = (j, k) => k * ny + j;
  // the Laplacian, as an SPD operator: −∇² with Dirichlet (value 0 at the wall: half-cell distance) or Neumann walls
  const apply = (x, out, dir) => {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      const i = id(j, k), xi = x[i];
      let s = 0;
      const nb = (cond, xn, h2) => { if (cond) s += (xi - xn) / h2; };
      nb(j > 0, j > 0 ? x[i - 1] : 0, dy * dy); nb(j < ny - 1, j < ny - 1 ? x[i + 1] : 0, dy * dy);
      nb(k > 0, k > 0 ? x[i - ny] : 0, dz * dz); nb(k < nz - 1, k < nz - 1 ? x[i + ny] : 0, dz * dz);
      // walls: Dirichlet adds xi / (h/2 · h) = 2xi/h²; Neumann adds nothing
      if (j === 0 && dir.left) s += (2 * xi) / (dy * dy);
      if (j === ny - 1 && dir.right) s += (2 * xi) / (dy * dy);
      if (k === 0 && dir.bottom) s += (2 * xi) / (dz * dz);
      if (k === nz - 1 && dir.top) s += (2 * xi) / (dz * dz);
      out[i] = s;
    }
  };
  // conjugate gradients with a Jacobi preconditioner
  const diag = (dir) => {
    const d = new Float64Array(N);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      let s = 0;
      s += j > 0 ? 1 / (dy * dy) : dir.left ? 2 / (dy * dy) : 0; s += j < ny - 1 ? 1 / (dy * dy) : dir.right ? 2 / (dy * dy) : 0;
      s += k > 0 ? 1 / (dz * dz) : dir.bottom ? 2 / (dz * dz) : 0; s += k < nz - 1 ? 1 / (dz * dz) : dir.top ? 2 / (dz * dz) : 0;
      d[id(j, k)] = s;
    }
    return d;
  };
  const cg = (rhs, dir, x0) => {
    const x = x0 ? Float64Array.from(x0) : new Float64Array(N), r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), q = new Float64Array(N), D = diag(dir);
    apply(x, q, dir);
    let bn = 0; for (let i = 0; i < N; i++) { r[i] = rhs[i] - q[i]; bn += rhs[i] * rhs[i]; }
    bn = Math.sqrt(bn);
    for (let i = 0; i < N; i++) { z[i] = r[i] / D[i]; p[i] = z[i]; }
    let rz = 0; for (let i = 0; i < N; i++) rz += r[i] * z[i];
    for (let it = 0; it < 20000; it++) {
      apply(p, q, dir);
      let pq = 0; for (let i = 0; i < N; i++) pq += p[i] * q[i];
      const al = rz / pq; let rn = 0;
      for (let i = 0; i < N; i++) { x[i] += al * p[i]; r[i] -= al * q[i]; rn += r[i] * r[i]; }
      if (Math.sqrt(rn) < 1e-12 * bn) break;
      for (let i = 0; i < N; i++) z[i] = r[i] / D[i];
      let rz2 = 0; for (let i = 0; i < N; i++) rz2 += r[i] * z[i];
      const be = rz2 / rz; rz = rz2;
      for (let i = 0; i < N; i++) p[i] = z[i] + be * p[i];
    }
    return x;
  };
  const noSlip = { left: true, right: true, bottom: true, top: true };
  const u = cg(new Float64Array(N).fill(1), noSlip);
  let um = 0; for (let i = 0; i < N; i++) um += u[i]; um /= N;
  const ut = u.map((v) => v / um);
  const A = a * b, P = 2 * (a + b), Dh = (4 * A) / P;
  const Ph = (heated.left ? b : 0) + (heated.right ? b : 0) + (heated.bottom ? a : 0) + (heated.top ? a : 0);
  // H1: ∇²ψ = ũ  →  −∇²ψ = −ũ
  const psi = cg(ut.map((v) => -v), heated);
  let num = 0, den = 0; for (let i = 0; i < N; i++) { num += ut[i] * psi[i]; den += ut[i]; }
  const nuH = (-A * Dh) / (Ph * (num / den));
  // T: inverse iteration on −∇²φ = μ ũ φ
  let phi = new Float64Array(N).fill(1), mu = 0;
  for (let it = 0; it < 200; it++) {
    const next = cg(phi.map((v, i) => ut[i] * v), heated, phi);
    let nn = 0, dd = 0; for (let i = 0; i < N; i++) { nn += phi[i] * ut[i] * phi[i]; dd += phi[i] * ut[i] * next[i]; }
    const m = nn / dd;
    let norm = 0; for (let i = 0; i < N; i++) norm = Math.max(norm, Math.abs(next[i]));
    phi = next.map((v) => v / norm);
    if (Math.abs(m - mu) < 1e-10 * m) { mu = m; break; }
    mu = m;
  }
  const nuT = (mu * A * Dh) / Ph;
  // the Fanning f·Re on Dh: τ_w = A/P for ∇²u = −1, so f·Re = 2 τ_w Dh / ū = Dh² / (2ū)
  const fRe = (Dh * Dh) / (2 * um);
  return { eps, nuT, nuH, fRe, cells: N };
}

// Shah & London's four-wall fits (as correlations.js has them), for the check
const slT = (e) => 7.541 * (1 - 2.61 * e + 4.97 * e * e - 5.119 * e ** 3 + 2.702 * e ** 4 - 0.548 * e ** 5);
const slH = (e) => 8.235 * (1 - 2.0421 * e + 3.0853 * e * e - 2.4765 * e ** 3 + 1.0578 * e ** 4 - 0.1861 * e ** 5);
const slF = (e) => 24 * (1 - 1.3553 * e + 1.9467 * e * e - 1.7012 * e ** 3 + 0.9564 * e ** 4 - 0.2537 * e ** 5);

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('Check: four walls heated, against Shah & London (and grid convergence at ε = 0.25)');
  for (const e of [0.05, 0.1, 0.25, 0.5, 1]) {
    const r = ductNu(e);
    console.log(`  ε ${e}: Nu_T ${r.nuT.toFixed(3)} (S&L ${slT(e).toFixed(3)}), Nu_H ${r.nuH.toFixed(3)} (S&L ${slH(e).toFixed(3)}), fRe ${r.fRe.toFixed(3)} (S&L ${slF(e).toFixed(3)})`);
  }
  const fine = ductNu(0.25, undefined, 96);
  console.log(`  ε 0.25 at 2× the cells: Nu_T ${fine.nuT.toFixed(3)}, Nu_H ${fine.nuH.toFixed(3)}, fRe ${fine.fRe.toFixed(3)}`);
  console.log('\nHeat sink channel: fins and base heated, shroud adiabatic; r = gap / fin height (r > 1: fins shorter than the gap)');
  const R = [0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.25, 1.6, 2, 3, 5, 10];
  const table = R.map((e) => ductNu(e, { left: true, right: true, bottom: true, top: false }, 64));
  for (const r of table) { const e4 = Math.min(r.eps, 1 / r.eps); console.log(`  r ${r.eps}: Nu_T ${r.nuT.toFixed(3)} (4-wall ${slT(e4).toFixed(3)}, ×${(r.nuT / slT(e4)).toFixed(3)}), Nu_H ${r.nuH.toFixed(3)} (4-wall ${slH(e4).toFixed(3)}, ×${(r.nuH / slH(e4)).toFixed(3)}), fRe ${r.fRe.toFixed(2)} (${slF(e4).toFixed(2)})`); }
  console.log('\nTABLE ' + JSON.stringify(table.map((r) => [r.eps, +r.nuT.toFixed(4), +r.nuH.toFixed(4)])));
}
