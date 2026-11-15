// 2D pin banks in SU2 (cfd/su2: the analysis/su2 image, SU2 with gmsh), for the question of whether a streamwise-
// periodic cell can stand in for the developed rows of a real pin-fin sink (the cell is ~25× cheaper than the whole
// sink when the flow is unsteady):
//
//   cell: two rows of the bank (staggered) or one (in line), periodic along the flow (SU2's streamwise periodicity at a
//     set mass flow, the temperature periodic with its linear rise taken out) and across it
//   bank: N rows from a uniform inflow to a pressure outlet, periodic across, one pin per row in the strip
//
// Every pin is heated at the same flux; air with constant properties, laminar. Each pin's Nusselt number on its mean
// wall temperature against the bulk temperature at its centre plane (inflow + the heat of the pins before it and half
// its own, over ṁ·cp), and each row's pressure drop between the planes midway to its neighbours.
//
// pinCase(kind, opts) → { files: { 'case.geo', 'case.cfg' }, meta }; the run: docker, gmsh then SU2_CFD (runPins).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const AIR = { rho: 1.2, mu: 1.8e-5, cp: 1006, k: 0.0257 }; // Pr 0.705
export const DEFAULTS = { type: 'pin-staggered', D: 4, SL: 10, ST: 10, Re: 100, q: 1000, Tin: 300, rows: 10, up: 3, down: 6, fine: 1 };

// the bank's maximum velocity over its approach velocity (as the solver's vmaxRatio)
export function vmaxRatio({ type, D, SL, ST }) {
  let r = ST / (ST - D);
  if (type === 'pin-staggered') r = Math.max(r, ST / (2 * (Math.hypot(SL, ST / 2) - D)));
  return r;
}

// the pins' places in mm: [{ x, y, row }]
function pinsOf(kind, o) {
  const st = o.type === 'pin-staggered', y = (row) => (st ? (row % 2 ? 0.75 : 0.25) * o.ST : 0.5 * o.ST);
  if (kind === 'cell') return (st ? [0, 1] : [0]).map((row) => ({ x: (row + 0.5) * o.SL, y: y(row), row }));
  return Array.from({ length: o.rows }, (_, row) => ({ x: (o.up + row + 0.5) * o.SL, y: y(row), row }));
}

function geo(kind, o, pins) {
  const Lx = kind === 'cell' ? pins.length * o.SL : (o.up + o.rows + o.down) * o.SL, Ly = o.ST, r = o.D / 2;
  // the wall spacing follows the boundary layer, which thins as 1/√Re: D/60 at Re 100
  const h0 = o.D / (60 * o.fine * Math.sqrt(Math.max(1, o.Re / 100))), hmax = o.D / (8 * o.fine), L = [];
  let p = 1, c = 1;
  const pt = (x, y) => { L.push(`Point(${p}) = {${x}, ${y}, 0};`); return p++; };
  const ln = (a, b) => { L.push(`Line(${c}) = {${a}, ${b}};`); return c++; };
  const P1 = pt(0, 0), P2 = pt(Lx, 0), P3 = pt(Lx, Ly), P4 = pt(0, Ly);
  const bottom = ln(P1, P2), outlet = ln(P2, P3), top = ln(P3, P4), inlet = ln(P4, P1);
  const arcsOf = pins.map((q) => {
    const C = pt(q.x, q.y), E = pt(q.x + r, q.y), N = pt(q.x, q.y + r), W = pt(q.x - r, q.y), S = pt(q.x, q.y - r), a = [];
    for (const [u, v] of [[E, N], [N, W], [W, S], [S, E]]) { L.push(`Circle(${c}) = {${u}, ${C}, ${v}};`); a.push(c++); }
    return a;
  });
  L.push(`Curve Loop(1) = {${bottom}, ${outlet}, ${top}, ${inlet}};`);
  arcsOf.forEach((a, i) => L.push(`Curve Loop(${10 + i}) = {${a.join(', ')}};`));
  L.push(`Plane Surface(1) = {1, ${arcsOf.map((_, i) => 10 + i).join(', ')}};`);
  // matched nodes on the periodic pairs: the outlet is the inlet moved along, the top the bottom moved across
  L.push(`Periodic Curve {${top}} = {-${bottom}} Translate {0, ${Ly}, 0};`);
  if (kind === 'cell') L.push(`Periodic Curve {${outlet}} = {-${inlet}} Translate {${Lx}, 0, 0};`);
  L.push(`Physical Curve("inlet") = {${inlet}};`, `Physical Curve("outlet") = {${outlet}};`, `Physical Curve("bottom") = {${bottom}};`, `Physical Curve("top") = {${top}};`);
  arcsOf.forEach((a, i) => L.push(`Physical Curve("pin${i + 1}") = {${a.join(', ')}};`));
  L.push('Physical Surface("fluid") = {1};');
  // fine at the pins (a boundary layer ~D/√Re thick gets ~10 cells), coarser away from them
  L.push(`Field[1] = Distance; Field[1].CurvesList = {${arcsOf.flat().join(', ')}}; Field[1].Sampling = 400;`);
  L.push(`Field[2] = Threshold; Field[2].InField = 1; Field[2].SizeMin = ${h0}; Field[2].SizeMax = ${hmax}; Field[2].DistMin = ${0.15 * o.D}; Field[2].DistMax = ${0.8 * o.D};`);
  L.push('Background Field = 2;', 'Mesh.MeshSizeExtendFromBoundary = 0;', 'Mesh.MeshSizeFromPoints = 0;', 'Mesh.MeshSizeFromCurvature = 0;', 'Mesh.Algorithm = 6;');
  return { text: `// ${kind}: ${o.type}, D ${o.D} mm, SL ${o.SL}, ST ${o.ST} (mm; scaled to m below)\n${L.join('\n')}\nMesh.ScalingFactor = 0.001;\n`, Lx, Ly };
}

