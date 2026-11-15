// Sparse linear systems for the conjugate heat network: the solid's conduction (symmetric conductances), the
// coolant's advection (one-sided, upwind) and the couplings between them, in one matrix, solved together. Built as
// a list of entries, compiled to CSR (duplicates summed, columns ascending), then solved by BiCGSTAB with an ILU(0)
// preconditioner. The pattern is compiled once per mesh; new values (a new time step, new h) reuse it.

export class System {
  constructor(n) {
    this.n = n;
    this.I = []; this.J = []; this.V = [];
    this.rhs = new Float64Array(n);
  }
  add(i, j, v) { this.I.push(i); this.J.push(j); this.V.push(v); }
  // conductance G (W/K) between nodes i and j: heat G·(Tj − Ti) into i
  link(i, j, G) {
    if (!(G > 0) || i === j) return;
    this.add(i, i, G); this.add(j, j, G); this.add(i, j, -G); this.add(j, i, -G);
  }
  // conductance G from node i to a known temperature T
  ground(i, G, T) { this.add(i, i, G); this.rhs[i] += G * T; }
  // heat Q (W) into node i
  source(i, Q) { this.rhs[i] += Q; }
  // a one-sided coupling: G·(Tj − Ti) into i only (advection from upstream node j; a fluid's pull on a wall)
  pull(i, j, G) { if (G !== 0) { this.add(i, i, G); this.add(i, j, -G); } }

  compile() {
    const n = this.n, m = this.I.length, order = new Int32Array(m);
    for (let k = 0; k < m; k++) order[k] = k;
    const I = this.I, J = this.J, V = this.V;
    order.sort((a, b) => I[a] - I[b] || J[a] - J[b]);
    const rowPtr = new Int32Array(n + 1), col = [], val = [];
    let last = -1, lastJ = -1;
    for (const k of order) {
      if (I[k] === last && J[k] === lastJ) { val[val.length - 1] += V[k]; continue; }
      col.push(J[k]); val.push(V[k]); rowPtr[I[k] + 1]++;
      last = I[k]; lastJ = J[k];
    }
    for (let i = 0; i < n; i++) rowPtr[i + 1] += rowPtr[i];
    const A = { n, rowPtr, col: Int32Array.from(col), val: Float64Array.from(val) };
    A.diag = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      A.diag[i] = -1;
      for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) if (A.col[k] === i) { A.diag[i] = k; break; }
      if (A.diag[i] < 0) throw new Error(`Node ${i} is not connected to anything.`);
    }
    return A;
  }
}

// ILU(0) of A on its own pattern: the factors share A's CSR, L unit lower (below the diagonal), U on and above.
export function ilu0(A) {
  const { n, rowPtr, col, diag } = A, lu = Float64Array.from(A.val), pos = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) pos[col[k]] = k;
    for (let k = rowPtr[i]; k < diag[i]; k++) {
      const j = col[k], f = (lu[k] /= lu[diag[j]]);
      for (let q = diag[j] + 1; q < rowPtr[j + 1]; q++) { const p = pos[col[q]]; if (p >= 0) lu[p] -= f * lu[q]; }
    }
    if (Math.abs(lu[diag[i]]) < 1e-300) lu[diag[i]] = 1e-300;
    for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) pos[col[k]] = -1;
  }
  return lu;
}

function precond(A, lu, r, z) {
  const { n, rowPtr, col, diag } = A;
  for (let i = 0; i < n; i++) { let s = r[i]; for (let k = rowPtr[i]; k < diag[i]; k++) s -= lu[k] * z[col[k]]; z[i] = s; }
  for (let i = n - 1; i >= 0; i--) { let s = z[i]; for (let k = diag[i] + 1; k < rowPtr[i + 1]; k++) s -= lu[k] * z[col[k]]; z[i] = s / lu[diag[i]]; }
}

export function matvec(A, x, out) {
  const { n, rowPtr, col, val } = A;
  for (let i = 0; i < n; i++) { let s = 0; for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) s += val[k] * x[col[k]]; out[i] = s; }
}

