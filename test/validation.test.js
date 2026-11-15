// Validation against published results (docs/validation.md). `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { teertstraTable } from '../validation/teertstra.js';

test('E1, Teertstra et al.: within ±4% of their channel model over all of U_a 2–8 m/s (calibrated, smooth inlet)', () => {
  // their model is within 6% of their measurements; ours runs high by a known, growing bias (docs/validation.md)
  for (const r of teertstraTable('coarse')) {
    assert.ok(Math.abs(r.dev) <= 0.04, `U_a ${r.Ua} m/s: Nu_b ${r.fins.toFixed(3)} vs ${r.model.toFixed(3)} (${(r.dev * 100).toFixed(1)}%)`);
  }
});

// The calibration (docs/calibration.md): the fully developed limit for a heat sink channel, and the solver against
// the CFD runs not used to fit it. The CFD numbers are fixed results of our OpenFOAM runs (docs/validation.md).
import { ductNu } from '../tools/ductNu.js';
import { nuFdSink, conjugatePhiFd, nuLeveque, nuZukauskas, pinF, pinFKhan, pinNuDefault, tipLeak } from '../src/engine/thermal/correlations.js';
import { coldPlate } from '../validation/cfd-liquid.js';
import { solveSteady } from '../src/engine/thermal/index.js';
import { evenlyHeated } from '../server/cfd/compare.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';

test('the duct solver reproduces Shah & London (four walls), and the solver\'s three-wall table', () => {
  const four = ductNu(0.25, undefined, 32);
  assert.ok(Math.abs(four.nuT / 4.435 - 1) < 0.01 && Math.abs(four.nuH / 5.333 - 1) < 0.01, `four walls at ε 0.25: ${four.nuT}, ${four.nuH}`);
  const sink = ductNu(0.2, { left: true, right: true, bottom: true, top: false }, 32);
  assert.ok(Math.abs(sink.nuT / nuFdSink(0.2, 'T') - 1) < 0.01 && Math.abs(sink.nuH / nuFdSink(0.2, 'H') - 1) < 0.01, `three walls at r 0.2: ${sink.nuT} vs ${nuFdSink(0.2, 'T')}`);
});

test('calibrated: the water cold plate within 3% of its CFD run (held out of the fit, constant properties as CFD has them)', () => {
  const d = evenlyHeated(coldPlate()), st = solveSteady({ ...d, solver: { res: 'normal' } }, { constProps: d.coolant.Tin + 1 }), m = st.mesh;
  let s = 0, a = 0; for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) { const w = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]); s += st.T[j * m.nx + i] * w; a += w; }
  const r = s / a - d.coolant.Tin;
  assert.ok(Math.abs(r / 4.809 - 1) < 0.03, `cold plate: ${r.toFixed(3)} vs CFD 4.809`);
});

test('calibrated: the conjugate table matches the exact cross-section solve', async () => {
  const { conjugateFactor } = await import('../tools/ductConjugate.js');
  const g = { s: 2, H: 10, t: 1, tb: 4, kf: 0.6, ks: 300 }, exact = await conjugateFactor(g);
  assert.ok(Math.abs(conjugatePhiFd(0.2, exact.mH) - exact.phi) < 0.01, `φ_FD ${conjugatePhiFd(0.2, exact.mH)} vs ${exact.phi} at mH ${exact.mH}`);
});

test('calibrated: air channels within 2% of the CFD runs held out of the fit', () => {
  const rise = (d) => { const st = solveSteady({ ...d, solver: { res: 'normal' } }), m = st.mesh; let s = 0, a = 0; for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) { const w = (m.xb[i + 1] - m.xb[i]) * (m.yb[j + 1] - m.yb[j]); s += st.T[j * m.nx + i] * w; a += w; } return s / a - d.coolant.Tin; };
  const air = (p) => { const d = completeDesign(); Object.assign(d.coolant, p.coolant || {}); if (p.N) d.fin.N = p.N; return evenlyHeated(d); };
  for (const [label, d, cfd] of [['20 fins, 3 m/s', air({}), 15.13], ['20 fins, 1.5 m/s', air({ coolant: { U: 1.5 } }), 20.09], ['30 fins, 3 m/s', air({ N: 30 }), 8.99], ['24 fins, 3 m/s', air({ N: 24 }), 12.04]]) {
    const r = rise(d);
    assert.ok(Math.abs(r / cfd - 1) < 0.02, `${label}: ${r.toFixed(2)} vs CFD ${cfd}`);
  }
});

