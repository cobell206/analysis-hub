// Tier 2 against Tier 1 for a liquid: a water-cooled copper cold plate (50 plate fins 5 × 0.5 mm, 1.5 mm gaps, base
// 100 × 100 × 3 mm, water at 25 °C and 2 L/min, 300 W over the base), one channel in OpenFOAM against the solver.
// Needs Docker. `node validation/cfd-liquid.js [base|fine|both]`
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfdChannel, compareRows, runDir, tier1Channel } from '../server/cfd/compare.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';
import { solveHeatSink } from '../src/engine/thermal/index.js';
import { evenlyHeated } from '../server/cfd/compare.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const coldPlate = () => applyChanges(completeDesign(), [
  { path: 'base.t', value: 3 }, { path: 'material', value: 'cu110' },
  { path: 'fin.H', value: 5 }, { path: 'fin.t', value: 0.5 }, { path: 'fin.N', value: 50 },
  { path: 'coolant.fluid', value: 'water' }, { path: 'coolant.spec', value: 'flow' }, { path: 'coolant.Q', value: 2 },
  { path: 'sources.0.P', value: 300 },
]);

if (import.meta.url === `file://${process.argv[1]}`) {
  const d = coldPlate(), s = solveHeatSink(evenlyHeated(d)).summary;
  console.log(`Solver: Re ${s.Re.toFixed(0)}, ${s.regime}, wall blend β ${s.beta?.toFixed(2)}, band ${s.band ? `${s.band.lo.toFixed(4)}–${s.band.hi.toFixed(4)} K/W (${s.band.what})` : '—'}`);
  const t1 = tier1Channel(d), runs = [];
  for (const m of (process.argv[2] || 'both') === 'both' ? ['base', 'fine'] : [process.argv[2]]) {
    const r = await cfdChannel(d, m, runDir(root, `liquid-${m}`));
    console.log(`CFD ${m}: ${r.cells.toLocaleString()} cells, U_ch ${r.Uch.toFixed(4)} m/s, ${r.minutes.toFixed(1)} min, energy balance ${(r.balance * 100).toFixed(2)}%, drift ${(r.drift * 100).toFixed(3)}%`);
    runs.push(r);
  }
  const tables = runs.map((r) => compareRows(t1, r));
  console.log(`\n| Quantity | Solver | ${runs.map((r) => `CFD, ${(r.cells / 1000).toFixed(0)}k cells`).join(' | ')} | Solver vs CFD |`);
  console.log(`|---|---|${runs.map(() => '---|').join('')}---|`);
  tables[0].forEach((row, i) => console.log(`| ${row.label} (${row.unit}) | ${row.tier1.toFixed(3)} | ${tables.map((t) => t[i].cfd.toFixed(3)).join(' | ')} | ${(tables.at(-1)[i].diff * 100).toFixed(1)}% |`));
}
