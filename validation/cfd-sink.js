// Tier 2 against Tier 1 with the real heat source: the default plate-fin sink with its 30 × 30 mm, 60 W source in the
// middle (no interface, so both see the same base), half of it in OpenFOAM (server/cfd/halfsink.js) against the
// solver. Checks spreading under the source, which the channel case can't. Needs Docker.
// `node validation/cfd-sink.js [base|fine|both]`
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sinkCase } from '../server/cfd/halfsink.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { solveSteady } from '../src/engine/thermal/index.js';
import { MATERIALS } from '../src/lib/thermal/design.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), K = 273.15;
export const sinkDesign = () => { const d = completeDesign(); d.tim = 0; d.load.kind = 'steady'; return d; };

// the solver's source surface (hottest and mean), base underside mean away from it, coolant out, core pressure drop
export function tier1Sink(d, res) {
  const st = solveSteady({ ...d, solver: { res } }), { mesh, net, T } = st, k = MATERIALS[d.material].k, s = mesh.sources[0];
  const q = s.P / ((s.x1 - s.x0) * (s.y1 - s.y0) * 1e-6), rise = (q * net.dzb0) / 2 / k;
  let hi = -Infinity, sum = 0, w = 0;
  for (const [node, share] of net.srcCells[0]) { hi = Math.max(hi, T[node] + rise); sum += (T[node] + rise) * share; w += share; }
  let fl = net.nB + net.nF, out = 0, m = 0;
  mesh.lanes.forEach((ln, l) => { out += st.flow.laneM[l] * T[fl + ln.off + mesh.nx - 1]; m += st.flow.laneM[l]; });
  return { heaterMax: hi, heaterMean: sum / w, Tout: out / m, dp: st.flow.parts.core, Tin: d.coolant.Tin, ms: st.stats.ms, unknowns: net.n };
}

export async function cfdSink(d, mesh) {
  const { files, meta } = sinkCase(d, mesh), dir = path.join(root, 'cfd', 'runs', `sink-${mesh}`);
  writeCase(dir, files);
  process.stdout.write(`CFD ${mesh}: ${meta.cells.toLocaleString()} cells (${meta.half ? 'half' : 'whole'} sink) … `);
  const run = await runCase(dir);
  if (!run.ok) { console.log('FAILED\n', run.out.slice(-2500)); throw new Error('CFD failed'); }
  const m = readMonitors(dir), find = (re) => Object.entries(m).find(([k2]) => re.test(k2))?.[1], last = (r) => r[r.length - 1];
  const hMax = find(/heaterMax/), hMean = find(/heaterMean/), outT = find(/outletT/), flow = find(/outletFlow/), pin = find(/inletP/), pout = find(/outletP\//);
  const drift = (r) => Math.abs(last(r)[1] - r[r.length - 21][1]) / (last(r)[1] - meta.Tin - K);
  const r = { mesh, cells: meta.cells, minutes: run.ms / 60000, heaterMax: last(hMax)[1] - K, heaterMean: last(hMean)[1] - K, Tout: last(outT)[1] - K, dp: last(pin)[1] - last(pout)[1],
    balance: (last(flow)[1] * meta.props.cp * (last(outT)[1] - meta.Tin - K)) / meta.P - 1, drift: Math.max(drift(hMax), drift(outT)) };
  console.log(`${r.minutes.toFixed(1)} min, energy balance ${(r.balance * 100).toFixed(2)}%, drift ${(r.drift * 100).toFixed(3)}%`);
  return r;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const d = sinkDesign(), which = process.argv[2] || 'base', runs = [];
  const t1 = tier1Sink(d, 'normal'), t1f = tier1Sink(d, 'fine');
  for (const mesh of which === 'both' ? ['base', 'fine'] : [which]) runs.push(await cfdSink(d, mesh));
  const rows = [['Source surface, hottest rise', 'heaterMax', true], ['Source surface, mean rise', 'heaterMean', true], ['Coolant rise', 'Tout', true], ['Pressure drop along the channels (Pa)', 'dp', false]];
  const v = (o, k2, rise) => (rise ? o[k2] - d.coolant.Tin : o[k2]);
  console.log(`\n| Quantity | Solver (normal, ${t1.unknowns.toLocaleString()} unknowns) | Solver (fine) | ${runs.map((r) => `CFD ${r.mesh} (${(r.cells / 1000).toFixed(0)}k cells)`).join(' | ')} | Solver (normal) vs CFD |`);
  console.log(`|---|---|---|${runs.map(() => '---|').join('')}---|`);
  for (const [label, k2, rise] of rows) console.log(`| ${label}${rise ? ' (°C)' : ''} | ${v(t1, k2, rise).toFixed(2)} | ${v(t1f, k2, rise).toFixed(2)} | ${runs.map((r) => v(r, k2, rise).toFixed(2)).join(' | ')} | ${((v(t1, k2, rise) / v(runs.at(-1), k2, rise) - 1) * 100).toFixed(1)}% |`);
  console.log(`\nSolver: ${t1.ms.toFixed(0)} ms (normal), ${t1f.ms.toFixed(0)} ms (fine).`);
}
