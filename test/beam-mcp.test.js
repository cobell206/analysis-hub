// The beam tools (server/beam.js through server/mcp.js) as an agent sees them, through the SDK's own client in memory.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mcpServer } from '../server/mcp.js';
import { createScreen } from '../server/screen.js';
import { applyBeamChanges, completeBeam } from '../server/beam.js';
import { rankSections } from '../src/lib/beam/optimize.js';

const screen = createScreen();
const [a, b] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'test', version: '1' });
await mcpServer(screen).connect(a);
await client.connect(b);
after(() => client.close());
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) };
};
const near = (got, want, rel = 1e-4) => assert.ok(Math.abs(got - want) <= rel * Math.abs(want), `${got} vs ${want}`);

test('describe_beam names the fields, the units and the metrics', async () => {
  const { value } = await call('describe_beam');
  assert.match(value.units, /mm.*N.*kN\/m/);
  assert.deepEqual(value.metrics.map((m) => m.id), ['sigma', 'n', 'tau', 'safety', 'deflection', 'ratio', 'M', 'V', 'load', 'mass']);
  assert.ok(value.fields.section.shape.some((s) => s.value === 'ibeam' && s.sizes.includes('tw')));
  assert.equal(value.default.L, 2000);
});

test('evaluate_beam: the default beam, with its closed form', async () => {
  // 1 kN at the middle of 2 m, a 40 × 80 mm steel bar
  const { value, error } = await call('evaluate_beam', { design: 'default', at: [500], diagram: 5 });
  assert.equal(error, null);
  near(value.metrics.M, 500); near(value.metrics.V, 500); near(value.metrics.sigma, 500e3 / (40 * 80 * 80 / 6));
  near(value.metrics.n, 250 / value.metrics.sigma, 1e-3);
  near(value.metrics.safety, value.metrics.n); assert.deepEqual(value.safety, { required: 1.5, governs: 'bending', meets: true });
  assert.deepEqual(value.reactions.map((r) => [r.x, r.kind, r.force]), [[0, 'pin', 500], [2000, 'pin', 500]]);
  assert.equal(value.closedForm.case, 'simple-point'); near(value.closedForm.values.M, 500); near(value.closedForm.values.delta, value.metrics.deflection);
  assert.deepEqual([value.at[0].x, value.at[0].V, value.at[0].M], [500, 500, 250]);
  assert.equal(value.diagram.length, 5); assert.equal(value.diagram[4].x, 2000);
  assert.deepEqual(value.flags, []);
});

test('evaluate_beam: a beam object and changes', async () => {
  const { value } = await call('evaluate_beam', {
    design: { L: 3000, support: 'cantilever', section: { shape: 'tube', d: 60, t: 4 }, material: 'al6061', loads: [{ kind: 'point', x: 3000, P: 200 }] },
    changes: [{ path: 'loads.0.P', by: 100 }, { path: 'section.t', value: 5 }],
  });
  near(value.metrics.M, 900); assert.equal(value.reactions[0].moment, 900); assert.equal(value.design.section.t, 5);
  assert.equal(value.closedForm.case, 'cantilever-point');
  // the tip goes down by P·L³ / 3EI
  near(value.metrics.deflection, 300 * 3000 ** 3 / (3 * 68900 * Math.PI * (60 ** 4 - 50 ** 4) / 64));
  const heavy = await call('evaluate_beam', { design: value.design, changes: [{ path: 'loads.0.P', value: 600 }] });
  assert.match(heavy.value.flags.join(' '), /large/);
});

test('"current" is the beam the page sent', async () => {
  let r = await call('evaluate_beam');
  assert.match(r.error, /No Beam page/);
  await screen.putBeam({ ...completeBeam(), L: 1000, loads: [{ id: 1, kind: 'point', x: 500, P: 400 }] });
  r = await call('evaluate_beam');
  near(r.value.metrics.M, 100);
});

