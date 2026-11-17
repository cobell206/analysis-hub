// A beam's cross-section, bent about its horizontal axis: area, centroid, second moment of area, and what the shear
// stress needs through the depth (the width b and the first moment Q of the area beyond a height). Lengths in mm;
// y is measured up from the section's bottom.
// Shapes made of rectangles (a bar, a box, an I, a channel, a T) are stacks of layers, bottom to top; the round bar
// and the round tube are closed forms. A channel bent about its strong axis has the I-beam's numbers (one web of the
// same thickness); it twists unless loaded through its shear centre, which this does not model. An I-beam can have
// root fillets (r, the radius between web and flange, as rolled sections do): they add area, stiffness and first
// moment, so a standard section (lib/beam/sections) gets its table values.

export const SHAPES = [
  { value: 'rect', label: 'Rectangular bar', dims: ['b', 'h'] },
  { value: 'round', label: 'Round bar', dims: ['d'] },
  { value: 'tube', label: 'Round tube', dims: ['d', 't'] },
  { value: 'box', label: 'Rectangular tube', dims: ['b', 'h', 't'] },
  { value: 'ibeam', label: 'I-beam', dims: ['b', 'h', 'tf', 'tw'], optional: ['r'] },
  { value: 'channel', label: 'Channel', dims: ['b', 'h', 'tf', 'tw'] },
  { value: 'tee', label: 'T-section', dims: ['b', 'h', 'tf', 'tw'] },
];
export const DIM_LABELS = { b: 'Width', h: 'Depth', d: 'Outside diameter', t: 'Wall thickness', tf: 'Flange thickness', tw: 'Web thickness', r: 'Root radius' };

// the layers of a shape made of rectangles: [{ w, h }] from the bottom up
function layers(s) {
  switch (s.shape) {
    case 'rect': return [{ w: s.b, h: s.h }];
    case 'box': return [{ w: s.b, h: s.t }, { w: 2 * s.t, h: s.h - 2 * s.t }, { w: s.b, h: s.t }];
    case 'ibeam': case 'channel': return [{ w: s.b, h: s.tf }, { w: s.tw, h: s.h - 2 * s.tf }, { w: s.b, h: s.tf }];
    case 'tee': return [{ w: s.tw, h: s.h - s.tf }, { w: s.b, h: s.tf }];
    default: return null;
  }
}

// What is wrong with a section's sizes, as sentences (none: it can be built).
export function sectionErrors(s) {
  const shape = SHAPES.find((x) => x.value === s.shape);
  if (!shape) return ['Unknown section shape.'];
  const e = [];
  for (const k of shape.dims) if (!(s[k] > 0)) e.push(`${DIM_LABELS[k]} must be more than zero.`);
  if (e.length) return e;
  if (s.shape === 'tube' && 2 * s.t >= s.d) e.push('The wall is thicker than the tube\'s radius.');
  if (s.shape === 'box' && (2 * s.t >= s.h || 2 * s.t >= s.b)) e.push('The walls are thicker than the tube.');
  if ((s.shape === 'ibeam' || s.shape === 'channel') && 2 * s.tf >= s.h) e.push('The flanges are thicker than the depth.');
  if (s.shape === 'tee' && s.tf >= s.h) e.push('The flange is thicker than the depth.');
  if (['ibeam', 'channel', 'tee'].includes(s.shape) && s.tw > s.b) e.push('The web is thicker than the flange is wide.');
  const r = s.shape === 'ibeam' ? s.r || 0 : 0;
  if (r < 0) e.push('The root radius can\'t be negative.');
  else if (r > 0 && !e.length && (r > (s.b - s.tw) / 2 || r > (s.h - 2 * s.tf) / 2)) e.push('The root radius doesn\'t fit between the web and the flanges.');
  return e;
}

