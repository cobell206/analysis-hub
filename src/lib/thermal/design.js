// The heat sink design: its shape, material, heat sources, coolant and load, in the units the inputs use (mm, W, °C,
// m/s, CFM, L/min, Pa, kPa, s). The solver (engine/thermal) takes it as is and converts to SI itself.
//
// Coordinates: x along the flow (0 at the inlet edge), y across it (0 at one side), z up from the base's underside
// (the heat sources sit on z = 0, the fins stand on z = base thickness).

export const FIN_TYPES = [
  { value: 'plate', label: 'Plate fins', short: 'Plate', hint: 'Straight continuous fins along the flow: the lowest pressure drop for a given area. The usual extruded heat sink.' },
  { value: 'strip', label: 'Offset strip fins', short: 'Offset strip', hint: 'Plate fins cut into short strips, each row offset half a pitch: the boundary layer restarts at every strip, so h is higher, and so is the pressure drop. Common in brazed liquid cold plates.' },
  { value: 'pin-inline', label: 'Pin fins, in line', short: 'Pins, in line', hint: 'Round pins in rows that line up with the flow. Works with flow from any direction; each pin sits in the wake of the one in front.' },
  { value: 'pin-staggered', label: 'Pin fins, staggered', short: 'Pins, staggered', hint: 'Round pins with every other row shifted half a pitch, so each pin meets fresh flow: more heat transfer and more pressure drop than in line.' },
];
export const isPin = (type) => type === 'pin-inline' || type === 'pin-staggered';
// the flow is set (by velocity or volume) rather than found on a fan or pump curve: then a pressure drop is a cost the
// temperatures don't show; on a curve, more drop already means less flow and a hotter sink
export const flowIsSet = (d) => d.coolant.spec === 'velocity' || d.coolant.spec === 'flow';

// Solids: conductivity k (W/m·K), density rho (kg/m³), specific heat cp (J/kg·K), at room temperature
// (docs/thermal-solver.md §4.5.2; an aluminium's k moves ±5% with temper).
export const MATERIALS = {
  al6063: { label: 'Aluminium 6063-T5 (extrusion)', k: 209, rho: 2700, cp: 900 },
  al6063t6: { label: 'Aluminium 6063-T6', k: 200, rho: 2700, cp: 900 },
  al6061: { label: 'Aluminium 6061-T6', k: 167, rho: 2700, cp: 896 },
  al1100: { label: 'Aluminium 1100 (skived, bonded fin)', k: 220, rho: 2710, cp: 904 },
  adc12: { label: 'Die-cast aluminium A380 / ADC12', k: 96, rho: 2740, cp: 963 },
  cu110: { label: 'Copper C110', k: 390, rho: 8940, cp: 385 },
  az91d: { label: 'Magnesium AZ91D', k: 72, rho: 1810, cp: 1050 },
};

export const FLUIDS = {
  air: { label: 'Air', liquid: false },
  water: { label: 'Water', liquid: true },
  eg50: { label: 'Water–ethylene glycol 50/50', liquid: true },
  pg50: { label: 'Water–propylene glycol 50/50', liquid: true },
  silicone: { label: 'Silicone dielectric, 2 cSt', liquid: true },
};

// How the flow is set. Air: approach velocity, a volume flow, or a fan curve. Liquids: a volume flow or a pump curve.
export const FLOW_SPECS = {
  air: [['velocity', 'Approach velocity'], ['flow', 'Volume flow'], ['fan', 'Fan curve']],
  liquid: [['flow', 'Volume flow'], ['pump', 'Pump curve']],
};

export const LOADS = [
  { value: 'steady', label: 'Steady' },
  { value: 'step', label: 'Step' },
  { value: 'pulse', label: 'Pulse' },
  { value: 'cycle', label: 'Cycle' },
];

// Each fin type's own dimensions, sized for the default 100 × 100 mm base so switching type gives a sensible sink.
export const FIN_DEFAULTS = {
  plate: { H: 35, t: 1.2, N: 20 },
  // inside Manglik & Bergles's tested proportions: gap/height 0.15, thickness/length 0.035, thickness/gap 0.11
  strip: { H: 30, t: 0.5, N: 20, Ls: 15 },
  'pin-inline': { H: 35, D: 4, nx: 10, ny: 10 },
  'pin-staggered': { H: 35, D: 4, nx: 10, ny: 10 },
};

// A fin block of another type at its own default sizes, keeping what isn't a size: the layout across the base (plates
// and strips use it; pins ignore it, and it's there again on the way back).
export const finOfType = (type, fin) => ({ type, ...FIN_DEFAULTS[type], ...(fin?.layout ? { layout: fin.layout } : {}) });