// Time-accurate (the wakes shed): second-order dual time stepping, each step's inner iterations to a 10⁻⁶ drop of the
// pressure residual or `inner`; the CSV restart written every `every` steps (SU2 numbers a transient run's restarts by time step), for averaging.
function unsteadyCfg({ dt, steps, inner = 20, every = 20 }) {
  return `TIME_DOMAIN= YES
TIME_MARCHING= DUAL_TIME_STEPPING-2ND_ORDER
TIME_STEP= ${dt.toExponential(6)}
MAX_TIME= ${(dt * steps * 2).toExponential(6)}
TIME_ITER= ${steps}
INNER_ITER= ${inner}
CONV_FIELD= REL_RMS_PRESSURE
CONV_RESIDUAL_MINVAL= -6
OUTPUT_FILES= ( RESTART, CSV )
OUTPUT_WRT_FREQ= ( ${steps}, ${every} )
HISTORY_WRT_FREQ_TIME= 1`;
}

function cfg(kind, o, pins, flow) {
  const pinsList = pins.map((_, i) => `pin${i + 1}`), hf = pinsList.map((m) => `${m}, ${o.q}`).join(', ');
  const common = `SOLVER= INC_NAVIER_STOKES
KIND_TURB_MODEL= NONE
MATH_PROBLEM= DIRECT
INC_DENSITY_MODEL= CONSTANT
INC_DENSITY_INIT= ${AIR.rho}
INC_VELOCITY_INIT= ( ${flow.U.toFixed(6)}, 0.0, 0.0 )
INC_ENERGY_EQUATION= YES
INC_TEMPERATURE_INIT= ${o.Tin}
INC_NONDIM= DIMENSIONAL
FLUID_MODEL= CONSTANT_DENSITY
SPECIFIC_HEAT_CP= ${AIR.cp}
VISCOSITY_MODEL= CONSTANT_VISCOSITY
MU_CONSTANT= ${AIR.mu}
CONDUCTIVITY_MODEL= CONSTANT_CONDUCTIVITY
THERMAL_CONDUCTIVITY_CONSTANT= ${AIR.k}
MARKER_HEATFLUX= ( ${hf} )
MARKER_PLOTTING= ( ${pinsList.join(', ')} )
MARKER_MONITORING= ( ${pinsList.join(', ')} )
NUM_METHOD_GRAD= GREEN_GAUSS
CFL_NUMBER= ${o.cfl ?? 500}
CFL_ADAPT= NO
LINEAR_SOLVER= FGMRES
LINEAR_SOLVER_PREC= ILU
LINEAR_SOLVER_ERROR= 1e-10
LINEAR_SOLVER_ITER= 20
CONV_NUM_METHOD_FLOW= FDS
MUSCL_FLOW= YES
SLOPE_LIMITER_FLOW= NONE
TIME_DISCRE_FLOW= EULER_IMPLICIT
${o.unsteady ? unsteadyCfg(o.unsteady) : `ITER= ${o.iter ?? 4000}
CONV_FIELD= RMS_PRESSURE
CONV_RESIDUAL_MINVAL= -11
OUTPUT_FILES= ( RESTART, CSV, SURFACE_CSV )`}
MESH_FILENAME= mesh.su2
MESH_FORMAT= SU2
VOLUME_OUTPUT= ( COORDINATES, SOLUTION, PRIMITIVE )
VOLUME_FILENAME= flow
SURFACE_FILENAME= surface
HISTORY_OUTPUT= ( ITER, RMS_RES, HEAT, STREAMWISE_PERIODIC${o.unsteady ? ', REL_RMS_RES' : ''} )
SCREEN_OUTPUT= ( INNER_ITER, RMS_PRESSURE, RMS_TEMPERATURE, TOTAL_HEATFLUX, AVG_TEMPERATURE )
SCREEN_WRT_FREQ_INNER= 200
`;
  if (kind === 'cell') {
    // the mass flow held (SU2 adjusts the drop, damped, every inner iteration: fine steady, but in a time-accurate run
    // the flow pulses, ±34% at Re 1000, docs/pins.md), or o.dpCell (Pa over the cell) held and the flow free. o.dp0:
    // the controller's first drop (1 Pa if not given). Started far above the answer it can overshoot past zero, and
    // once the flow reverses it runs away (the in-line cell at Re 100 from 1 Pa, ~30× its drop)
    const drive = o.dpCell ? `KIND_STREAMWISE_PERIODIC= PRESSURE_DROP
STREAMWISE_PERIODIC_PRESSURE_DROP= ${o.dpCell}` : `KIND_STREAMWISE_PERIODIC= MASSFLOW
STREAMWISE_PERIODIC_MASSFLOW= ${flow.mdot.toExponential(8)}
STREAMWISE_PERIODIC_PRESSURE_DROP= ${o.dp0 ?? 1.0}`;
    return common + `${drive}
STREAMWISE_PERIODIC_TEMPERATURE= YES
INC_OUTLET_DAMPING= 0.1
MARKER_PERIODIC= ( inlet, outlet, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${flow.Lx * 1e-3}, 0.0, 0.0, bottom, top, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${flow.Ly * 1e-3}, 0.0 )
`;
  }
  return common + `INC_INLET_TYPE= VELOCITY_INLET
MARKER_INLET= ( inlet, ${o.Tin}, ${flow.U.toFixed(6)}, 1.0, 0.0, 0.0 )
INC_OUTLET_TYPE= PRESSURE_OUTLET
MARKER_OUTLET= ( outlet, 0.0 )
MARKER_PERIODIC= ( bottom, top, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${flow.Ly * 1e-3}, 0.0 )
`;
}