// { A mm², I mm⁴, H depth, yBar centroid from the bottom, cTop, cBot (to the extreme fibres), S (the smaller section
// modulus, mm³), width(y), Q(y) (first moment about the neutral axis of the area above y, mm³), qb (the largest Q / b
// through the depth: τmax = V · qb / I), cuts (the heights where the width jumps) }
export function sectionProps(s) {
  const round = s.shape === 'round' || s.shape === 'tube';
  let p;
  if (round) {
    const ro = s.d / 2, ri = s.shape === 'tube' ? ro - s.t : 0;
    const half = (r, y) => (Math.abs(y) < r ? Math.sqrt(r * r - y * y) : 0);
    p = {
      A: Math.PI * (ro * ro - ri * ri), I: Math.PI * (ro ** 4 - ri ** 4) / 4, H: s.d, yBar: ro, cuts: [],
      width: (y) => 2 * (half(ro, y - ro) - half(ri, y - ro)),
      Q: (y) => (2 / 3) * (half(ro, y - ro) ** 3 - half(ri, y - ro) ** 3),
    };
  } else {
    const ls = layers(s);
    let y = 0, A = 0, Ay = 0;
    const at = ls.map((l) => { const y0 = y; y += l.h; A += l.w * l.h; Ay += l.w * l.h * (y0 + l.h / 2); return { ...l, y0, y1: y }; });
    const H = y, yBar = Ay / A;
    const I = at.reduce((sum, l) => sum + l.w * l.h ** 3 / 12 + l.w * l.h * (l.y0 + l.h / 2 - yBar) ** 2, 0);
    p = {
      A, I, H, yBar, cuts: at.slice(1).map((l) => l.y0),
      // at a step in the width, the narrower side (where the shear stress is higher)
      width: (yy) => Math.min(...at.filter((l) => yy >= l.y0 - 1e-9 && yy <= l.y1 + 1e-9).map((l) => l.w)),
      Q: (yy) => at.reduce((sum, l) => { const a = Math.max(yy, l.y0); return a >= l.y1 ? sum : sum + l.w * (l.y1 - a) * ((l.y1 + a) / 2 - yBar); }, 0),
    };
  }
  if (s.shape === 'ibeam' && s.r > 0) fillets(s, p);
  p.cTop = p.H - p.yBar; p.cBot = p.yBar;
  p.S = p.I / Math.max(p.cTop, p.cBot);
  p.qb = Math.max(...depthPoints(p, 80).map((y) => { const b = p.width(y); return b > 1e-9 ? p.Q(y) / b : 0; }));
  return p;
}

// Simpson's rule over [a, b] in n (even) steps
function simpson(f, a, b, n = 32) {
  if (b <= a) return 0;
  const h = (b - a) / n;
  let sum = f(a) + f(b);
  for (let i = 1; i < n; i++) sum += f(a + i * h) * (i % 2 ? 4 : 2);
  return sum * h / 3;
}

// An I-beam's four root fillets, added to its properties in place. Each is the corner between web and flange less a
// quarter circle of radius r: area r²(1 − π/4), its centroid r(10 − 3π)/(12 − 3π) from each face.
function fillets(s, p) {
  const r = s.r, lo = s.tf, hi = s.h - s.tf, mid = s.h / 2;
  const Af = r * r * (1 - Math.PI / 4), xb = r * (10 - 3 * Math.PI) / (12 - 3 * Math.PI);
  // one fillet's second moment about the flange's inner face (the square's less the quarter circle's), then about its own centroid
  const quarter = r ** 4 * (Math.PI / 16 - 4 / (9 * Math.PI)) + Math.PI * r * r / 4 * (r - 4 * r / (3 * Math.PI)) ** 2;
  const own = r ** 4 / 3 - quarter - Af * xb * xb;
  p.A += 4 * Af;
  p.I += 4 * (own + Af * (mid - s.tf - xb) ** 2);
  // the width the two fillets add at a height, and their first moment above it
  const extra = (y) => { const d = y < mid ? y - lo : hi - y; return d >= 0 && d < r ? 2 * (r - Math.sqrt(Math.max(0, 2 * r * d - d * d))) : 0; };
  const moment = (y, a, b) => simpson((t) => extra(t) * (t - mid), Math.max(y, a), b);
  const width = p.width, Q = p.Q;
  p.width = (y) => width(y) + extra(y);
  p.Q = (y) => Q(y) + moment(y, lo, lo + r) + moment(y, hi - r, hi);
}

