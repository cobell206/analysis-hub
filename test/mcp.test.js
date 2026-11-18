// The MCP tools (server/mcp.js) through the SDK's own client, in memory: what an agent sees.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mcpServer } from '../server/mcp.js';
import { createScreen } from '../server/screen.js';
import { applyChanges, completeDesign } from '../src/lib/thermal/settings.js';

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

test('the tools are listed', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['cancel_optimization', 'check_optimization', 'check_proposal', 'compare_fin_types', 'current_design', 'describe_beam', 'describe_joint', 'describe_model', 'evaluate_beam', 'evaluate_design', 'evaluate_designs', 'evaluate_joint', 'list_designs', 'optimize_beam', 'optimize_design', 'pareto_front', 'propose_design', 'sensitivity', 'show_user', 'sweep_beam', 'sweep_joint', 'sweep_setting']);
});

test('describe_model names every setting with its limits', async () => {
  const { value } = await call('describe_model');
  assert.ok(value.settings.some((s) => s.path === 'fin.N' && s.integer && s.max === 120));
  assert.ok(value.metrics.some((m) => m.id === 'Rth' && m.better === 'lower'));
});

test('evaluate_design solves the default and its changes, with a trust block', async () => {
  const { value } = await call('evaluate_design', { design: 'default', grid: 'coarse' });
  assert.ok(value.metrics.Rth > 0.2 && value.metrics.Rth < 0.6, `Rth ${value.metrics.Rth}`);
  assert.equal(value.trust.expected.rth, '±5%'); // the default is inside the calibrated range (docs/calibration.md)
  const more = await call('evaluate_design', { design: 'default', grid: 'coarse', changes: [{ path: 'coolant.U', value: 6 }] });
  assert.ok(more.value.metrics.Rth < value.metrics.Rth, 'more air, lower resistance');
  assert.ok(more.value.trust.flags.some((f) => /keeps the flow laminar/.test(f)), 'says why Re above 2300 is still laminar');
  const fan = await call('evaluate_design', { design: 'default', grid: 'coarse', changes: [{ path: 'coolant.U', value: 6 }, { path: 'coolant.inlet', value: 'turbulent' }] });
  assert.ok(fan.value.trust.flags.some((f) => /Transitional/.test(f)), 'behind a fan, transitional');
});

