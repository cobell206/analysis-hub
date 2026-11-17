// The beam solver: Euler–Bernoulli bending of a straight beam of constant section, by the direct stiffness method.
// Nodes sit at the ends, the supports and wherever a load starts, ends or acts, so between two nodes the load is at
// most a straight-line distributed one. For that the cubic beam element with consistent nodal loads gives the exact
// deflection and slope at the nodes; the shear, moment, slope and deflection between them are then integrated from each
// element's left end in closed form (polynomials to the fifth degree). Nothing is approximated but the theory's own
// assumptions: small deflections, plane sections, a linear elastic material, no shear deflection.
// Plain JavaScript with no dependencies: the page and Node run this file.
//
// Inside: N, mm, MPa. v is up, slopes and couples counter-clockwise, V is the sum of the upward forces to the left,
// M is sagging positive (EI·v″ = M, dM/dx = V, dV/dx = q with q upward).
import { materialOf, supportsOf, designErrors } from '../../lib/beam/design.js';
import { sectionProps } from './section.js';

const G = 9.80665;
// points drawn along the beam (shared between the elements by length)
const SAMPLES = 240;

function fail(message) { const e = new Error(message); e.expose = true; return e; }

// Solve A·x = b in place (Gaussian elimination, partial pivoting). Throws when A is singular: a mechanism.
function solveDense(A, b) {
  const n = b.length;
  const scale = Math.max(...A.map((r) => Math.max(...r.map(Math.abs))), 1e-300);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-10 * scale) throw fail('The supports don\'t hold the beam: it can move as a mechanism.');
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * b[k];
    b[r] = s / A[r][r];
  }
  return b;
}

// The loads in the solver's signs: points { x, F up (N) }, couples { x, C counter-clockwise (N·mm) },
// distributed { x0, x1, q0, q1 up (N/mm) }. Self-weight is a uniform load over the whole beam.
function loadsOf(d, A, rho) {
  const points = [], couples = [], dist = [];
  for (const l of d.loads || []) {
    if (l.kind === 'point' && l.P) points.push({ x: l.x, F: -l.P });
    else if (l.kind === 'moment' && l.M) couples.push({ x: l.x, C: -l.M * 1000 });
    else if (l.kind === 'dist' && (l.w0 || l.w1)) dist.push({ x0: l.x0, x1: l.x1, q0: -l.w0, q1: -l.w1 });
  }
  const self = d.selfWeight && rho > 0 ? rho * 1e-9 * A * G : 0;
  if (self) dist.push({ x0: 0, x1: d.L, q0: -self, q1: -self });
  return { points, couples, dist, self };
}