// Open sinks (docs/bypass.md): the bypass split against the wind tunnel measurements, each open duct's thermal
// resistance as a difference from the same sink shrouded at the same speed (which takes out what the setup adds, such
// as the heater's spreading); and the shrouded sink's pressure drop against duct CFD and the measured taps.
import { CFD_SHROUDED, DATA as BYPASS_DATA, bypassDesign, solveBypass } from '../validation/bypass.js';

// (C_w 0.3 with the outside's heat: rms 0.028 and 0.029 K/W, −0.055 … +0.063; the data are to ±0.005 K/W)
test('open sinks: Rth less the tightest duct\'s within 0.09 K/W of the measured difference at every point, rms under 0.035 (Butterbaugh & Kang 40, Hossain 15)', () => {
  for (const src of ['Butterbaugh & Kang', 'Hossain']) {
    const sets = BYPASS_DATA.filter((r) => r[0] === src), [ref, ...open] = sets; // each study's tightest duct first
    const base = Object.fromEntries(ref[3].map(([Vd, Rth]) => [Vd, { meas: Rth, solver: solveBypass(ref[1], ref[2], Vd).RthEdge }]));
    const errs = [];
    for (const [, sink, duct, pts] of open) for (const [Vd, Rth] of pts) {
      const e = (solveBypass(sink, duct, Vd).RthEdge - base[Vd].solver) - (Rth - base[Vd].meas);
      errs.push(e);
      assert.ok(Math.abs(e) < 0.09, `${src} ${duct.join('×')} at ${Vd} m/s: ${e.toFixed(3)} K/W`);
    }
    const rms = Math.sqrt(errs.reduce((a, b) => a + b * b, 0) / errs.length);
    assert.ok(rms < 0.035, `${src}: rms ${rms.toFixed(3)} K/W`);
  }
});

// Against the open-sink duct CFD (validation/cfd-duct.js; its results kept in cfd/runs/calibrate/duct-<bk|h06>-base.json):
// the share of the duct's air through the fins at mid-length, and the drop once the streams have mixed (the CFD's drag
// on the fins over the duct's area; six of Butterbaugh & Kang's points, all twenty of Hossain's). C_w 0.3 is the
// CFD's own (mean +1.8% and +0.4%); the worst, −22% and −17%, are the widest ducts at 1 m/s, which want 0.5.
test('open sinks: the share through the fins within 25% of duct CFD at every point, rms under 10%, mean within 5% (Butterbaugh & Kang 40, Hossain 20); the mixed-out drop within 35%, rms under 20%', () => {
  for (const [src, file] of [['Butterbaugh & Kang', 'bk'], ['Hossain', 'h06']]) {
    const sink = BYPASS_DATA.find((r) => r[0] === src)[1];
    const runs = Object.values(JSON.parse(fs.readFileSync(new URL(`../cfd/runs/calibrate/duct-${file}-base.json`, import.meta.url), 'utf8')));
    const share = [], mixed = [];
    for (const e of runs) {
      if (e.duct[0] <= sink.W && e.duct[1] <= sink.H) continue; // shrouded: all through the fins (its drops are tested below)
      const r = solveBypass(sink, e.duct, e.V), s = (1 - r.bypass) / e.cfd.share - 1, at = `${src} ${e.duct.join('×')} at ${e.V} m/s`;
      share.push(s);
      assert.ok(Math.abs(s) < 0.25, `${at}: through the fins ${((1 - r.bypass) * 100).toFixed(1)}% vs CFD ${(e.cfd.share * 100).toFixed(1)}%`);
      if (e.cfd.dpMixed) {
        const m = r.dp / e.cfd.dpMixed - 1;
        mixed.push(m);
        assert.ok(Math.abs(m) < 0.35, `${at}: mixed out ${r.dp.toFixed(2)} vs CFD ${e.cfd.dpMixed} Pa`);
      }
    }
    const rms = (v) => Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length), mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
    assert.ok(rms(share) < 0.1 && Math.abs(mean(share)) < 0.05, `${src}: share mean ${(mean(share) * 100).toFixed(1)}%, rms ${(rms(share) * 100).toFixed(1)}% (${share.length})`);
    assert.ok(mixed.length >= 5 && rms(mixed) < 0.2, `${src}: mixed out rms ${(rms(mixed) * 100).toFixed(1)}% (${mixed.length})`);
  }
});