export function pinCase(kind, opts = {}) {
  const o = { ...DEFAULTS, ...opts }, pins = pinsOf(kind, o), g = geo(kind, o, pins);
  const Vmax = (o.Re * AIR.mu) / (AIR.rho * o.D * 1e-3), U = Vmax / vmaxRatio(o), mdot = AIR.rho * U * o.ST * 1e-3; // per metre of depth
  const flow = { U, Vmax, mdot, Lx: g.Lx, Ly: g.Ly };
  return { files: { 'case.geo': g.text, 'case.cfg': cfg(kind, o, pins, flow) }, meta: { kind, ...o, pins, ...flow, Qpin: o.q * Math.PI * o.D * 1e-3 } };
}

// gmsh then SU2 in the analysis/su2 image, on `cpus` cores. Resolves { ok, ms, log }.
export function runPins(dir, cpus = 1) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const cmd = `gmsh -2 case.geo -format su2 -o mesh.su2 > log.gmsh 2>&1 && mpirun --oversubscribe -np ${cpus} SU2_CFD case.cfg > log.SU2_CFD 2>&1`;
    const p = spawn('docker', ['run', '--rm', `--cpus=${cpus}`, '-e', 'OMPI_MCA_osc=^ucx', '-v', `${path.resolve(dir)}:/case`, '-w', '/case', 'analysis/su2', 'bash', '-c', cmd], { stdio: 'ignore' });
    p.on('close', (code) => {
      const log = ['log.SU2_CFD', 'log.gmsh'].map((f) => path.join(dir, f)).filter(fs.existsSync).map((f) => fs.readFileSync(f, 'utf8').split('\n').slice(-15).join('\n')).join('\n');
      resolve({ ok: code === 0, ms: Date.now() - t0, log });
    });
  });
}