test('sensitivity ranks the settings by the better side\'s gain, with what each costs', async () => {
  const { value, error } = await call('sensitivity', { design: 'default' });
  assert.equal(error, null);
  assert.equal(value.rankedBy, 'minimize Tpeak');
  assert.deepEqual(Object.keys(value.at), ['Tpeak', 'dp', 'mass']);
  const [first] = value.settings;
  assert.equal(first.path, 'fin.N');
  assert.equal(first.better, 'higher');
  assert.equal(first.gain, -first.higher.change.Tpeak);
  assert.ok(first.higher.change.dp > 0 && first.higher.change.mass > 0, 'more fins: more pressure drop and mass');
  assert.ok(value.settings.every((x, i) => !i || !(x.gain > value.settings[i - 1].gain)), 'in order of gain');
  // another objective, chosen settings, a bigger step
  const m = await call('sensitivity', { design: 'default', objective: { maximize: 'margin' }, quantities: ['Rth'], variables: ['coolant.U', 'tim'], step: 0.2 });
  assert.deepEqual(m.value.settings.map((x) => [x.path, x.better]), [['coolant.U', 'higher'], ['tim', 'lower']]);
  assert.deepEqual(m.value.settings[0].higher.value, 3.6);
  assert.ok(m.value.settings[0].perUnit.Rth < 0);
  assert.match((await call('sensitivity', { design: 'default', variables: ['fin.D'] })).error, /doesn't apply/);
});

test('evaluate_design says where it is hottest and coolest, and reads probes at points', async () => {
  // the default: a 100 × 100 mm base 6 mm thick, a 30 mm chip in the middle, air along x
  const probes = [
    { label: 'under the chip', at: [50, 50, 0.1] },
    { label: 'a fin', at: [50, 50, 30], part: 'fin' },
    { label: 'air out', at: [99.5, 50, 30], part: 'coolant' },
    { label: 'the chip', at: [50, 50, 0], part: 'source' },
  ];
  const { value, error } = await call('evaluate_design', { design: 'default', grid: 'coarse', probes });
  assert.equal(error, null);
  const x = value.extremes;
  assert.equal(x.solid.hottest.T, value.metrics.Tpeak, 'the solid\'s hottest point is the hottest source');
  assert.match(x.solid.hottest.part, /Chip/);
  assert.ok(x.coolant.coolest.at[0] < 10 && x.coolant.hottest.at[0] > 90, 'the coolant warms from inlet to outlet');
  assert.ok(x.fins.hottest.T < x.solid.hottest.T && x.fins.coolest.T > x.coolant.coolest.T);
  const [under, fin, out, chip] = value.probes;
  assert.equal(under.part, 'Base, underside');
  assert.match(fin.part, /^Fin \d+$/); assert.ok(Math.abs(fin.cell[1] - 50) < 3, `the fin nearest across the flow: ${fin.cell}`);
  assert.equal(out.part, 'Coolant'); assert.ok(out.T <= x.coolant.hottest.T + 1e-9);
  assert.equal(chip.T, value.metrics.Tpeak);
  assert.ok(chip.T > under.T && under.T > fin.T && fin.T > out.T, 'hotter nearer the chip');
  const outside = await call('evaluate_design', { design: 'default', grid: 'coarse', probes: [{ at: [-10, 50, 3] }] });
  assert.match(outside.error, /outside the sink/);
  // through a step from cold: each probe rises to about its steady value
  const run = await call('evaluate_design', { design: 'default', grid: 'coarse', transient: true, changes: [{ path: 'load.kind', value: 'step' }], probes: probes.slice(0, 1) });
  const p = run.value.probes[0];
  assert.ok(p.run && p.run.peak <= p.T + 0.5 && p.run.end > 25 + 0.8 * (p.T - 25), JSON.stringify(p));
  assert.equal(run.value.extremes.solid.hottest.T, run.value.metrics.Tpeak);
});

test('a value out of its limits is refused with the reason', async () => {
  const { error } = await call('evaluate_design', { design: 'default', changes: [{ path: 'fin.N', value: 500 }] });
  assert.match(error, /fin\.N must be 2–120/);
  const touch = await call('evaluate_design', { design: 'default', changes: [{ path: 'fin.N', value: 80 }] });
  assert.match(touch.error, /fins touch/);
});

test('sweep_setting and evaluate_designs run in parallel and agree with evaluate_design', async () => {
  const sw = await call('sweep_setting', { design: 'default', path: 'fin.N', from: 12, to: 28, steps: 5, grid: 'coarse' });
  assert.equal(sw.value.rows.length, 5);
  const dps = sw.value.rows.map((r) => r.metrics.dp);
  assert.ok(dps.every((v, i) => !i || v > dps[i - 1]), 'denser fins, more pressure drop');
  const batch = await call('evaluate_designs', { grid: 'coarse', designs: [{ label: 'a', design: 'default' }, { label: 'b', design: 'default', changes: [{ path: 'fin.type', value: 'pin-staggered' }] }] });
  assert.equal(batch.value[1].design.finType, 'Pin fins, staggered');
  const one = await call('evaluate_design', { design: 'default', grid: 'coarse' });
  assert.equal(batch.value[0].metrics.Rth, one.value.metrics.Rth);
});

test('compare_fin_types leads with this design as it is, then each type at its defaults, on one grid', async () => {
  const { value } = await call('compare_fin_types', { design: 'default', changes: [{ path: 'fin.N', value: 24 }] });
  assert.deepEqual(value.map((r) => [r.type, !!r.current]), [['plate', true], ['plate', false], ['strip', false], ['pin-inline', false], ['pin-staggered', false]]);
  assert.ok(value[0].Tpeak < value[1].Tpeak, '24 fins run cooler than the default 20');
});

test('sweep_setting with only a path draws the page\'s curve: half to double the design\'s value', async () => {
  const { value } = await call('sweep_setting', { design: 'default', path: 'fin.H', grid: 'coarse' });
  assert.deepEqual([value.rows.length, value.rows[0].value, value.rows[5].value, value.rows[15].value], [16, 17.5, 35, 70]);
  const T = value.rows.map((r) => r.metrics.Tpeak);
  assert.ok(T.every((v, i) => !i || v < T[i - 1]), 'taller fins, cooler');
});

test('current_design and propose_design need an open page, and say so', async () => {
  assert.match((await call('current_design')).error, /No Thermal page/);
  assert.match((await call('propose_design', { name: 'x', design: 'default' })).error, /No Thermal page is open/);
  // (with a page open, the round trip is checked against the running server: validation/mcp-smoke.js)
});

test('show_user checks what it points at against the design on screen and sends it to the open pages', async () => {
  assert.match((await call('show_user', { note: 'x', section: 'flow' })).error, /No Thermal page is open/);
  // a page open on the default design
  const s = createScreen(), sent = [];
  s.pagesOpen = () => 1; await s.store.putScreen(completeDesign()); s.events.on('focus', (p) => sent.push(p));
  const [x, y] = InMemoryTransport.createLinkedPair(), c = new Client({ name: 'test', version: '1' });
  await mcpServer(s).connect(x); await c.connect(y);
  const show = async (args) => {
    const r = await c.callTool({ name: 'show_user', arguments: { note: 'Look here', ...args } });
    return r.isError ? r.content[0].text : JSON.parse(r.content[0].text);
  };
  assert.match(await show({ setting: 'fin.D' }), /isn't a row of the sensitivity table.*fin\.H/);
  assert.match(await show({ probes: [[50, 50, 99]] }), /outside the sink \(x 0–100, y 0–100, z 0–41 mm\)/);
  assert.match(await show({ slice: { axis: 'x', at: 120 } }), /slice.at: 0–100 mm along x/);
  assert.match(await show({}), /Say what to show/);
  assert.equal(sent.length, 0);
  assert.equal((await show({ setting: 'fin.H' })).section, 'sensitivity');
  assert.equal((await show({ slice: { axis: 'z', at: 20 }, probes: [[50, 50, 0]] })).section, 'temperature');
  assert.equal((await show({ time: 60 })).section, 'warm-up');
  assert.deepEqual(sent.map((p) => [p.section, p.setting, p.slice, p.time]), [['sensitivity', 'fin.H', undefined, undefined], ['temperature', undefined, { axis: 'z', at: 20 }, undefined], ['warm-up', undefined, undefined, 60]]);
  assert.ok(sent.every((p) => p.note === 'Look here' && p.id));
  // a steady load has no warm-up to show
  await s.store.putScreen(applyChanges(completeDesign(), [{ path: 'load.kind', value: 'steady' }]));
  assert.match(await show({ time: 10 }), /no transient run/);
  await c.close();
});
