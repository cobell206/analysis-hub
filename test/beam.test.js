// The beam solver (src/engine/beam) against closed forms: the textbook cases (lib/beam/cases: Roark Table 8.1, AISC
// Table 3-23), a triangular load, an end couple, an overhang and a two-span beam by statics and the three-moment
// equation, the section properties, the shear stress, and superposition. The solver is exact for these, so they agree
// to rounding. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveBeam } from '../src/engine/beam/index.js';
import { sectionProps, stressProfile } from '../src/engine/beam/section.js';
import { standardCase } from '../src/lib/beam/cases.js';
import { DEFAULT_DESIGN, MATERIALS, deflectionLimit, designErrors, isLoaded, requiredSafety } from '../src/lib/beam/design.js';
import { rankSections, verdict, withSection } from '../src/lib/beam/optimize.js';
import { STANDARD_SECTIONS } from '../src/lib/beam/sections.js';
import { SYSTEMS, unitFor } from '../src/lib/beam/units.js';

const design = (over) => ({ ...structuredClone(DEFAULT_DESIGN), ...over });
const close = (got, want, rel = 1e-9, what = '') => assert.ok(Math.abs(got - want) <= rel * Math.max(Math.abs(want), 1e-12), `${what}: ${got} vs ${want}`);
const point = (x, P) => ({ id: 1, kind: 'point', x, P });
const udl = (w, x0, x1) => ({ id: 1, kind: 'dist', x0, x1, w0: w, w1: w });
const at = (r, x) => r.reactions.find((s) => s.x === x);