export const DEFAULT_DESIGN = {
  base: { L: 100, W: 100, t: 6 },
  fin: { type: 'plate', ...FIN_DEFAULTS.plate },
  material: 'al6063',
  tim: 0.10,                          // contact resistance, K·cm²/W (a good grease ~0.05–0.1, a pad ~0.5–1.5)
  sources: [{ id: 1, name: 'Chip', x: 50, y: 50, w: 30, l: 30, P: 60 }],
  coolant: {
    fluid: 'air',
    Tin: 25,
    spec: 'velocity',
    U: 3,                             // m/s
    Q: 20,                            // CFM (air) or L/min (liquids)
    fan: { dp: 120, Q: 40 },          // shut-off pressure (Pa), free delivery (CFM); the curve is quadratic between
    pump: { dp: 40, Q: 6 },           // shut-off pressure (kPa), free delivery (L/min)
    duct: 'ducted',                   // 'ducted' | 'open' (air only; liquids are always ducted: a cold plate's lid)
    inlet: 'smooth',                  // plate channels: 'smooth' (laminar while the flow develops) | 'turbulent' (behind a fan)
    exit: 'free',                     // ducted: 'free' (the jets discharge: the drop to the exit plane) | 'duct' (it carries on: mixed out)
    tip: 5, side: 5,                  // open: clearance over the fin tips and beside the sink, mm
  },
  // auto: the run length from the sink's own time constant (runLength, below), else tEnd
  load: { kind: 'step', auto: true, tEnd: 900, tOn: 120, period: 60, duty: 0.5, idle: 0 },
  limit: 85,                          // the hottest source surface allowed, °C
  solver: { res: 'normal' },
};

// Liquid defaults: a cold plate flow, not air's.
export const LIQUID_COOLANT = { spec: 'flow', Q: 2, duct: 'ducted' };

// Plate and strip fins across the base, by fin.layout:
//   'pitch' (the default): N fins at a pitch of W/N, a half gap at each edge (as if cut from a wider array);
//   'edge': the outer fins flush with the base's edges, N − 1 equal gaps between them (most extrusions, and the
//     sinks in Butterbaugh & Kang's and Hossain's wind tunnel tests).
// { pitch, gap, first } mm: first is the first fin's center from the base's edge; channels counts the full gaps.
export const FIN_LAYOUTS = [
  { value: 'pitch', label: 'Even pitch', hint: 'A half gap at each edge of the base' },
  { value: 'edge', label: 'Flush with the edges', hint: 'The outer fins at the base\'s edges, as most extrusions' },
];
export function finPitch(d) {
  const { W } = d.base, { N, t } = d.fin;
  if (d.fin.layout === 'edge' && N > 1) { const gap = (W - N * t) / (N - 1); return { pitch: gap + t, gap, first: t / 2, channels: N - 1 }; }
  const pitch = W / N;
  return { pitch, gap: pitch - t, first: pitch / 2, channels: N };
}

// What the fins leave for the flow, mm: plate / strip gap between fins, pin pitches.
export function finSpacing(d) {
  const { base: b, fin: f } = d;
  if (isPin(f.type)) return { SL: b.L / f.nx, ST: b.W / f.ny, gapT: b.W / f.ny - f.D, gapL: b.L / f.nx - f.D };
  const { pitch, gap } = finPitch(d);
  return { pitch, gap };
}

// Problems that stop a solve, as sentences; empty when the design is solvable.
export function designErrors(d) {
  const e = [], { base: b, fin: f } = d, sp = finSpacing(d);
  if (isPin(f.type)) {
    if (sp.gapT <= 0.2 || sp.gapL <= 0.2) e.push('The pins touch: fewer pins or a smaller diameter.');
  } else if (sp.gap <= 0.2) e.push('The fins touch: fewer fins or thinner ones.');
  if (f.type === 'strip' && f.Ls > b.L) e.push('A strip is longer than the base.');
  d.sources.forEach((s) => {
    if (s.x - s.l / 2 < -1e-9 || s.x + s.l / 2 > b.L + 1e-9 || s.y - s.w / 2 < -1e-9 || s.y + s.w / 2 > b.W + 1e-9) e.push(`${s.name} hangs off the base.`);
  });
  if (!d.sources.some((s) => s.P > 0)) e.push('No heat: give a source some power.');
  return e;
}

export const totalPower = (d) => d.sources.reduce((a, s) => a + s.P, 0);

// The load as a function of time: the fraction of each source's power at t (s).
export function loadFraction(load, t) {
  if (load.kind === 'steady' || load.kind === 'step') return t >= 0 ? 1 : 0;
  if (load.kind === 'pulse') return t >= 0 && t < load.tOn ? 1 : load.idle;
  const ph = ((t % load.period) + load.period) % load.period;
  return ph < load.duty * load.period ? 1 : load.idle;
}

// A run long enough to see the load's effect settle: a step for 6τ, a pulse its on time and 5τ, a cycle 5τ and three
// periods; rounded to two significant figures.
export function runLength(L, tau) {
  const raw = L.kind === 'pulse' ? L.tOn + 5 * tau : L.kind === 'cycle' ? 5 * tau + 3 * L.period : 6 * tau;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-3))), v = Math.ceil(raw / (mag / 10)) * (mag / 10);
  return Math.min(36000, Math.max(1, v));
}
