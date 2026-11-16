// A solve's result as an agent reads it: the design in brief, the metrics with their units, how far to trust them,
// and (for a run) the transient's key numbers. Fields left out are the views' arrays (fields, frames, curves); with
// detail, where the field is hottest and coolest, and the probes asked for (lib/thermal/probe, as the page's views).
import { FIN_TYPES, FLUIDS, totalPower } from '../src/lib/thermal/design.js';
import { cellNear, cellWhere, extremes, partAt, valueOf } from '../src/lib/thermal/probe.js';

const CFM = 4.719474e-4, LPM = 1 / 60000;
const r4 = (v) => (Number.isFinite(v) ? +v.toPrecision(5) : v);
const mm = (p) => p.map((v) => +v.toFixed(2));

// a probe's part, as an agent names it, to lib/thermal/probe's letters
export const PROBE_PARTS = { base: 'b', fin: 'f', coolant: 'u', source: 'p' };
const bad = (message) => Object.assign(new Error(message), { expose: true });

// A cell as an agent reads it: its temperature, the part it is in and its centre (mm)
function point(m, field, cell) {
  const w = cellWhere(m, cell);
  return { T: r4(valueOf(field, cell)), part: w.part, at: mm(w.p) };
}

// The hottest and coolest points of the solid (the base, the fins or pins and the sources' surfaces), of the fins
// alone and of the coolant (its bulk temperature), at steady state
function fieldExtremes(m, f) {
  const pair = (parts) => { const e = extremes(f, parts); return { hottest: point(m, f, e.hi), coolest: point(m, f, e.lo) }; };
  return { solid: pair(['b', 'f', 'p']), fins: pair(['f']), coolant: pair(['u']) };
}

// The probes asked for, [{ at: [x, y, z], part?, label? }]: each read in the cell of its part (given, or the one its
// point is in) nearest the point, at steady state and (a run) through the run's saved frames
function readProbes(m, r, probes) {
  return probes.map((pr, n) => {
    const src = pr.part ? PROBE_PARTS[pr.part] : partAt(m, pr.at);
    if (!src) throw bad(`probes[${n}]: [${pr.at}] is outside the sink (x 0–${m.L}, y 0–${m.W}, z 0–${+(m.tb + m.H).toFixed(2)} mm); give its part to read the nearest cell of that part.`);
    const cell = cellNear(m, src, pr.at);
    if (!cell) throw bad(`probes[${n}]: this design has no ${pr.part}.`);
    const w = cellWhere(m, cell), out = { ...(pr.label ? { label: pr.label } : {}), at: pr.at, part: w.part, cell: mm(w.p),
      offset: +Math.hypot(...w.p.map((v, k) => v - pr.at[k])).toFixed(2), T: r4(valueOf(r.steady, cell)) };
    if (r.frames.length) {
      let k = 0;
      r.frames.forEach((fr, i) => { if (valueOf(fr.field, cell) > valueOf(r.frames[k].field, cell)) k = i; });
      out.run = { peak: r4(valueOf(r.frames[k].field, cell)), atTime: r4(r.frames[k].t), end: r4(valueOf(r.frames.at(-1).field, cell)) };
    }
    return out;
  });
}

export const METRICS = [
  ['Tpeak', '°C', 'lower', 'The hottest source surface: base under it, plus the interface rise'],
  ['margin', '°C', 'higher', 'The limit (design.limit) less Tpeak; negative is over the limit'],
  ['Rth', 'K/W', 'lower', 'Thermal resistance, hottest source to coolant inlet: (Tpeak − Tin) / power'],
  ['Rsink', 'K/W', 'lower', 'The sink alone: hottest base underside to inlet, over the power'],
  ['dp', 'Pa', 'lower', 'Pressure drop the fan or pump sees'],
  ['flow', 'CFM or L/min', 'context', 'Volume flow through the fins (air CFM, liquids L/min)'],
  ['bypass', 'fraction', 'lower', 'Share of the air going around an open sink'],
  ['Uch', 'm/s', 'context', 'Velocity between the fins (pins: at the narrowest gap)'],
  ['Re', '', 'context', 'Reynolds number of the correlation in use'],
  ['h', 'W/m²·K', 'higher', 'Mean heat transfer coefficient over the wetted area'],
  ['etaFin', 'fraction', 'higher', 'Fin efficiency from the solved fin temperatures'],
  ['dTcoolant', '°C', 'context', 'Coolant temperature rise, inlet to mixed outlet'],
  ['heatOut', 'W', 'context', 'Heat the coolant carries away at steady state; equals the power when the solve has settled'],
  ['mass', 'g', 'lower', 'Sink mass'],
  ['area', 'cm²', 'context', 'Wetted area'],
  ['pumping', 'W', 'lower', 'Flow × pressure drop'],
  ['tauE', 's', 'context', 'Energy time constant: heat held at steady state over the power'],
];