// An open sink's heat against duct CFD with isothermal fins (validation/bypass-heat.js; kept in
// cfd/runs/calibrate/duct-heat.json), the solver at the CFD's own split, relative to the shrouded sink at the same
// speed: with the outside's heat (bypassH) and the leakage over the tips (tipLeak), −2.7 … +2.1% at 15 points; without
// the leakage the tip ducts at 1 m/s fall 7–11% short (Hossain's duct open 38 mm over and beside 37%), and without the
// outside the side ducts 5–12% (docs/bypass.md).
test('open sinks: heat within 5% of duct CFD at its split with the leakage over the tips, relative to the shrouded sink, every settled point', async () => {
  const { heatRatios } = await import('../validation/bypass-heat.js');
  const stored = JSON.parse(fs.readFileSync(new URL('../cfd/runs/calibrate/duct-heat.json', import.meta.url), 'utf8'));
  const r = heatRatios(stored, { leak: true });
  assert.ok(r.length >= 10, `${r.length} points`);
  for (const p of r) assert.ok(Math.abs(p.ratio - 1) < 0.05, `${p.point}: CFD over the solver ${p.ratio.toFixed(3)}`);
});

// The leakage over the tips (tipLeak, the split plane by plane) against the duct CFD's share along the sink
// (cfd/runs/calibrate/duct-<bk|h06>-base.json, flow only): 40 points with a tip clearance, both studies, over 10–90% of
// the sink's length, each relative to the share at mid-length. Hossain's 101 mm sink within 0.044; Butterbaugh &
// Kang's ducts open over and beside it fall about 1.5× the CFD's (0.14 at worst, 97 × 78 at 1 m/s).
test('open sinks: the share along the sink under a tip clearance within 0.15 of duct CFD everywhere, rms under 0.05', () => {
  const worst = [];
  for (const [src, f] of [['Hossain', 'duct-h06-base.json'], ['Butterbaugh & Kang', 'duct-bk-base.json']]) {
    const runs = JSON.parse(fs.readFileSync(new URL(`../cfd/runs/calibrate/${f}`, import.meta.url), 'utf8'));
    for (const v of Object.values(runs)) {
      const row = BYPASS_DATA.find((r) => r[0] === src && r[2][0] === v.duct[0] && r[2][1] === v.duct[1]);
      if (!v.cfd?.along || !row || row[2][1] <= row[1].H + 0.5) continue;
      const d = bypassDesign(row[1], row[2], v.V), st = solveSteady({ ...d, load: { ...d.load, kind: 'steady' }, solver: { res: 'normal' } });
      const a = v.cfd.along.filter(([x]) => x > 0.1 * row[1].L && x < 0.9 * row[1].L), m = tipLeak(st.geo, st.flow.pr, st.flow.Qtotal, a.map(([x]) => x));
      const dev = Math.max(...a.map(([, s], i) => Math.abs(m[i] - s / v.cfd.share)));
      worst.push(dev);
      assert.ok(dev < 0.15, `${src} ${v.duct.join('×')} at ${v.V} m/s: ${dev.toFixed(3)}`);
    }
  }
  assert.ok(worst.length >= 40, `${worst.length} points`);
  const rms = Math.sqrt(worst.reduce((a, b) => a + b * b, 0) / worst.length);
  assert.ok(rms < 0.05, `rms ${rms.toFixed(3)}`);
});

