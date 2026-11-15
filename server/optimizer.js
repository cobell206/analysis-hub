// The optimizer's search, with nothing of the heat sink in it (server/optimize.js poses the problem; docs/optimization.md
// says why this method). Every variable sits on a lattice: an integer or a stepped size on its own steps, a continuous
// one on a fine step, an ordered list by its index, a category by its level. The search is a mixed-variable pattern
// search on that lattice, after Audet & Dennis: a space-filling sample, then from the best point polls of ± each
// variable and of a random orthogonal set of directions (so a limit that runs oblique to the variables can be
// followed), a repeat of the last good move, and every other level of each category; the poll frame halves on failure
// down to one lattice step, where every adjoining lattice point is tried before the point is called a local optimum.
// More starts follow from the best sampled points outside the basins already searched (five in all by default: on
// lattice problems with a saw-toothed limit, three found the brute-force optimum 58 times in 60 and five 60 in 60).
// Before each poll, quadratics fitted through the points already evaluated nearby suggest where to look first
// (as NOMAD's model search does); the polls alone decide what is accepted, so steps in the function (a change of flow
// regime, a correlation's range) cost a wasted guess and no more. No derivatives are taken.
//
// A point's record is { x (lattice indices), values, f, h, … }: f the cost (lower is better), h the limits' violation
// (0 when all are met; Infinity when the point can't be evaluated). A point that meets the limits beats one that
// doesn't; two that don't compare on violation (Deb's rules), so a search that starts outside the limits first walks
// inside.

// mulberry32: a seeded generator, so a run can be repeated exactly
export const seeded = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const better = (a, b) => (a.h > 0 || b.h > 0 ? a.h < b.h : a.f < b.f);
const byRank = (a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0);