// The transient run's numbers (report().run), by the names the optimizer reads them under (server/optimize.js)
export const RUN_METRICS = [
  ['run.peak', '°C', 'lower', 'The hottest source at its hottest during the run of the design\'s load (step, pulse or cycle), from cold'],
  ['run.atTime', 's', 'context', 'When that peak comes'],
  ['run.tau63', 's', 'context', 'Time to 63% of the steady rise (a step load only)'],
  ['run.length', 's', 'context', 'The run\'s length: from the sink\'s own time constant, or load.tEnd when load.auto is false'],
  ['run.end.Tpeak', '°C', 'lower', 'The hottest source at the end of the run'],
  ['run.end.baseMean', '°C', 'context', 'The base\'s mean temperature at the end'],
  ['run.end.finTip', '°C', 'context', 'The fin tips at the end'],
  ['run.end.coolantOut', '°C', 'context', 'The coolant leaving, at the end'],
];

export function report(d, r, transient, { detail = false, probes } = {}) {
  const s = r.summary, liquid = FLUIDS[d.coolant.fluid].liquid;
  const out = {
    design: {
      finType: FIN_TYPES.find((t) => t.value === d.fin.type).label, base: d.base, fin: d.fin, material: d.material,
      coolant: { fluid: d.coolant.fluid, spec: d.coolant.spec, duct: liquid ? 'ducted' : d.coolant.duct, Tin: d.coolant.Tin },
      power: totalPower(d), sources: d.sources.length, limit: d.limit, grid: d.solver.res,
    },
    metrics: {
      Tpeak: r4(s.Tpeak), margin: r4(d.limit - s.Tpeak), Rth: r4(s.Rth), Rsink: r4(s.Rsink), dp: r4(s.dp),
      flow: r4(s.Qfins / (liquid ? LPM : CFM)), flowUnit: liquid ? 'L/min' : 'CFM', bypass: r4(s.bypass), Uch: r4(s.Uch),
      Re: r4(s.Re), regime: s.regime, h: r4(s.h), etaFin: r4(s.etaFin), dTcoolant: r4(s.dTfluid), heatOut: r4(s.heatOut), mass: r4(r.mass * 1000),
      area: r4(r.area * 1e4), pumping: r4(s.pumping), tauE: r4(s.tauE),
    },
    status: s.Tpeak > d.limit ? 'over the limit' : d.limit - s.Tpeak < 5 ? 'within 5 °C of the limit' : 'within the limit',
    trust: {
      expected: s.expected, correlation: s.corr,
      spread: s.band ? { what: s.band.what, RthLow: r4(s.band.lo), RthHigh: r4(s.band.hi) } : null,
      closedForm: s.tier0 ? { Rth: r4(s.tier0.Rth), inRange: s.tier0.valid } : null,
      flags: s.flags,
    },
    solve: { unknowns: r.stats.unknowns, msSteady: Math.round(r.stats.msSteady) },
  };
  if (detail) out.extremes = fieldExtremes(r.mesh, r.steady);
  if (probes?.length) out.probes = readProbes(r.mesh, r, probes);
  if (transient && r.series.t.length) {
    const S = r.series, k = S.peak.indexOf(Math.max(...S.peak));
    out.run = { load: d.load.kind, length: r4(S.t.at(-1)), steps: r.stats.steps, peak: r4(S.peak[k]), atTime: r4(S.t[k]), tau63: r4(s.tau ?? null),
      end: { Tpeak: r4(S.peak.at(-1)), baseMean: r4(S.baseMean.at(-1)), finTip: r4(S.finTip.at(-1)), coolantOut: r4(S.fluidOut.at(-1)) } };
    out.solve.msTransient = Math.round(r.stats.msTransient);
  }
  return out;
}