// Solves A x = b by right-preconditioned BiCGSTAB from the guess in x (updated in place). Returns { iters, res }
// (res: the residual norm over b's).
export function bicgstab(A, b, x, { tol = 1e-10, maxIt = 1000, lu = ilu0(A) } = {}) {
  const n = A.n, r = new Float64Array(n), r0 = new Float64Array(n), p = new Float64Array(n), v = new Float64Array(n);
  const s = new Float64Array(n), t = new Float64Array(n), ph = new Float64Array(n), sh = new Float64Array(n);
  matvec(A, x, r);
  let bn = 0;
  for (let i = 0; i < n; i++) { r[i] = b[i] - r[i]; bn += b[i] * b[i]; }
  bn = Math.sqrt(bn) || 1;
  r0.set(r);
  let rho = 1, alpha = 1, omega = 1, it = 0, res = norm(r) / bn;
  if (res < tol) return { iters: 0, res };
  for (; it < maxIt; it++) {
    const rho1 = dot(r0, r);
    if (Math.abs(rho1) < 1e-300) break;
    const beta = (rho1 / rho) * (alpha / omega);
    for (let i = 0; i < n; i++) p[i] = r[i] + beta * (p[i] - omega * v[i]);
    precond(A, lu, p, ph); matvec(A, ph, v);
    alpha = rho1 / dot(r0, v);
    for (let i = 0; i < n; i++) s[i] = r[i] - alpha * v[i];
    if (norm(s) / bn < tol) { for (let i = 0; i < n; i++) x[i] += alpha * ph[i]; res = norm(s) / bn; it++; break; }
    precond(A, lu, s, sh); matvec(A, sh, t);
    omega = dot(t, s) / (dot(t, t) || 1e-300);
    for (let i = 0; i < n; i++) { x[i] += alpha * ph[i] + omega * sh[i]; r[i] = s[i] - omega * t[i]; }
    rho = rho1;
    res = norm(r) / bn;
    if (res < tol) { it++; break; }
  }
  return { iters: it, res };
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (a) => Math.sqrt(dot(a, a));

// Reverse Cuthill–McKee: an ordering that keeps connected nodes close, so ILU(0) on the reordered matrix keeps the
// couplings that matter (in the natural order a fin's nodes sit thousands of rows from the base cells they stand on).
export function rcm(A) {
  const { n, rowPtr, col } = A, deg = new Int32Array(n), seen = new Uint8Array(n), order = [];
  for (let i = 0; i < n; i++) deg[i] = rowPtr[i + 1] - rowPtr[i];
  const byDeg = Array.from({ length: n }, (_, i) => i).sort((a, b) => deg[a] - deg[b]);
  for (const start of byDeg) {
    if (seen[start]) continue;
    seen[start] = 1; order.push(start);
    for (let h = order.length - 1; h < order.length; h++) {
      const v = order[h], nb = [];
      for (let k = rowPtr[v]; k < rowPtr[v + 1]; k++) { const w = col[k]; if (!seen[w]) { seen[w] = 1; nb.push(w); } }
      nb.sort((a, b) => deg[a] - deg[b]);
      for (const w of nb) order.push(w);
    }
  }
  return Int32Array.from(order.reverse());
}

// A permuted copy: row and column p[i] of A become row and column i.
export function permute(A, p) {
  const { n, rowPtr, col, val } = A, inv = new Int32Array(n);
  for (let i = 0; i < n; i++) inv[p[i]] = i;
  const rp = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) rp[i + 1] = rp[i] + (rowPtr[p[i] + 1] - rowPtr[p[i]]);
  const c = new Int32Array(rp[n]), v = new Float64Array(rp[n]), diag = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const src = p[i], items = [];
    for (let k = rowPtr[src]; k < rowPtr[src + 1]; k++) items.push([inv[col[k]], val[k]]);
    items.sort((a, b) => a[0] - b[0]);
    items.forEach(([cc, vv], q) => { c[rp[i] + q] = cc; v[rp[i] + q] = vv; if (cc === i) diag[i] = rp[i] + q; });
  }
  return { n, rowPtr: rp, col: c, val: v, diag };
}

// A matrix ready to solve many right-hand sides: reordered (RCM) and factored (ILU(0)) once.
export function prepare(A) {
  const p = rcm(A), Ap = permute(A, p), lu = ilu0(Ap);
  const bp = new Float64Array(A.n), xp = new Float64Array(A.n);
  return {
    // solves A x = b from the guess in x (updated in place)
    solve(b, x, tol = 1e-10, maxIt = 1000) {
      for (let i = 0; i < A.n; i++) { bp[i] = b[p[i]]; xp[i] = x[p[i]]; }
      const r = bicgstab(Ap, bp, xp, { tol, maxIt, lu });
      for (let i = 0; i < A.n; i++) x[p[i]] = xp[i];
      return r;
    },
  };
}
