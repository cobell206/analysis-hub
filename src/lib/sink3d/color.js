// A color token as the shaders take it: #rgb, #rgba, #rrggbb, #rrggbbaa (the build shortens rgba() to these) or
// rgb() / rgba() → [r, g, b, a], each 0..1. Anything else is clear.
export function rgba(text) {
  const t = String(text ?? '').trim();
  if (/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(t)) {
    const h = t.length < 6 ? [...t.slice(1)].map((c) => c + c).join('') : t.slice(1);
    const v = h.match(/../g).map((c) => parseInt(c, 16) / 255);
    return [v[0], v[1], v[2], v[3] ?? 1];
  }
  const v = /^rgba?\(/.test(t) ? (t.match(/[\d.]+/g) ?? []).map(Number) : [];
  return v.length < 3 ? [0, 0, 0, 0] : [v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1];
}
