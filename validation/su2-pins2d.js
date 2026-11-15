// 2D pin banks by SU2 (server/su2/pins2d.js): does a periodic cell stand in for the developed rows of a real bank, and
// how do both compare with the correlations the solver uses (src/engine/thermal/correlations.js: Žukauskas's Nu with
// his row factors, Gaddis & Gnielinski's friction), with Khan et al.'s friction (the solver's before) for comparison.
// Steady, laminar, air, every pin at the same heat flux; the cell's two pins (staggered) are equivalent in the infinite
// lattice, so their spread is the cell's numerical error.
//
// `node validation/su2-pins2d.js [Re] [staggered|inline] [fine]` (needs the analysis/su2 image; 1 core)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIR, pinCase, pinResults, runPins } from '../server/su2/pins2d.js';
import { nuZukauskas, pinF, pinFKhan, rowFactor } from '../src/engine/thermal/correlations.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [ReArg = '100', arr = 'staggered', fineArg = '1'] = process.argv.slice(2);
const Re = +ReArg, type = arr === 'inline' ? 'pin-inline' : 'pin-staggered', fine = +fineArg;

async function run(kind) {
  const { files, meta } = pinCase(kind, { Re, type, fine });
  const dir = path.join(root, 'cfd/runs', `su2-${kind}-${arr}-Re${Re}-f${fine}`);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  const r = await runPins(dir, 1);
  if (!r.ok) throw new Error(`${kind} failed:\n${r.log}`);
  const cells = +/NELEM= (\d+)/.exec(fs.readFileSync(path.join(dir, 'mesh.su2'), 'utf8'))[1];
  return { meta, cells, seconds: Math.round(r.ms / 1000), ...pinResults(dir, meta) };
}

const cell = await run('cell'), bank = await run('bank');
const g = { type, D: cell.meta.D * 1e-3, ST: cell.meta.ST * 1e-3, SL: cell.meta.SL * 1e-3, NL: 1 }, Pr = (AIR.mu * AIR.cp) / AIR.k;
const q = 0.5 * AIR.rho * cell.meta.Vmax ** 2;
const nuZ = nuZukauskas(g, Re, Pr, Pr), fKhan = pinFKhan(g, Re), fGG = pinF({ ...g, NL: 10 }, Re); // many rows

const cellNu = cell.pins.reduce((s, p) => s + p.Nu, 0) / cell.pins.length;
console.log(`## ${arr} pins, D ${cell.meta.D} mm, SL = ST = ${cell.meta.SL / cell.meta.D}·D, Re_D ${Re} (on the narrowest gap's velocity), air\n`);
console.log(`Cell: ${cell.cells} cells, ${cell.seconds} s; bank: ${bank.cells} cells, ${bank.seconds} s (1 core).\n`);
console.log('| Row | Nu, bank | Nu / cell | Žukauskas × his row factor | Δp per row, bank (Pa) | / cell |\n|---|---|---|---|---|---|');
for (const p of bank.pins) console.log(`| ${p.row} | ${p.Nu.toFixed(3)} | ${(p.Nu / cellNu).toFixed(3)} | ${(nuZ * rowFactor(type, p.row - 1)).toFixed(3)} | ${p.dp.toFixed(5)} | ${(p.dp / cell.dpRow).toFixed(3)} |`);
console.log(`| cell | ${cellNu.toFixed(3)} (pins ${cell.pins.map((p) => p.Nu.toFixed(3)).join(', ')}) | 1 | ${nuZ.toFixed(3)} (developed) | ${cell.dpRow.toFixed(5)} | 1 |`);
console.log(`\nDeveloped rows against the correlations: Nu ${(cellNu / nuZ - 1) * 100 >= 0 ? '+' : ''}${((cellNu / nuZ - 1) * 100).toFixed(1)}% on Žukauskas; Δp per row ${cell.dpRow.toFixed(5)} Pa against Khan ${(fKhan * q).toFixed(5)} (${((cell.dpRow / (fKhan * q) - 1) * 100).toFixed(0)}%) and Gaddis–Gnielinski ${(fGG * q).toFixed(5)} (${((cell.dpRow / (fGG * q) - 1) * 100).toFixed(0)}%).`);