// SU2's CSV: header row of quoted names, then numbers → { names, rows }
function readCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n'), names = lines[0].split(',').map((s) => s.trim().replace(/"/g, ''));
  return { names, rows: lines.slice(1).map((l) => l.split(',').map(Number)) };
}

const STD_REF_TEMP = 298.15;
function withT(t) {
  const h = t.names.indexOf('Enthalpy');
  if (h < 0) return t;
  return { names: [...t.names, 'T'], rows: t.rows.map((r) => [...r, r[h] / AIR.cp + STD_REF_TEMP]) };
}

// Each pin's Nusselt number and each row's pressure drop (see the head of the file).
export function pinResults(dir, meta) {
  // SU2's CSV volume output is its ASCII restart (restart.csv): the solved fields, with the physical temperature and
  // pressure recovered in a periodic run; otherwise the temperature from the enthalpy, h = cp·(T − 298.15 K) (SU2's
  // STD_REF_TEMP for a constant-density fluid)
  const vol = withT(readCsv(path.join(dir, 'restart.csv'))), hist = readCsv(path.join(dir, 'history.csv'));
  const c = (t, n) => t.names.indexOf(n), periodic = meta.kind === 'cell';
  const Tname = periodic ? 'Recovered_Temperature' : 'T', Pname = periodic ? 'Recovered_Pressure' : 'Pressure';
  const X = c(vol, 'x'), Ux = c(vol, 'Velocity_x'), T = c(vol, Tname), Pc = c(vol, Pname);
  // the bulk (flow-weighted) temperature and the mean pressure across the strip at x (m), from the nodes in a thin band
  const band = (x, w = 0.15e-3) => vol.rows.filter((r) => Math.abs(r[X] - x) < w);
  const bulkT = (x) => { const b = band(x); let s = 0, m = 0; for (const r of b) { s += r[Ux] * r[T]; m += r[Ux]; } return s / m; };
  const meanP = (x) => { const b = band(x); return b.reduce((s, r) => s + r[Pc], 0) / b.length; };
  // the pins' mean wall temperature: the volume nodes on each pin's circle, each weighted by the arc it stands for (the
  // surface file's recovered temperature isn't filled at walls, so it isn't used)
  const vx = c(vol, 'x'), vy = c(vol, 'y'), r = meta.D / 2 * 1e-3;
  const wallT = meta.pins.map((q) => {
    const on = vol.rows.filter((row) => Math.abs(Math.hypot(row[vx] - q.x * 1e-3, row[vy] - q.y * 1e-3) - r) < r * 0.01)
      .map((row) => [Math.atan2(row[vy] - q.y * 1e-3, row[vx] - q.x * 1e-3), row[T]]).sort((a, b) => a[0] - b[0]);
    let s = 0, w = 0;
    on.forEach(([, t], i) => { const prev = on[(i - 1 + on.length) % on.length][0], next = on[(i + 1) % on.length][0], arc = ((next - prev + 4 * Math.PI) % (2 * Math.PI)) / 2; s += t * arc; w += arc; });
    return s / w;
  });
  const x0 = periodic ? 0.02e-3 : meta.up * meta.SL * 1e-3 * 0.5, Tb0 = bulkT(x0), dT = meta.Qpin / (meta.mdot * AIR.cp);
  const pins = meta.pins.map((q, i) => {
    const Tb = Tb0 + (i + 0.5) * dT, Nu = (meta.q * meta.D * 1e-3) / (AIR.k * (wallT[i] - Tb));
    const dp = periodic ? null : meanP((q.x - meta.SL / 2) * 1e-3) - meanP((q.x + meta.SL / 2) * 1e-3);
    return { row: q.row + 1, x: q.x, Tw: wallT[i], Tb, Nu, dp };
  });
  const last = hist.rows[hist.rows.length - 1], hc = (n) => last[c(hist, n)];
  const out = { pins, Tb0, iterations: hist.rows.length, rmsP: hc('rms[P]') };
  if (periodic) { out.dpCell = hc('SWDeltaP'); out.dpRow = out.dpCell / meta.pins.length; out.mdot = hc('SWMassflow'); }
  return out;
}