// Least squares by the normal equations with a small ridge (the points are few and may lie in a line): rows A, one
// column of B per fitted function → each function's coefficients, or null when the system is singular.
function leastSquares(A, B) {
  const p = A[0].length, q = B[0].length, M = Array.from({ length: p }, () => new Float64Array(p + q));
  A.forEach((a, r) => { for (let i = 0; i < p; i++) { for (let j = 0; j < p; j++) M[i][j] += a[i] * a[j]; for (let k = 0; k < q; k++) M[i][p + k] += a[i] * B[r][k]; } });
  for (let i = 1; i < p; i++) M[i][i] += 1e-8 * (1 + M[i][i]);
  for (let i = 0; i < p; i++) {
    let piv = i; for (let r = i + 1; r < p; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (Math.abs(M[piv][i]) < 1e-14) return null;
    [M[i], M[piv]] = [M[piv], M[i]];
    for (let r = 0; r < p; r++) { if (r === i) continue; const m = M[r][i] / M[i][i]; if (m) for (let j = i; j < p + q; j++) M[r][j] -= m * M[i][j]; }
  }
  return Array.from({ length: q }, (_, k) => Array.from({ length: p }, (_, i) => M[i][p + k] / M[i][i]));
}

// vars: [{ min, max, step } | { values, ordered? }] (ordered values are a lattice by index; others are categories).
// evaluate(values) → Promise<{ f, c, free?, … }>: c is each limit as a number that is ≤ 0 when met (h is their squared
// excess; or give h itself, { h: Infinity } for a point that can't be evaluated); free marks an answer that cost no
// solve (refused, or a repeat). start: the first point, as values. budget counts the evaluations that weren't free;
// batch is how many run at once; sample is the size of the first sample (0 for none); delta the first frame, as a
// fraction of each range.
// Returns { best, start, archive, history, solves, stop: 'exhaustive' | 'converged' | 'budget' | 'cancelled', optima }.
export async function search({ vars, evaluate, start, budget = 200, batch = 2, seed = 1, starts = 5, sample, delta = 0.25, cancelled = () => false, onProgress = () => {} }) {
  const rand = seeded(seed);
  const dims = vars.map((v) => (v.values
    ? { K: v.values.length - 1, values: v.values, cat: !v.ordered }
    : { K: Math.max(0, Math.floor((v.max - v.min) / v.step + 1e-9)), min: v.min, step: v.step }));
  const num = dims.flatMap((d, i) => (d.cat || !d.K ? [] : [i])), cats = dims.flatMap((d, i) => (d.cat && d.K ? [i] : []));
  const decode = (x) => x.map((k, i) => (dims[i].values ? dims[i].values[k] : +(dims[i].min + k * dims[i].step).toPrecision(12)));
  const clamp = (k, i) => Math.max(0, Math.min(dims[i].K, k));
  const encode = (vals) => vals.map((v, i) => (dims[i].values ? Math.max(0, dims[i].values.indexOf(v)) : clamp(Math.round((v - dims[i].min) / dims[i].step), i)));

  const seen = new Map(), archive = [], history = [];
  let solves = 0, calls = 0, best = null, phase = 'sample';
  const spent = () => solves >= budget || calls > 50 * budget + 1000 || cancelled();
  const note = (rec) => {
    if (rec.c && rec.h === undefined) rec.h = rec.c.reduce((a, g) => a + Math.max(0, g) ** 2, 0);
    if (!(rec.h >= 0)) rec.h = Infinity;
    if (rec.h === 0 && !Number.isFinite(rec.f)) rec.h = Infinity;
    archive.push(rec);
    if (!rec.free) solves++;
    if (rec.h < Infinity && (!best || better(rec, best))) { best = rec; history.push({ solve: solves, f: rec.f, h: rec.h, x: rec.x }); }
  };
  // The points in order, a batch at a time, until a batch holds one better than `than` (then the best of that batch):
  // opportunistic, so a good direction costs one batch and not the whole poll. With nothing to beat, every point.
  async function attempt(points, than) {
    let wave = [], found = null;
    const take = (rec) => { if (than && better(rec, than) && (!found || better(rec, found))) found = rec; };
    const flush = async () => {
      const recs = await Promise.all(wave.map(async (x) => { calls++; const values = decode(x); return { x, values, ...(await evaluate(values)) }; }));
      wave = [];
      for (const rec of recs) { note(rec); seen.set(rec.x.join(), rec); take(rec); }
      onProgress({ phase, solves, best });
    };
    const queued = new Set();
    for (const x of points) {
      const key = x.join(), rec = seen.get(key);
      if (rec) { take(rec); continue; }
      if (queued.has(key)) continue;
      if (spent()) break;
      queued.add(key); wave.push(x);
      if (wave.length >= Math.min(batch, budget - solves)) { await flush(); if (found) return found; }
    }
    if (wave.length) await flush();
    return found;
  }

  const size = dims.reduce((a, d) => a * (d.K + 1), 1), x0 = encode(start);
  // a lattice smaller than the budget is simply enumerated: the answer is then exact on it
  if (size <= budget) {
    const all = [x0];
    for (let n = 0; n < size; n++) { let r = n; all.push(dims.map((d) => { const k = r % (d.K + 1); r = (r - k) / (d.K + 1); return k; })); }
    phase = 'every point';
    await attempt(all, null);
    return { best, start: seen.get(x0.join()), archive, history, solves, stop: cancelled() ? 'cancelled' : 'exhaustive', optima: [] };
  }

  // A Latin hypercube on the lattice: each variable's range in m strata, each stratum used once, categories in turn.
  const hypercube = (m) => {
    const cols = dims.map((d) => {
      const strata = Array.from({ length: m }, (_, j) => j);
      for (let j = m - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); [strata[j], strata[r]] = [strata[r], strata[j]]; }
      return strata.map((j) => Math.min(d.K, Math.floor(((j + rand()) / m) * (d.K + 1))));
    });
    return Array.from({ length: m }, (_, j) => cols.map((c) => c[j]));
  };
  await attempt([x0], null);
  const combos = cats.reduce((a, i) => a * (dims[i].K + 1), 1);
  const m = sample ?? Math.min(Math.round(budget * 0.3), Math.max(8, 4 * (num.length + 1)) * Math.min(4, combos));
  // points refused before a solve are free, so draw again until enough of the sample was solved
  for (let round = 0, want = solves + m; m > 0 && round < 6 && solves < want && !spent(); round++) await attempt(hypercube(m), null);

  const moved = (x, step) => x.map((k, i) => clamp(k + (step[i] || 0), i));
  // ± the columns of a random Householder reflection: an orthogonal set that differs every poll, scaled to the frame
  const reflected = (frame) => {
    const v = num.map(() => { const u = Math.max(rand(), 1e-12); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); });
    const len = Math.hypot(...v) || 1, out = [];
    for (let j = 0; j < num.length; j++) {
      const col = num.map((_, i) => (i === j ? 1 : 0) - (2 * v[i] * v[j]) / (len * len)), top = Math.max(...col.map(Math.abs));
      for (const sign of [1, -1]) { const step = []; num.forEach((i, n) => { step[i] = Math.round((sign * col[n] * frame[i]) / top); }); out.push(step); }
    }
    return out;
  };
  // every lattice point adjoining x (up to three variables), else every pair of variables moved together
  const adjoining = (x) => {
    const out = [];
    if (num.length <= 3) {
      for (let n = 1; n < 3 ** num.length; n++) { let r = n; const step = []; for (const i of num) { step[i] = (r % 3) - 1; r = Math.floor(r / 3); } if (step.some(Boolean)) out.push(moved(x, step)); }
      return out;
    }
    for (let a = 0; a < num.length; a++) for (let b = a + 1; b < num.length; b++) for (const sa of [1, -1]) for (const sb of [1, -1]) { const step = []; step[num[a]] = sa; step[num[b]] = sb; out.push(moved(x, step)); }
    for (let j = out.length - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); [out[j], out[r]] = [out[r], out[j]]; }
    return out.slice(0, 48);
  };

  // The model step: least-squares quadratics (planes, with too few points) of the cost and of each limit through the
  // evaluated points around x, and the lattice points within two frames that the models rank best. Only a guess at
  // where to look first: the polls after it decide, so a poor model costs a batch and no more.
  const modelled = (cur, frame) => {
    const n = num.length, z = (x) => num.map((i) => (x[i] - cur.x[i]) / frame[i]);
    const data = archive.filter((r) => r.c && [r.f, ...r.c].every(Number.isFinite) && cats.every((c) => r.x[c] === cur.x[c]) && z(r.x).every((v) => Math.abs(v) <= 3));
    const quad = data.length >= 1 + n + (n * (n + 1)) / 2 + n;
    if (!n || data.length < n + 2) return [];
    const row = (v) => { const out = [1, ...v]; if (quad) for (let a = 0; a < n; a++) for (let b = a; b < n; b++) out.push(v[a] * v[b]); return out; };
    const coef = leastSquares(data.map((r) => row(z(r.x))), data.map((r) => [r.f, ...r.c]));
    if (!coef) return [];
    const predict = (v) => { const b = row(v); return coef.map((k) => k.reduce((a, kj, j) => a + kj * b[j], 0)); };
    const reach = num.map((i) => 2 * frame[i]), count = reach.reduce((a, r) => a * (2 * r + 1), 1), steps = [];
    if (count <= 2000) for (let m = 0; m < count; m++) { let r = m; steps.push(reach.map((w) => { const k = r % (2 * w + 1); r = (r - k) / (2 * w + 1); return k - w; })); }
    else for (let m = 0; m < 2000; m++) steps.push(reach.map((w) => Math.round((2 * rand() - 1) * w)));
    const ranked = [];
    for (const st of steps) {
      const step = []; num.forEach((i, j) => { step[i] = st[j]; });
      const x = moved(cur.x, step);
      if (seen.has(x.join())) continue;
      const [f, ...c] = predict(z(x));
      ranked.push({ x, f, h: c.reduce((a, g) => a + Math.max(0, g) ** 2, 0) });
    }
    return ranked.filter((r) => better(r, cur)).sort(byRank).slice(0, batch).map((r) => r.x);
  };

  async function local(from, d0) {
    let cur = from, d = d0, last = null, turn = 0;
    for (;;) {
      if (spent()) return { rec: cur, converged: false };
      const frame = []; for (const i of num) frame[i] = Math.max(1, Math.round(d * dims[i].K));
      const finest = num.every((i) => frame[i] === 1), points = [];
      points.push(...modelled(cur, frame));
      if (last) points.push(moved(cur.x, last));
      // one orthogonal set a poll, as MADS: ± each variable (starting a variable further round each time, so none
      // waits behind the others) in turn with a random reflection of them; at one lattice step, both and the rest
      if (finest || turn % 2 === 0 || num.length < 2) for (let n = 0; n < num.length; n++) { const i = num[(n + (turn >> 1)) % num.length]; for (const sign of [1, -1]) { const step = []; step[i] = sign * frame[i]; points.push(moved(cur.x, step)); } }
      if (num.length > 1 && (finest || turn % 2)) for (const step of reflected(frame)) points.push(moved(cur.x, step));
      turn++;
      if (finest) points.push(...adjoining(cur.x));
      for (const c of cats) for (let k = 0; k <= dims[c].K; k++) if (k !== cur.x[c]) points.push(cur.x.map((v, i) => (i === c ? k : v)));
      const got = await attempt(points, cur);
      if (got) {
        const step = got.x.map((k, i) => k - cur.x[i]), repeat = last && step.every((s, i) => s === (last[i] || 0));
        // a move that worked twice running earns a longer stride
        if (repeat) d = Math.min(d0, d * 2);
        last = cats.some((c) => step[c]) ? null : step;
        cur = got;
        continue;
      }
      if (finest) return { rec: cur, converged: true };
      d /= 2; last = null;
    }
  }

  // Starts: the best point, then the best outside every basin searched so far (another category, or a tenth of the
  // range away in some variable).
  const optima = [], near = (a, b) => cats.every((c) => a[c] === b[c]) && num.every((i) => Math.abs(a[i] - b[i]) <= 0.1 * dims[i].K);
  let stop = 'converged';
  for (let s = 0; s < starts; s++) {
    if (spent()) break;
    const from = [...archive].sort(byRank).find((r) => r.h < Infinity && !optima.some((o) => near(o.from, r.x) || near(o.rec.x, r.x)));
    if (!from) break;
    phase = `search ${s + 1}`;
    const end = await local(from, s ? delta / 2 : delta);
    optima.push({ from: from.x, ...end });
    if (!end.converged) break;
  }
  if (cancelled()) stop = 'cancelled';
  else if (spent() && optima.some((o) => !o.converged)) stop = 'budget';
  else if (spent() && !optima.length) stop = 'budget';
  return { best, start: seen.get(x0.join()), archive, history, solves, stop, optima };
}
