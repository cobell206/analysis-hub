// A pin bank's friction and Nu from the 2D periodic cell (server/su2/pins2d.js; steady, laminar, air) across pitches
// and Reynolds numbers, against the solver's correlations (Gaddis & Gnielinski's ξ, Žukauskas's Nu) and Khan et al.'s
// fit (the solver's friction before; docs/pins.md). Each point is kept in cfd/runs/calibrate/su2-pins-cell.json, so
// the comparison (and test/validation.test.js) reruns without SU2.
//
// `node validation/su2-pins-friction.js [staggered|inline] [a@Re …]`, e.g. `staggered 2.5@100 3@100` (S_L = S_T =
// a·D, D 4 mm; 1 core, about a minute a point; needs the analysis/su2 image). With no points: print the stored ones.
// CFL=… sets SU2's CFL number (500 by default). Staggered cells need a > 2 (two rows in one transverse period, each pin clear of the periodic boundary).
// Where the wakes shed (Re_D above ~150), a time-accurate run: `a@Re~dp`, the pressure drop over the cell held at dp
// (Pa) and the flow left to find its Re (holding the mass flow instead makes SU2's controller pulse it), 100 steps a
// shedding period (Strouhal 0.2 at the nominal Re), 4000 steps averaged from 1500: about six hours on 1 core.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIR, pinCase, pinResults, pinResultsUnsteady, runPins } from '../server/su2/pins2d.js';
import { nuZukauskas, pinF, pinFKhan } from '../src/engine/thermal/correlations.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = path.join(root, 'cfd/runs/calibrate/su2-pins-cell.json');
const [arr = 'staggered', ...list] = process.argv.slice(2), type = arr === 'inline' ? 'pin-inline' : 'pin-staggered';
const done = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : {};

for (const item of list) {
  const [a, rest] = item.split('@'), [Re, dpCell] = rest.split('~').map(Number), D = 4, A = +a;
  const Vmax = (Re * AIR.mu) / (AIR.rho * D * 1e-3), dt = D * 1e-3 / (0.2 * Vmax) / 100, steps = 4000, from = 1500;
  // the controller's first drop from Gaddis & Gnielinski's ξ (the cell holds one row in line, two staggered)
  const dp0 = pinF({ type, D: 1, ST: A, SL: A }, Re) * 0.5 * AIR.rho * Vmax ** 2 * (type === 'pin-inline' ? 1 : 2);
  const { files, meta } = pinCase('cell', { Re, type, fine: 1, ST: A * D, SL: A * D, dp0, ...(process.env.CFL ? { cfl: +process.env.CFL } : {}), ...(dpCell ? { dpCell, unsteady: { dt, steps, inner: 20, every: 25 } } : {}) });
  const dir = path.join(root, 'cfd/runs', `su2-pitch-${type}-a${A}-Re${Re}${dpCell ? `-dp${dpCell}` : ''}`);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  const r = await runPins(dir, 1);
  if (!r.ok) { console.log(`${type} a ${A} Re ${Re}: failed\n${r.log.slice(-600)}`); continue; }
  const nu = (res) => ({ Nu: +(res.pins.reduce((s, p) => s + p.Nu, 0) / res.pins.length).toFixed(3), pins: res.pins.map((p) => +p.Nu.toFixed(3)) });
  if (dpCell) {
    const res = pinResultsUnsteady(dir, meta, from), q = 0.5 * AIR.rho * res.Vmax ** 2;
    done[`${type}-a${A}-Re${Re}-unsteady`] = {
      type, a: A, Re: +res.Re.toFixed(0), unsteady: { dpCell, steps, from, dt }, seconds: Math.round(r.ms / 1000), xi: +(res.dpRow / q).toFixed(4), ...nu(res),
      massflowSd: +(res.mdotSd / res.mdot).toFixed(4),
    };
  } else {
    const res = pinResults(dir, meta), q = 0.5 * AIR.rho * meta.Vmax ** 2;
    done[`${type}-a${A}-Re${Re}`] = {
      type, a: A, Re, seconds: Math.round(r.ms / 1000), xi: +(res.dpRow / q).toFixed(4), ...nu(res),
      massflowError: +(Math.abs(res.mdot) / meta.mdot - 1).toExponential(1), rmsP: +res.rmsP.toFixed(2),
      // a steady run that stalls (the in-line cell from Re_D ~100: the flow is likely unsteady) is kept but marked
      ...(res.rmsP > -9 ? { provisional: `did not settle (rms[P] ${res.rmsP.toFixed(1)} after ${res.iterations} iterations): the flow likely unsteady` } : {}),
    };
  }
  fs.writeFileSync(store, JSON.stringify(done, null, 1));
}

const Pr = (AIR.mu * AIR.cp) / AIR.k, pct = (x, ref) => `${x / ref - 1 >= 0 ? '+' : ''}${((x / ref - 1) * 100).toFixed(0)}%`;
console.log('| bank | a = b | Re_D | ξ, cell | Gaddis–Gnielinski | Khan et al. | Nu, cell | Žukauskas |\n|---|---|---|---|---|---|---|---|');
for (const p of Object.values(done)) {
  const g = { type: p.type, D: 1, ST: p.a, SL: p.a, NL: 10 }, gg = pinF(g, p.Re), kh = pinFKhan(g, p.Re), z = nuZukauskas(g, p.Re, Pr, Pr);
  console.log(`| ${p.type === 'pin-inline' ? 'in-line' : 'staggered'} | ${p.a} | ${p.Re}${p.provisional ? ' (provisional)' : p.unsteady ? ' (time-accurate)' : ''} | ${p.xi.toFixed(3)} | ${gg.toFixed(3)} (cell ${pct(p.xi, gg)}) | ${kh.toFixed(3)} (cell ${pct(p.xi, kh)}) | ${p.Nu.toFixed(2)} | ${z.toFixed(2)} (cell ${pct(p.Nu, z)}) |`);
}