// The solved beam. design: lib/beam/design. Returns
//   x, V (N), M (N·mm), theta (rad), v (mm), sigmaTop, sigmaBot (MPa): arrays along the beam (a node appears twice
//     where the shear or the moment jumps),
//   reactions: [{ x, kind, F (N, up), M (N·m, counter-clockwise; fixed ends only) }],
//   max: { M, V, v, sigma, tau } each { x, value } (the largest in size, with its sign),
//   summary: { EI, mass (kg), load (N, the total downward), n (yield / largest bending stress), nShear (yield in shear,
//     Sy/√3, / largest shear stress), safety (the smaller of the two), governs ('bending' | 'shear'), ratio (L / deflection),
//     residual (what is left of the equilibrium at the right end, as a share of the load) }, flags (cautions about this
//     design), unchecked (what the theory leaves out for this shape), section, material
export function solveBeam(design) {
  const errors = designErrors(design);
  if (errors.length) throw fail(errors.join(' '));
  const d = design, L = d.L, mat = materialOf(d), sec = sectionProps(d.section);
  const E = mat.E * 1000, EI = E * sec.I;
  const sup = supportsOf(d), { points, couples, dist, self } = loadsOf(d, sec.A, mat.rho);

  // nodes
  const eps = 1e-9 * L;
  const raw = [0, L, ...sup.map((s) => s.x), ...points.map((p) => p.x), ...couples.map((c) => c.x), ...dist.flatMap((q) => [q.x0, q.x1])]
    .map((x) => Math.min(L, Math.max(0, x))).sort((a, b) => a - b);
  const xs = raw.filter((x, i) => i === 0 || x - raw[i - 1] > eps);
  const n = xs.length, node = (x) => { let best = 0; for (let i = 1; i < n; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i; return best; };

  // each element's distributed load at its two ends (every load covers an element wholly or not at all)
  const qAt = (q, x) => q.q0 + (q.q1 - q.q0) * (x - q.x0) / (q.x1 - q.x0);
  const els = [];
  for (let i = 0; i < n - 1; i++) {
    const a = xs[i], b = xs[i + 1], mid = (a + b) / 2;
    let q1 = 0, q2 = 0;
    for (const q of dist) if (mid > q.x0 && mid < q.x1) { q1 += qAt(q, a); q2 += qAt(q, b); }
    els.push({ i, a, b, len: b - a, q1, q2 });
  }

  // stiffness and loads
  const N = 2 * n, K = Array.from({ length: N }, () => new Float64Array(N)), F = new Float64Array(N), applied = new Float64Array(N);
  for (const e of els) {
    const l = e.len, k = EI / l ** 3;
    const ke = [[12, 6 * l, -12, 6 * l], [6 * l, 4 * l * l, -6 * l, 2 * l * l], [-12, -6 * l, 12, -6 * l], [6 * l, 2 * l * l, -6 * l, 4 * l * l]];
    const dof = [2 * e.i, 2 * e.i + 1, 2 * e.i + 2, 2 * e.i + 3];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) K[dof[r]][dof[c]] += k * ke[r][c];
    const { q1, q2 } = e;
    F[dof[0]] += l * (7 * q1 + 3 * q2) / 20; F[dof[1]] += l * l * (3 * q1 + 2 * q2) / 60;
    F[dof[2]] += l * (3 * q1 + 7 * q2) / 20; F[dof[3]] -= l * l * (2 * q1 + 3 * q2) / 60;
  }
  for (const p of points) applied[2 * node(p.x)] += p.F;
  for (const c of couples) applied[2 * node(c.x) + 1] += c.C;
  for (let i = 0; i < N; i++) F[i] += applied[i];

  // supports, then the free displacements
  const held = new Uint8Array(N);
  for (const s of sup) { const i = node(s.x); held[2 * i] = 1; if (s.kind === 'fixed') held[2 * i + 1] = 1; }
  const free = []; for (let i = 0; i < N; i++) if (!held[i]) free.push(i);
  const u = new Float64Array(N);
  if (free.length) {
    const sol = solveDense(free.map((r) => free.map((c) => K[r][c])), free.map((r) => F[r]));
    free.forEach((i, k) => { u[i] = sol[k]; });
  }
  const react = new Float64Array(N);
  for (let i = 0; i < N; i++) if (held[i]) { let s = -F[i]; for (let c = 0; c < N; c++) s += K[i][c] * u[c]; react[i] = s; }

  // along the beam, element by element from each one's left end
  const x = [], V = [], M = [], theta = [], v = [];
  const cand = { M: [], V: [], v: [] };
  let Vn = 0, Mn = 0;
  for (const e of els) {
    Vn += react[2 * e.i] + applied[2 * e.i];
    Mn -= react[2 * e.i + 1] + applied[2 * e.i + 1];
    const { len, q1 } = e, dq = (e.q2 - e.q1) / len, V0 = Vn, M0 = Mn, t0 = u[2 * e.i + 1], v0 = u[2 * e.i];
    const at = (s) => ({
      x: e.a + s,
      V: V0 + q1 * s + dq * s * s / 2,
      M: M0 + V0 * s + q1 * s * s / 2 + dq * s ** 3 / 6,
      theta: t0 + (M0 * s + V0 * s * s / 2 + q1 * s ** 3 / 6 + dq * s ** 4 / 24) / EI,
      v: v0 + t0 * s + (M0 * s * s / 2 + V0 * s ** 3 / 6 + q1 * s ** 4 / 24 + dq * s ** 5 / 120) / EI,
    });
    const steps = Math.max(2, Math.ceil(SAMPLES * len / L));
    let prev = null;
    for (let k = 0; k <= steps; k++) {
      const p = at(len * k / steps);
      x.push(p.x); V.push(p.V); M.push(p.M); theta.push(p.theta); v.push(p.v);
      cand.M.push(p); cand.V.push(p); cand.v.push(p);
      // the deflection turns where the slope crosses zero: found by bisection between two points
      if (prev && prev.theta * p.theta < 0) {
        let lo = prev.x - e.a, hi = p.x - e.a, flo = prev.theta;
        for (let it = 0; it < 60; it++) { const m = (lo + hi) / 2, fm = at(m).theta; if (flo * fm <= 0) hi = m; else { lo = m; flo = fm; } }
        cand.v.push(at((lo + hi) / 2));
      }
      prev = p;
    }
    // the moment turns where the shear is zero (a quadratic in s); the shear where the load is
    const roots = [];
    if (Math.abs(dq) > 1e-300) {
      const disc = q1 * q1 - 2 * dq * V0;
      if (disc >= 0) roots.push((-q1 + Math.sqrt(disc)) / dq, (-q1 - Math.sqrt(disc)) / dq);
      cand.V.push(...[-q1 / dq].filter((s) => s > 0 && s < len).map(at));
    } else if (Math.abs(q1) > 1e-300) roots.push(-V0 / q1);
    cand.M.push(...roots.filter((s) => s > 0 && s < len).map(at));
    const end = at(len);
    Vn = end.V; Mn = end.M;
  }
  // past the right end nothing should be left
  const last = n - 1;
  const Vend = Vn + react[2 * last] + applied[2 * last], Mend = Mn - react[2 * last + 1] - applied[2 * last + 1];

  const largest = (list, key) => list.reduce((best, p) => (Math.abs(p[key]) > Math.abs(best.value) ? { x: p.x, value: p[key] } : best), { x: 0, value: 0 });
  const mM = largest(cand.M, 'M'), mV = largest(cand.V, 'V'), mv = largest(cand.v, 'v');
  const c = Math.max(sec.cTop, sec.cBot);
  const sigma = { x: mM.x, value: Math.abs(mM.value) * c / sec.I }, tau = { x: mV.x, value: Math.abs(mV.value) * sec.qb / sec.I };

  const reactions = sup.map((s) => { const i = node(s.x); return { x: xs[i], kind: s.kind, F: react[2 * i], M: s.kind === 'fixed' ? react[2 * i + 1] / 1000 : 0 }; });
  const load = -points.reduce((s, p) => s + p.F, 0) - dist.reduce((s, q) => s + (q.q0 + q.q1) / 2 * (q.x1 - q.x0), 0);
  const size = Math.max(...Array.from(F, Math.abs), ...Array.from(react, Math.abs), 1e-300);
  const nYield = mat.Sy > 0 && sigma.value > 0 ? mat.Sy / sigma.value : Infinity;
  // in shear the material yields at Sy/√3 (von Mises); the safety factor is the smaller of the two
  const nShear = mat.Sy > 0 && tau.value > 0 ? mat.Sy / Math.sqrt(3) / tau.value : Infinity;

  const flags = [];
  if (nYield < 1) flags.push('The bending stress is over yield: the beam deforms permanently, and these numbers assume it doesn\'t.');
  if (nShear < 1) flags.push('The shear stress is over yield in shear (0.58 of the yield strength).');
  if (L / sec.H < 10) flags.push('A short, deep beam (length under 10 depths): shear adds deflection that this leaves out.');
  if (Math.abs(mv.value) > L / 20) flags.push('The deflection is large (over 1/20 of the length): small-deflection theory reads it wrong.');
  // what this theory never checks for this shape (not a fault of the design: said once, not flagged)
  const unchecked = [];
  if (['ibeam', 'channel', 'tee'].includes(d.section.shape) || (d.section.shape === 'rect' && d.section.h > 4 * d.section.b)) unchecked.push('Sideways buckling of the compression edge is not checked: brace it, or check it separately.');
  if (d.section.shape === 'channel') unchecked.push('A channel twists unless the load goes through its shear centre; twisting is not modelled.');

  return {
    x, V, M, theta, v,
    sigmaTop: M.map((m) => -m * sec.cTop / sec.I), sigmaBot: M.map((m) => m * sec.cBot / sec.I),
    reactions,
    max: { M: mM, V: mV, v: mv, sigma, tau },
    summary: {
      EI, mass: (mat.rho || 0) * 1e-9 * sec.A * L, load, selfWeight: self * L,
      n: nYield, nShear, safety: Math.min(nYield, nShear), governs: nShear < nYield ? 'shear' : 'bending', ratio: mv.value ? L / Math.abs(mv.value) : Infinity,
      residual: Math.max(Math.abs(Vend), Math.abs(Mend) / L) / size,
    },
    flags, unchecked, section: sec, material: mat,
  };
}