test('the textbook cases: reactions, moments and deflections', () => {
  const L = 2000;
  const cases = [
    ['simple', point(1000, 1000)], ['simple', point(600, 1500)], ['simple', point(1500, 800)], ['simple', udl(2, 0, L)],
    ['cantilever', point(2000, 500)], ['cantilever', point(1200, 500)], ['cantilever', udl(0.5, 0, L)],
    ['fixed', point(1000, 4000)], ['fixed', point(700, 4000)], ['fixed', point(1400, 4000)], ['fixed', udl(3, 0, L)],
    ['propped', point(1000, 2000)], ['propped', point(1300, 2000)], ['propped', udl(3, 0, L)],
  ];
  for (const [support, load] of cases) {
    const d = design({ support, loads: [load] }), r = solveBeam(d), c = standardCase(d, r.summary.EI), v = c.values, name = `${c.id} ${JSON.stringify(load)}`;
    assert.ok(r.summary.residual < 1e-9, `${name}: equilibrium`);
    const maxM = Math.abs(r.max.M.value), maxV = Math.abs(r.max.v.value);
    switch (c.id) {
      case 'simple-point': close(at(r, 0).F, v.R1, 1e-9, name); close(at(r, L).F, v.R2, 1e-9, name); close(maxM, v.M, 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'simple-udl': close(at(r, 0).F, v.R, 1e-9, name); close(maxM, v.M, 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'cantilever-point': case 'cantilever-udl': close(at(r, 0).F, v.R, 1e-9, name); close(at(r, 0).M * 1000, v.M, 1e-9, name); close(maxM, v.M, 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'fixed-point': close(at(r, 0).F, v.R1, 1e-9, name); close(at(r, L).F, v.R2, 1e-9, name); close(at(r, 0).M * 1000, v.M1, 1e-9, name); close(-at(r, L).M * 1000, v.M2, 1e-9, name); close(maxM, Math.max(v.M1, v.M2, v.Mload), 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'fixed-udl': close(at(r, 0).F, v.R, 1e-9, name); close(maxM, v.Mend, 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'propped-udl': close(at(r, L).F, v.Rprop, 1e-9, name); close(at(r, 0).F, v.Rfix, 1e-9, name); close(maxM, v.Mfix, 1e-9, name); close(maxV, v.delta, 1e-9, name); break;
      case 'propped-point': {
        close(at(r, L).F, v.Rprop, 1e-9, name); close(at(r, 0).F, v.Rfix, 1e-9, name); close(at(r, 0).M * 1000, v.Mfix, 1e-9, name);
        const i = r.x.indexOf(load.x);
        close(-r.v[i], v.deltaLoad, 1e-9, name);
        break;
      }
      default: assert.fail(c.id);
    }
  }
});

test('the standard case is only named when it is one', () => {
  assert.equal(standardCase(design({ loads: [point(1000, 1000), point(500, 1000)] }), 1), null);
  assert.equal(standardCase(design({ selfWeight: true }), 1), null);
  assert.equal(standardCase(design({ loads: [udl(1, 0, 1000)] }), 1), null);
  assert.equal(standardCase(design({ support: 'overhang' }), 1), null);
});

test('a triangular load on a simple span', () => {
  // w rising from zero at the left to w at the right: R = wL/6 and wL/3, M = wL²/(9√3) at L/√3, and the largest
  // deflection 0.006522·wL⁴/EI at 0.5193 L
  const L = 3000, w = 4, r = solveBeam(design({ L, loads: [{ id: 1, kind: 'dist', x0: 0, x1: L, w0: 0, w1: w }] }));
  close(at(r, 0).F, w * L / 6); close(at(r, L).F, w * L / 3);
  close(r.max.M.value, w * L * L / (9 * Math.sqrt(3))); close(r.max.M.x, L / Math.sqrt(3), 1e-9);
  const k = Math.sqrt(1 - Math.sqrt(8 / 15));
  close(r.max.v.x, k * L, 1e-9);
  close(-r.max.v.value, w * L ** 4 * (k * (3 * k ** 4 - 10 * k * k + 7)) / (360 * r.summary.EI));
});

test('a couple at mid-span, and one at the end of a cantilever', () => {
  const L = 2000, M0 = 300;
  let r = solveBeam(design({ loads: [{ id: 1, kind: 'moment', x: L / 2, M: M0 }] }));
  // clockwise couple: the left support pulls down, the right pushes up, by M / L
  close(at(r, 0).F, -M0 * 1000 / L); close(at(r, L).F, M0 * 1000 / L);
  close(Math.abs(r.max.M.value), M0 * 1000 / 2);
  r = solveBeam(design({ support: 'cantilever', loads: [{ id: 1, kind: 'moment', x: L, M: M0 }] }));
  // constant moment: the tip goes down by M·L² / 2EI
  close(Math.abs(r.max.M.value), M0 * 1000); close(-r.max.v.value, M0 * 1000 * L * L / (2 * r.summary.EI));
  assert.ok(Math.abs(at(r, 0).F) < 1e-6);
});

test('an overhanging beam, by statics', () => {
  const d = design({ L: 3000, support: 'overhang', a: 500, b: 2500, loads: [point(3000, 1200), { id: 2, kind: 'dist', x0: 0, x1: 3000, w0: 1, w1: 1 }] });
  const r = solveBeam(d), W = 3000;
  // moments about the left support
  const Rb = (1200 * 2500 + W * 1000) / 2000, Ra = 1200 + W - Rb;
  close(at(r, 500).F, Ra); close(at(r, 2500).F, Rb);
  // over the right support: the overhang's load
  const i = r.x.lastIndexOf(2500);
  close(r.M[i], -(1200 * 500 + 1 * 500 * 250));
  assert.ok(r.summary.residual < 1e-9);
});

test('two equal spans under a uniform load (three-moment equation)', () => {
  const L = 1500, w = 2;
  const r = solveBeam(design({ L: 2 * L, support: 'custom', supports: [{ x: 0, kind: 'pin' }, { x: L, kind: 'pin' }, { x: 2 * L, kind: 'pin' }], loads: [udl(w, 0, 2 * L)] }));
  close(at(r, 0).F, 3 * w * L / 8); close(at(r, L).F, 10 * w * L / 8); close(at(r, 2 * L).F, 3 * w * L / 8);
  close(r.max.M.value, -w * L * L / 8);
  close(-r.max.v.value, w * L ** 4 / (185 * r.summary.EI), 3e-3);
});

test('loads add up: superposition', () => {
  const a = point(700, 900), b = { id: 2, kind: 'dist', x0: 400, x1: 1800, w0: 0.5, w1: 2 }, c = { id: 3, kind: 'moment', x: 1200, M: 150 };
  for (const support of ['simple', 'cantilever', 'fixed', 'propped']) {
    const all = solveBeam(design({ support, loads: [a, b, c] }));
    const parts = [a, b, c].map((l) => solveBeam(design({ support, loads: [l] })));
    // the deflection at the same place in each: every solve has a node at each load, so read by x through the reactions
    all.reactions.forEach((s, i) => close(s.F, parts.reduce((sum, p) => sum + p.reactions[i].F, 0), 1e-9, support));
    assert.ok(all.summary.residual < 1e-9);
  }
});

test('self-weight is a uniform load of ρ·A·g', () => {
  const d = design({ loads: [], selfWeight: true }), r = solveBeam(d);
  const w = MATERIALS.a36.rho * 1e-9 * 40 * 80 * 9.80665;
  close(r.summary.selfWeight, w * 2000); close(at(r, 0).F, w * 1000); close(r.max.M.value, w * 2000 ** 2 / 8);
  close(r.summary.mass, 7850 * 0.04 * 0.08 * 2);
});

test('section properties', () => {
  let p = sectionProps({ shape: 'rect', b: 40, h: 80 });
  close(p.A, 3200); close(p.I, 40 * 80 ** 3 / 12); close(p.S, 40 * 80 * 80 / 6); close(p.qb * 3200 / p.I, 1.5);
  p = sectionProps({ shape: 'round', d: 50 });
  close(p.A, Math.PI * 625); close(p.I, Math.PI * 50 ** 4 / 64); close(p.qb * p.A / p.I, 4 / 3, 1e-9);
  p = sectionProps({ shape: 'tube', d: 60, t: 4 });
  close(p.I, Math.PI * (60 ** 4 - 52 ** 4) / 64);
  // a tube's largest shear stress: (4V / 3A)·(ro² + ro·ri + ri²) / (ro² + ri²)
  close(p.qb * p.A / p.I, 4 / 3 * (900 + 780 + 676) / (900 + 676), 1e-9);
  p = sectionProps({ shape: 'box', b: 60, h: 100, t: 5 });
  close(p.I, (60 * 100 ** 3 - 50 * 90 ** 3) / 12); close(p.A, 60 * 100 - 50 * 90);
  p = sectionProps({ shape: 'ibeam', b: 100, h: 200, tf: 8.5, tw: 5.6 });
  close(p.I, (100 * 200 ** 3 - 94.4 * 183 ** 3) / 12); close(p.yBar, 100);
  // the web carries the largest shear stress, at the neutral axis: Q = flange + half the web
  close(p.qb, (100 * 8.5 * 95.75 + 5.6 * 91.5 * 91.5 / 2) / 5.6);
  // a T: flange 100 × 10 on a web 8 × 90
  p = sectionProps({ shape: 'tee', b: 100, h: 100, tf: 10, tw: 8 });
  const A = 1000 + 720, yBar = (720 * 45 + 1000 * 95) / A;
  close(p.yBar, yBar); close(p.I, 8 * 90 ** 3 / 12 + 720 * (45 - yBar) ** 2 + 100 * 10 ** 3 / 12 + 1000 * (95 - yBar) ** 2);
  close(p.cTop, 100 - yBar); close(p.S, p.I / yBar);
});

test('stresses through the depth', () => {
  const p = sectionProps({ shape: 'rect', b: 40, h: 80 }), M = 5e5, V = 1000, prof = stressProfile(p, M, V);
  const top = prof[prof.length - 1], bottom = prof[0], mid = prof.find((q) => q.y === 40);
  close(top.sigma, -M / p.S); close(bottom.sigma, M / p.S); assert.ok(Math.abs(mid.sigma) < 1e-9);
  close(mid.tau, 1.5 * V / p.A); assert.ok(Math.abs(top.tau) < 1e-9 && Math.abs(bottom.tau) < 1e-9);
  // an I-beam: the shear stress jumps at the flange by the ratio of the widths
  const I = sectionProps({ shape: 'ibeam', b: 100, h: 200, tf: 10, tw: 5 }), pi = stressProfile(I, 0, 1000).filter((q) => q.y === 10);
  assert.equal(pi.length, 2); close(pi[1].tau / pi[0].tau, 20);
});

test('the bending and shear stress of the default beam', () => {
  // 1 kN at the middle of 2 m, 40 × 80 mm: M = PL/4, σ = M / S, τ = 1.5·V / A
  const r = solveBeam(DEFAULT_DESIGN);
  close(r.max.sigma.value, 1000 * 2000 / 4 / (40 * 80 * 80 / 6)); close(r.max.tau.value, 1.5 * 500 / 3200);
  close(r.summary.n, 250 / r.max.sigma.value); close(r.summary.ratio, 2000 / (1000 * 2000 ** 3 / (48 * r.summary.EI)));
  close(Math.max(...r.sigmaBot), r.max.sigma.value); close(Math.min(...r.sigmaTop), -r.max.sigma.value);
});

test('the safety factor: yield over the bending stress or, on a stubby beam, yield in shear over the shear stress', () => {
  // a long beam is governed by bending
  const long = solveBeam(DEFAULT_DESIGN).summary;
  assert.equal(long.governs, 'bending'); close(long.safety, long.n); assert.ok(long.nShear > long.n);
  // at the middle of a span, bending is 2L/h times the shear stress: under √3 of it, shear governs (L < 0.866 h)
  const stubby = solveBeam({ ...DEFAULT_DESIGN, L: 60, loads: [{ id: 1, kind: 'point', x: 30, P: 1e5 }] });
  assert.equal(stubby.summary.governs, 'shear');
  close(stubby.summary.nShear, 250 / Math.sqrt(3) / stubby.max.tau.value); close(stubby.summary.safety, stubby.summary.nShear);
  assert.ok(stubby.summary.safety < stubby.summary.n);
  // the required factor is the design's, 1.5 unless it says; out of range it is refused
  assert.equal(DEFAULT_DESIGN.safety, 1.5); assert.equal(requiredSafety({}), 1.5); assert.equal(requiredSafety({ safety: 3 }), 3);
  assert.match(designErrors({ ...DEFAULT_DESIGN, safety: 0.5 }).join(' '), /safety factor/);
});

test('what can\'t be solved says why', () => {
  assert.throws(() => solveBeam(design({ support: 'custom', supports: [{ x: 0, kind: 'pin' }] })), /mechanism/);
  assert.match(designErrors(design({ loads: [point(2500, 1)] })).join(' '), /off the beam/);
  assert.match(designErrors(design({ section: { shape: 'tube', d: 20, t: 12 } })).join(' '), /thicker/);
  assert.match(designErrors(design({ support: 'overhang', a: 1500, b: 500 })).join(' '), /right of the first/);
  assert.throws(() => solveBeam(design({ L: 0 })), /length/);
});

test('flags: over yield, short and deep, large deflection', () => {
  assert.equal(solveBeam(DEFAULT_DESIGN).flags.length, 0);
  assert.match(solveBeam(design({ loads: [point(1000, 60000)] })).flags.join(' '), /over yield/);
  assert.match(solveBeam(design({ L: 500, loads: [point(250, 100)] })).flags.join(' '), /short, deep/);
  assert.match(solveBeam(design({ support: 'cantilever', L: 3000, section: { shape: 'rect', b: 40, h: 10 }, loads: [point(3000, 100)] })).flags.join(' '), /large/);
});

test('US units: each quantity against a known conversion', () => {
  // [kind, a stored value, the same in the US unit]
  const known = [
    ['length', 25.4, 1], ['force', 4448.2216, 1000], ['dist', 1, 68.5218], ['momentIn', 1, 0.737562], ['moment', 1000, 0.737562],
    ['stress', 250, 36.2594], ['modulus', 200, 29.0075], ['density', 7850, 490.059], ['area', 645.16, 1], ['inertia', 416231.4256, 1],
    ['sectionModulus', 16387.064, 1], ['mass', 1, 2.20462], ['lineMass', 1, 0.671969],
  ];
  for (const [kind, stored, us] of known) { close(stored / SYSTEMS.us[kind][1], us, 1e-5, kind); assert.equal(SYSTEMS.si[kind].length, 2, kind); }
  // the unit follows the size: thousands from 10 000, a US stress under 1 ksi in psi
  assert.equal(unitFor('si', 'force', 9000)[0], 'N'); assert.equal(unitFor('si', 'force', 12000)[0], 'kN');
  assert.equal(unitFor('us', 'force', 12000)[0], 'lbf'); assert.equal(unitFor('us', 'force', 50000)[0], 'kip');
  assert.equal(unitFor('us', 'stress', 2)[0], 'psi'); assert.equal(unitFor('us', 'stress', 20)[0], 'ksi'); assert.equal(unitFor('si', 'stress', 0.2)[0], 'MPa');
  assert.equal(unitFor('si', 'moment', 2e7)[0], 'kN·m');
});

test('standard sections: the catalog gives the published properties', async () => {
  const { STANDARD_SECTIONS, standardName, standardSection } = await import('../src/lib/beam/sections.js');
  // [name, area cm², second moment cm⁴, plastic modulus cm³] from the EN 10365 section tables
  const table = [
    ['IPE 100', 10.3, 171, 39.4], ['IPE 200', 28.5, 1943, 221], ['IPE 300', 53.8, 8356, 628], ['IPE 400', 84.5, 23130, 1307], ['IPE 600', 156, 92080, 3512],
    ['HEA 200', 53.8, 3692, 429], ['HEA 300', 112.5, 18260, 1383], ['HEB 200', 78.1, 5696, 643], ['HEB 300', 149.1, 25170, 1869],
  ];
  for (const [name, A, I, Wpl] of table) {
    const s = standardSection(name), p = sectionProps(s);
    close(p.A / 100, A, 3e-3, `${name} area`); close(p.I / 1e4, I, 2e-3, `${name} I`);
    // the first moment of half the section about the neutral axis is half the plastic modulus
    close(2 * p.Q(s.h / 2) / 1000, Wpl, 3e-3, `${name} plastic modulus`);
    assert.equal(standardName(s), name);
    assert.deepEqual(sectionProps({ ...s, r: 0 }).I < p.I, true);
  }
  // every size can be built, each series grows in stiffness, and names are found however they are written
  for (const s of STANDARD_SECTIONS) assert.deepEqual(designErrors(design({ section: s })), [], s.name);
  for (const series of ['IPE', 'HEA', 'HEB']) {
    const I = STANDARD_SECTIONS.filter((s) => s.series === series).map((s) => sectionProps(s).I);
    assert.ok(I.every((v, i) => i === 0 || v > I[i - 1]), series);
  }
  assert.equal(standardSection('ipe200').name, 'IPE 200'); assert.equal(standardSection('HE 300 B').name, 'HEB 300'); assert.equal(standardSection('W8x10'), null);
  assert.equal(standardName({ ...standardSection('IPE 200'), tw: 6 }), null); assert.equal(standardName({ shape: 'rect', b: 40, h: 80 }), null);
  // the web's shear stress with fillets: a little under the sharp-cornered section's (more area carries it)
  const ipe = standardSection('IPE 200'), sharp = sectionProps({ ...ipe, r: 0 }), round = sectionProps(ipe);
  assert.ok(round.qb / round.I < sharp.qb / sharp.I && round.qb / round.I > 0.97 * sharp.qb / sharp.I);
  assert.match(designErrors(design({ section: { ...ipe, r: 60 } })).join(' '), /root radius/);
});

test('the lightest standard section: the whole catalog against the two criteria', () => {
  // 30 kN at the middle of 4 m, S235: needs a factor of safety of 1.5 and no more than L/360
  const d = { ...DEFAULT_DESIGN, L: 4000, material: 's235', loads: [{ id: 1, kind: 'point', x: 2000, P: 30000 }] };
  assert.equal(deflectionLimit(d), 360); assert.equal(deflectionLimit({ deflectionLimit: 0 }), 0);
  const { passing, failing } = rankSections(d);
  assert.equal(passing.length + failing.length, STANDARD_SECTIONS.length);
  assert.ok(passing.length > 0 && failing.length > 0);
  // every one of them is the solver's own answer for that section, held to the criteria
  for (const r of [...passing, ...failing]) {
    const s = solveBeam(withSection(d, STANDARD_SECTIONS.find((x) => x.name === r.name))).summary;
    close(r.mass, s.mass); close(r.safety, s.safety); close(r.ratio, s.ratio);
    const ok = s.safety >= 1.5 && s.ratio >= 360;
    assert.equal(r.fails.length === 0, ok); assert.equal(r.used <= 1, ok);
    if (s.safety < 1.5) assert.ok(r.fails.includes('safety'));
    if (s.ratio < 360) assert.ok(r.fails.includes('deflection'));
  }
  // lightest first; the ones that fall short, nearest first
  for (let i = 1; i < passing.length; i++) assert.ok(passing[i].mass >= passing[i - 1].mass);
  for (let i = 1; i < failing.length; i++) assert.ok(failing[i].used >= failing[i - 1].used);
  // by hand: M = PL/4 = 30 kN·m needs S ≥ 1.5 M / 235 = 191.5 cm³; δ = PL³/48EI ≤ L/360 needs I ≥ 1714 cm⁴. IPE 200
  // (S 194.3 cm³, I 1943 cm⁴, 22.4 kg/m) is the lightest with both; IPE 180 (S 146.3) is not
  assert.equal(passing[0].name, 'IPE 200'); close(passing[0].perMetre, 22.4, 0.01);
  assert.ok(failing.some((r) => r.name === 'IPE 180' && r.fails.includes('safety')));
  // one series alone; the design's own verdict; no limit, no deflection failure; none that pass
  assert.ok(rankSections(d, { series: ['HEB'] }).passing.every((r) => r.series === 'HEB'));
  assert.deepEqual(verdict(DEFAULT_DESIGN).fails, []);
  assert.ok(rankSections({ ...d, deflectionLimit: 0 }).failing.every((r) => !r.fails.includes('deflection')));
  assert.equal(rankSections({ ...d, loads: [{ id: 1, kind: 'point', x: 2000, P: 5e7 }] }).passing.length, 0);
  assert.match(designErrors({ ...d, deflectionLimit: -1 }).join(' '), /deflection limit/);

  // by deflection: lightest first, each stiffer than every lighter one, and every section left out is beaten on both
  const stiff = rankSections(d, { objective: 'deflection' }).passing;
  assert.equal(stiff[0].name, 'IPE 200');
  for (let i = 1; i < stiff.length; i++) assert.ok(stiff[i].mass > stiff[i - 1].mass && stiff[i].deflection < stiff[i - 1].deflection);
  const kept = new Set(stiff.map((r) => r.name));
  for (const r of passing.filter((x) => !kept.has(x.name))) assert.ok(stiff.some((k) => k.mass <= r.mass && k.deflection <= r.deflection), r.name);
  assert.ok(!kept.has('HEA 180')); // IPE 240 is lighter and stiffer
  // by outer bounds: depth × width, the smallest first, the same sections as by mass
  const compact = rankSections(d, { objective: 'size' }).passing;
  assert.equal(compact.length, passing.length);
  for (let i = 1; i < compact.length; i++) assert.ok(compact[i].size >= compact[i - 1].size);
  assert.equal(compact[0].size, Math.min(...passing.map((r) => r.depth * r.width)));
});

test('a beam carries something or nothing: its own weight, or a load that is not zero', () => {
  assert.equal(isLoaded(DEFAULT_DESIGN), true);
  assert.equal(isLoaded({ ...DEFAULT_DESIGN, loads: [] }), false);
  assert.equal(isLoaded({ ...DEFAULT_DESIGN, loads: [{ id: 1, kind: 'point', x: 500, P: 0 }, { id: 2, kind: 'dist', x0: 0, x1: 2000, w0: 0, w1: 0 }, { id: 3, kind: 'moment', x: 500, M: 0 }] }), false);
  assert.equal(isLoaded({ ...DEFAULT_DESIGN, loads: [], selfWeight: true }), true);
  assert.equal(isLoaded({ ...DEFAULT_DESIGN, loads: [{ id: 1, kind: 'dist', x0: 0, x1: 2000, w0: 0, w1: 2 }] }), true);
  assert.equal(isLoaded({ ...DEFAULT_DESIGN, loads: [{ id: 1, kind: 'moment', x: 500, M: -40 }] }), true);
  // with nothing on it the beam still solves: no reactions, no deflection, its mass and rigidity
  const r = solveBeam({ ...DEFAULT_DESIGN, loads: [] });
  assert.equal(r.max.M.value, 0); assert.equal(r.max.v.value, 0); assert.ok(r.summary.mass > 0 && r.summary.EI > 0);
});
