// Tier 1 against Tier 2 on one design's channel: the design heated evenly over its base (same power, no interface),
// so one channel of it stands for the whole sink, solved by both. The check is of the channel physics (h along the
// flow, the fins, the pressure drop), not of spreading under a small source, which the channel cell can't hold.
import path from 'node:path';
import { channelCase } from './channel.js';
import { readMonitors, runCase, writeCase } from './run.js';
import { solveHeatSink } from '../../src/engine/thermal/index.js';
import { totalPower } from '../../src/lib/thermal/design.js';

// The settings that give the fixed-iteration answer soonest, robustly (docs/openfoam-speed.md): SIMPLE with the
// stock relaxation, stopping when every region meets its residualControl (our branch analysis/residual-control,
// cfd/openfoam), on 4 processes (the M5's performance cores). Not SIMPLEC: our implementation leaves a residual floor
// on the multi-channel mesh. On plain develop residualControl is ignored and the run goes to endTime.
export const FAST = { residual: { U: 1e-5, p_rgh: 1e-5, h: 1e-6, hSolid: 1e-6 }, procs: 4, endTime: 1000 };
export const fastTune = () => FAST;

export function evenlyHeated(design) {
  const d = JSON.parse(JSON.stringify(design));
  d.sources = [{ id: 1, name: 'Heater', x: d.base.L / 2, y: d.base.W / 2, l: d.base.L, w: d.base.W, P: totalPower(design) }];
  d.tim = 0; d.load = { ...d.load, kind: 'steady' };
  return d;
}

// Why a design can't be checked this way, or null.
export function cfdUnsupported(d) {
  if (d.fin.type !== 'plate') return 'The CFD check covers plate fins so far (pins and strips need snappyHexMesh).';
  // an open sink: its duct around it, the flow only (server/cfd/ductCheck.js)
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') return 'Set the flow by velocity or volume for the CFD check.';
  return null;
}

// the solver on the design heated evenly over its base (what the CFD check compares against)
export const tier1Solve = (design) => solveHeatSink(evenlyHeated(design));

export function tier1Channel(design, res = tier1Solve(design)) {
  const s = res.summary, m = res.mesh, T = res.steady;
  const nx = m.xb.length - 1, ny = m.yb.length - 1;
  let sum = 0, area = 0, max = -Infinity;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]), v = T.base[j * nx + i]; sum += v * a; area += a; max = Math.max(max, v); }
  // the middle fin's tip and root at mid-length, and its tip at the outlet
  const f = m.fins[Math.floor(m.fins.length / 2)], nzf = m.zf.length - 1, ixm = Math.floor((f.ix0 + f.ix1) / 2), at = (ix, k) => T.fin[f.off + (ix - f.ix0) * nzf + k];
  return { Tbottom: sum / area, TbottomMax: max, Tout: s.Tout, dp: s.dpParts.core, finTipMid: at(ixm, nzf - 1), finRootMid: at(ixm, 0), finTipEnd: at(f.ix1 - 1, nzf - 1), Tin: s.Tin, ms: res.stats.msSteady, Re: s.Re, regime: s.regime, h: s.h };
}

const last = (rows) => rows?.[rows.length - 1];
// a monitor's change over its last 200 iterations (20 samples), relative to its rise above the inlet
const drift = (rows, Tin) => { if (!rows || rows.length < 25) return NaN; const a = rows[rows.length - 21], b = last(rows); return Math.abs(b[1] - a[1]) / Math.abs(b[1] - Tin); };

// Runs the channel case for a design in dir; onProgress({ stage, iteration, of }). Resolves with the CFD numbers.
export async function cfdChannel(design, mesh, dir, onProgress) {
  const d = evenlyHeated(design), { files, meta } = channelCase(d, mesh, fastTune()), endTime = +/endTime (\d+)/.exec(files['system/controlDict'])[1];
  writeCase(dir, files);
  const run = await runCase(dir, {
    onLine: (l) => {
      const st = /^Running (\w+)/.exec(l);
      if (st) onProgress?.({ stage: st[1], iteration: 0, of: endTime });
    },
    onIteration: (i) => onProgress?.({ stage: 'chtMultiRegionSimpleFoam', iteration: i, of: endTime }),
  });
  if (!run.ok) throw Object.assign(new Error(`OpenFOAM failed: ${(run.log || run.out).split('\n').filter((x) => /FATAL|Error/i.test(x)).slice(0, 3).join(' ') || 'see its log'}`), { log: run.log });
  const m = readMonitors(dir), K = 273.15, find = (re) => Object.entries(m).find(([k]) => re.test(k))?.[1];
  const bottom = find(/baseBottom\//), bottomMax = find(/baseBottomMax/), outT = find(/outletT/), flow = find(/outletFlow/), pin = find(/inletP/), pout = find(/outletP\//), probes = find(/finProbes/);
  const TinK = meta.Tin + K;
  return {
    mesh, cells: meta.cells, minutes: run.ms / 60000, Uch: meta.Uch,
    Tbottom: last(bottom)[1] - K, TbottomMax: last(bottomMax)[1] - K, Tout: last(outT)[1] - K,
    dp: last(pin)[1] - last(pout)[1], finTipMid: last(probes)[1] - K, finRootMid: last(probes)[2] - K, finTipEnd: last(probes)[3] - K,
    balance: (last(flow)[1] * meta.props.cp * (last(outT)[1] - TinK)) / meta.heatIn - 1,
    drift: Math.max(drift(bottom, TinK), drift(outT, TinK)),
  };
}

export const ROWS = [
  ['Base underside, mean rise', 'Tbottom', true], ['Base underside, hottest rise', 'TbottomMax', true], ['Coolant rise', 'Tout', true],
  ['Fin tip rise, mid-length', 'finTipMid', true], ['Fin root rise, mid-length', 'finRootMid', true], ['Fin tip rise, outlet end', 'finTipEnd', true],
  ['Pressure drop along the channel', 'dp', false],
];
// [{ label, unit, tier1, cfd, diff }] (rises above the inlet in °C; pressure in Pa)
export function compareRows(t1, cfd) {
  return ROWS.map(([label, k, rise]) => {
    const a = rise ? t1[k] - t1.Tin : t1[k], b = rise ? cfd[k] - t1.Tin : cfd[k];
    return { label, unit: rise ? '°C' : 'Pa', tier1: a, cfd: b, diff: a / b - 1 };
  });
}
export const runDir = (root, name) => path.join(root, 'cfd', 'runs', name);
