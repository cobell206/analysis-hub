// Tier 2 against Tier 1 (docs/validation.md, "CFD"): one channel of the default plate-fin sink, heated evenly over its
// base, solved by OpenFOAM (server/cfd) on two meshes, and by our solver on the same sink. Needs Docker.
// `node validation/cfd-channel.js [fine|base|both]`
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfdChannel, compareRows, runDir, tier1Channel } from '../server/cfd/compare.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const channelDesign = (patch = {}) => {
  const d = completeDesign();
  if (patch.U) d.coolant.U = patch.U;
  if (patch.N) d.fin.N = patch.N;
  return d;
};
export async function runCfd(mesh, patch = {}, name = `channel-${mesh}`) {
  const r = await cfdChannel(channelDesign(patch), mesh, runDir(root, name));
  console.log(`CFD ${mesh}: ${r.cells.toLocaleString()} cells, U_ch ${r.Uch.toFixed(3)} m/s, ${r.minutes.toFixed(1)} min`);
  return r;
}
export const tier1 = (patch = {}) => tier1Channel(channelDesign(patch));

if (import.meta.url === `file://${process.argv[1]}`) {
  const which = process.argv[2] || 'both', t1 = tier1(), runs = [];
  for (const w of which === 'both' ? ['base', 'fine'] : [which]) runs.push(await runCfd(w));
  const tables = runs.map((r) => compareRows(t1, r));
  console.log(`\n| Quantity | Tier 1 (ours) | ${runs.map((r) => `CFD, ${r.mesh} mesh (${(r.cells / 1000).toFixed(0)}k cells)`).join(' | ')} | Tier 1 vs CFD${runs.length > 1 ? ' (finer mesh)' : ''} |`);
  console.log(`|---|---|${runs.map(() => '---|').join('')}---|`);
  tables[0].forEach((row, i) => console.log(`| ${row.label} (${row.unit}) | ${row.tier1.toFixed(2)} | ${tables.map((t) => t[i].cfd.toFixed(2)).join(' | ')} | ${(tables.at(-1)[i].diff * 100).toFixed(1)}% |`));
  console.log(`\nTier 1: ${t1.ms.toFixed(0)} ms. ${runs.map((r) => `CFD ${r.mesh}: ${r.minutes.toFixed(1)} min, energy balance ${(r.balance * 100).toFixed(2)}%, last-200-iteration drift ${(r.drift * 100).toFixed(3)}%`).join('; ')}`);
}