// Heights through the depth to read the stresses at: n even steps, the neutral axis, and each step in the width
function depthPoints(p, n) {
  const ys = [p.yBar, ...p.cuts];
  for (let i = 0; i <= n; i++) ys.push(p.H * i / n);
  return [...new Set(ys.map((y) => +y.toFixed(9)))].sort((a, b) => a - b);
}

// The stresses through the depth for a bending moment M (N·mm, sagging positive) and a shear force V (N):
// [{ y, sigma, tau }] in MPa, bottom to top. Sagging puts the top in compression (negative).
// At a step in the width the shear stress is given on both sides (two points at the same height).
export function stressProfile(p, M, V, n = 40) {
  const out = [];
  const tau = (y, b) => (b > 1e-9 ? Math.abs(V) * p.Q(y) / (p.I * b) : 0);
  for (const y of depthPoints(p, n)) {
    const sigma = -M * (y - p.yBar) / p.I;
    if (p.cuts.some((c) => Math.abs(c - y) < 1e-9)) {
      const below = p.width(y - 1e-6), above = p.width(y + 1e-6);
      out.push({ y, sigma, tau: tau(y, below) }, { y, sigma, tau: tau(y, above) });
    } else out.push({ y, sigma, tau: tau(y, p.width(y)) });
  }
  return out;
}

// The section's outline as an SVG path (mm; x across, centred; y up from the bottom; fill-rule evenodd for the
// hollow ones), with its width and depth: { d, w, h }.
export function sectionOutline(s) {
  const rect = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}z`;
  const circle = (r, cy) => `M${-r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  const poly = (pts) => `M${pts.map((p) => p.join(' ')).join('L')}z`;
  const { b, h, d, t, tf, tw } = s;
  switch (s.shape) {
    case 'rect': return { d: rect(-b / 2, 0, b, h), w: b, h };
    case 'round': return { d: circle(d / 2, d / 2), w: d, h: d };
    case 'tube': return { d: circle(d / 2, d / 2) + circle(d / 2 - t, d / 2), w: d, h: d };
    case 'box': return { d: rect(-b / 2, 0, b, h) + rect(-b / 2 + t, t, b - 2 * t, h - 2 * t), w: b, h };
    case 'ibeam': {
      const r = s.r || 0, x = tw / 2;
      if (!(r > 0)) return { d: poly([[-b / 2, 0], [b / 2, 0], [b / 2, tf], [x, tf], [x, h - tf], [b / 2, h - tf], [b / 2, h], [-b / 2, h], [-b / 2, h - tf], [-x, h - tf], [-x, tf], [-b / 2, tf]]), w: b, h };
      // the same, each inner corner rounded
      const arc = (px, py) => `A${r} ${r} 0 0 0 ${px} ${py}`;
      return { d: `M${-b / 2} 0H${b / 2}V${tf}H${x + r}${arc(x, tf + r)}V${h - tf - r}${arc(x + r, h - tf)}H${b / 2}V${h}H${-b / 2}V${h - tf}H${-x - r}${arc(-x, h - tf - r)}V${tf + r}${arc(-x - r, tf)}H${-b / 2}z`, w: b, h };
    }
    case 'channel': return { d: poly([[-b / 2, 0], [b / 2, 0], [b / 2, tf], [-b / 2 + tw, tf], [-b / 2 + tw, h - tf], [b / 2, h - tf], [b / 2, h], [-b / 2, h]]), w: b, h };
    case 'tee': return { d: poly([[-tw / 2, 0], [tw / 2, 0], [tw / 2, h - tf], [b / 2, h - tf], [b / 2, h], [-b / 2, h], [-b / 2, h - tf], [-tw / 2, h - tf]]), w: b, h };
    default: return { d: '', w: 1, h: 1 };
  }
}