// A time-accurate run's means from step `from` on: the pressure drop per row from the history (every step), each pin's
// wall temperature and the inflow's bulk temperature from the CSV snapshots (each step's own; the step-before copies
// dual time stepping writes for its restart are skipped), so Nu on the mean temperature difference.
export function pinResultsUnsteady(dir, meta, from) {
  const hist = readCsv(path.join(dir, 'history.csv')), c = (t, n) => t.names.indexOf(n), every = meta.unsteady.every;
  const steps = hist.rows.filter((r) => r[c(hist, 'Time_Iter')] >= from), dp = steps.reduce((a, r) => a + r[c(hist, 'SWDeltaP')], 0) / steps.length;
  // the mass flow the run actually carried (held or not): the bulk temperature's rise and the Reynolds number follow it
  const m = steps.map((r) => Math.abs(r[c(hist, 'SWMassflow')])), mdot = m.reduce((a, b) => a + b, 0) / m.length;
  const mdotSd = Math.sqrt(m.reduce((a, b) => a + (b - mdot) ** 2, 0) / m.length);
  const snaps = fs.readdirSync(dir).map((f) => /^restart_(\d+)\.csv$/.exec(f)).filter((m) => m && +m[1] >= from && +m[1] % every === 0).map((m) => m[0]);
  const r = meta.D / 2 * 1e-3, sumW = meta.pins.map(() => [0, 0]);
  let uT = 0, u = 0, n = 0;
  for (const f of snaps) {
    const v = readCsv(path.join(dir, f)), X = c(v, 'x'), Y = c(v, 'y'), Ux = c(v, 'Velocity_x'), T = c(v, 'Recovered_Temperature');
    for (const row of v.rows) {
      if (Math.abs(row[X] - 0.02e-3) < 0.15e-3) { uT += row[Ux] * row[T]; u += row[Ux]; }
      meta.pins.forEach((q, i) => { if (Math.abs(Math.hypot(row[X] - q.x * 1e-3, row[Y] - q.y * 1e-3) - r) < r * 0.01) { sumW[i][0] += row[T]; sumW[i][1]++; } });
    }
    n++;
  }
  const Tb0 = uT / u, dT = meta.Qpin / (mdot * AIR.cp);
  const pins = meta.pins.map((q, i) => { const Tw = sumW[i][0] / sumW[i][1], Tb = Tb0 + (i + 0.5) * dT; return { row: q.row + 1, Tw, Tb, Nu: (meta.q * meta.D * 1e-3) / (AIR.k * (Tw - Tb)) }; });
  const series = hist.rows.map((row) => [row[c(hist, 'Time_Iter')], row[c(hist, 'SWDeltaP')]]);
  // Re and the velocity head on the narrowest gap at the mean mass flow
  const Re = (meta.Re * mdot) / meta.mdot, Vmax = (meta.Vmax * mdot) / meta.mdot;
  return { pins, dpRow: dp / meta.pins.length, Re, Vmax, mdot, mdotSd, snapshots: n, steps: steps.length, series };
}
