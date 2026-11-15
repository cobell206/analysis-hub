// Linear interpolation in a series of [x, y] points sorted by x; null outside it.
export function interp(series, x) {
  if (!series.length || x < series[0][0] || x > series[series.length - 1][0]) return null;
  let lo = 0, hi = series.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (series[m][0] < x) lo = m; else hi = m; }
  const a = series[lo], b = series[hi], u = (x - a[0]) / ((b[0] - a[0]) || 1);
  return a[1] + Math.min(1, Math.max(0, u)) * (b[1] - a[1]);
}