test('sweep_beam: the depth that meets a deflection limit', async () => {
  const { value } = await call('sweep_beam', { design: 'default', path: 'section.h', values: [40, 80, 160] });
  assert.deepEqual(value.rows.map((r) => r.value), [40, 80, 160]);
  // deflection goes with 1/h³, stress with 1/h²
  near(value.rows[0].metrics.deflection / value.rows[1].metrics.deflection, 8); near(value.rows[1].metrics.sigma / value.rows[2].metrics.sigma, 4);
  const auto = await call('sweep_beam', { design: 'default', path: 'L' });
  assert.equal(auto.value.rows.length, 11); assert.equal(auto.value.rows[0].value, 1000); assert.equal(auto.value.rows[10].value, 4000);
  // a value that can't be solved is that row's error, not the call's
  const off = await call('sweep_beam', { design: 'default', path: 'loads.0.x', values: [1000, 2500] });
  assert.equal(off.value.rows[0].error, undefined); assert.match(off.value.rows[1].error, /off the beam/);
});

test('what an agent gets wrong is said plainly', async () => {
  assert.match((await call('evaluate_beam', { design: { length: 5 } })).error, /Unknown beam field "length"/);
  assert.match((await call('evaluate_beam', { design: 'default', changes: [{ path: 'section.height', value: 5 }] })).error, /No setting at "section.height"/);
  assert.match((await call('evaluate_beam', { design: 'default', changes: [{ path: 'material', value: 'unobtainium' }] })).error, /material must be one of/);
  assert.match((await call('evaluate_beam', { design: 'default', at: [5000] })).error, /off the beam/);
  assert.match((await call('sweep_beam', { design: 'default', path: 'material' })).error, /not a number/);
  assert.throws(() => applyBeamChanges(completeBeam(), [{ path: 'L' }]), /needs a value or by/);
});

test('a standard section by name', async () => {
  const { value } = await call('evaluate_beam', { design: { L: 4000, section: { standard: 'IPE 200' }, material: 's355', loads: [{ kind: 'dist', x0: 0, x1: 4000, w0: 5, w1: 5 }] } });
  // w·L² / 8 over the table's elastic modulus, 194.3 cm³
  assert.equal(value.section.standard, 'IPE 200'); near(value.section.I, 1943e4, 2e-3); near(value.metrics.sigma, 5 * 4000 ** 2 / 8 / 194.3e3, 2e-3);
  assert.deepEqual([value.design.section.shape, value.design.section.h, value.design.section.r], ['ibeam', 200, 12]);
  const bigger = await call('evaluate_beam', { design: value.design, changes: [{ path: 'section.standard', value: 'HEB 200' }] });
  assert.equal(bigger.value.section.standard, 'HEB 200'); assert.ok(bigger.value.metrics.sigma < value.metrics.sigma / 2);
  assert.match((await call('evaluate_beam', { design: { section: { standard: 'W8x10' } } })).error, /No standard section named "W8x10"/);
  assert.match(JSON.stringify((await call('describe_beam')).value.fields.section.standard), /IPE 80, 100/);
});

test('optimize_beam: the Beam page\'s own ranking of the catalog', async () => {
  // 30 kN at the middle of 4 m, S235, needing 1.5 and L/360: IPE 200 is the lightest that meets both (test/beam.test.js)
  const design = { L: 4000, material: 's235', loads: [{ kind: 'point', x: 2000, P: 30000 }] };
  const { value, error } = await call('optimize_beam', { design, top: 3 });
  assert.equal(error, null);
  const page = rankSections(completeBeam(design));
  assert.equal(value.best.name, 'IPE 200'); assert.deepEqual(value.passing.map((r) => r.name), page.passing.slice(0, 3).map((r) => r.name));
  assert.deepEqual(value.failing.map((r) => r.name), page.failing.slice(0, 3).map((r) => r.name));
  assert.deepEqual(value.counts, { passing: page.passing.length, failing: page.failing.length });
  assert.deepEqual(value.criteria, { safety: 1.5, deflectionLimit: 360 });
  assert.ok(value.failing.every((r) => r.used > 1 && r.fails.length)); assert.equal(value.current.standard, null);
  // its best goes straight into evaluate_beam, and meets the criteria there
  const best = await call('evaluate_beam', { design, changes: [{ path: 'section.standard', value: value.best.name }] });
  assert.ok(best.value.safety.meets && best.value.metrics.ratio >= 360);
  // by outer bounds, one series
  const heb = await call('optimize_beam', { design, objective: 'size', series: ['HEB'] });
  assert.ok(heb.value.passing.every((r) => r.series === 'HEB')); assert.ok(heb.value.passing.every((r, i, a) => !i || r.depth * r.width >= a[i - 1].depth * a[i - 1].width));
  assert.match((await call('optimize_beam', { design, objective: 'cost' })).error ?? '', /objective|Invalid/);
});