// Pin banks against the 2D periodic cell (validation/su2-pins-friction.js; kept in cfd/runs/calibrate/su2-pins-cell.json):
// the steady points that settled, staggered S_L = S_T = 2.5–3·D at Re_D 50–150, in line 2–3·D at Re_D 20–50. The cell's
// ξ sits −25…+41% from Gaddis & Gnielinski's (the solver's) and 44–69% below Khan et al.'s fit (the solver's before).
// Nu: the solver's relation (pinNuDefault: Martin & Gnielinski in line, Žukauskas staggered) within 12% from Re_D 50,
// and the cell inside the spread (the two relations) give or take 10% everywhere; below Re_D 50 the in-line cell's Nu
// levels off (developed flow between the pin columns), which neither relation has (docs/pins.md). The time-accurate
// points (Re_D ~1000) are left out: there the two measured compilations agree within 5% and the 2D laminar cell,
// lacking the wakes' 3D turbulence, reads below both.
test('pin banks: the solver\'s friction within 45% of the 2D cell and closer than Khan et al.\'s fit; its Nu within 12% from Re_D 50, the cell inside the spread', () => {
  const cells = Object.values(JSON.parse(fs.readFileSync(new URL('../cfd/runs/calibrate/su2-pins-cell.json', import.meta.url), 'utf8'))).filter((p) => !p.provisional && !p.unsteady);
  assert.ok(cells.length >= 8 && cells.some((p) => p.type === 'pin-inline'), `${cells.length} points`);
  const Pr = 0.705;
  for (const p of cells) {
    const g = { type: p.type, D: 1, ST: p.a, SL: p.a, NL: 10 }, gg = pinF(g, p.Re), kh = pinFKhan(g, p.Re), at = `${p.type} a ${p.a}, Re ${p.Re}`;
    assert.ok(Math.abs(p.xi / gg - 1) < 0.45, `${at}: ξ cell ${p.xi} vs ${gg.toFixed(3)}`);
    assert.ok(Math.abs(Math.log(p.xi / gg)) < Math.abs(Math.log(p.xi / kh)), `${at}: Khan's fit ${kh.toFixed(3)} is closer`);
    const nu = { zukauskas: nuZukauskas(g, p.Re, Pr, Pr), leveque: nuLeveque(g, p.Re, Pr) }, own = nu[pinNuDefault(p.type)];
    if (p.Re >= 50) assert.ok(Math.abs(own / p.Nu - 1) < 0.12, `${at}: Nu ${own.toFixed(2)} vs cell ${p.Nu}`);
    const lo = Math.min(nu.zukauskas, nu.leveque), hi = Math.max(nu.zukauskas, nu.leveque);
    assert.ok(p.Nu > 0.9 * lo && p.Nu < 1.1 * hi, `${at}: cell ${p.Nu} outside ${lo.toFixed(2)}–${hi.toFixed(2)}`);
  }
});

test('shrouded sinks: the drop to the exit plane within 8% of duct CFD and of Butterbaugh & Kang\'s taps within 10%; mixed out within 6% of CFD', () => {
  const [, sink, duct, pts] = BYPASS_DATA.find((r) => r[0] === 'Butterbaugh & Kang' && r[2][0] === 46 && r[2][1] === 53);
  const mixedOut = (Vd) => { const d = applyChanges(bypassDesign(sink, duct, Vd), [{ path: 'coolant.exit', value: 'duct' }]); return solveSteady({ ...d, load: { ...d.load, kind: 'steady' } }).flow.dp; };
  for (const [Vd, , dp] of pts) {
    const r = solveBypass(sink, duct, Vd), cfd = CFD_SHROUDED.bk.exit[Vd];
    assert.ok(Math.abs(r.dp / cfd - 1) < 0.08, `${Vd} m/s: ${r.dp.toFixed(2)} vs CFD ${cfd} Pa`);
    assert.ok(Math.abs(r.dp / dp - 1) < 0.10, `${Vd} m/s: ${r.dp.toFixed(2)} vs measured ${dp} Pa`);
  }
  assert.ok(Math.abs(mixedOut(2) / CFD_SHROUDED.bk.mixed[2] - 1) < 0.06, `mixed out at 2 m/s: ${mixedOut(2).toFixed(2)} vs CFD ${CFD_SHROUDED.bk.mixed[2]} Pa`);
  const def = (exit) => { const d = applyChanges(completeDesign(), [{ path: 'coolant.spec', value: 'velocity' }, { path: 'coolant.U', value: 3 }, { path: 'coolant.exit', value: exit }]); return solveSteady({ ...d, load: { ...d.load, kind: 'steady' } }).flow.dp; };
  assert.ok(Math.abs(def('free') / CFD_SHROUDED.default3.exit - 1) < 0.08, `the default sink to its exit: ${def('free').toFixed(2)} vs CFD ${CFD_SHROUDED.default3.exit} Pa`);
  assert.ok(Math.abs(def('duct') / CFD_SHROUDED.default3.mixed - 1) < 0.06, `the default sink mixed out: ${def('duct').toFixed(2)} vs CFD ${CFD_SHROUDED.default3.mixed} Pa`);
});
