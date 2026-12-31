// The FEA tools (server/fea/tools.js) through the SDK's own client: with the importer and solver stood in for, then the
// whole loop over HTTP on a small bracket with the real ones, a restart in the middle.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createFeaJobs } from '../server/fea/jobs.js';
import { createFeaParts } from '../server/fea/parts.js';
import { mcpRouter, mcpServer } from '../server/mcp.js';
import { openDb } from '../server/pg.js';
import { createScreen } from '../server/screen.js';
import { createStore } from '../server/store.js';
import { bracketStep, dockerSkip, IMAGE } from './fixtures/feaBracket.js';
import { describeCube, solvedCube, STEP } from './fixtures/feaCube.js';

const NAMES = ['cancel_fea', 'check_fea', 'describe_fea', 'describe_part', 'run_fea'];
const callOn = (client) => async (name, args = {}) => {
  const { content, isError } = await client.callTool({ name, arguments: args });
  const picture = content.find((c) => c.type === 'image');
  return isError ? { error: content[0].text } : { value: JSON.parse(content[0].text), bytes: content[0].text.length, picture: picture && Buffer.from(picture.data, 'base64') };
};
const temp = (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fea-mcp-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
async function inMemory(t, fea) {
  const [a, b] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'test', version: '1' });
  await mcpServer(createScreen(), undefined, null, undefined, undefined, fea).connect(a);
  await client.connect(b);
  t.after(() => client.close());
  return { client, call: callOn(client) };
}
async function fixture(t, { solve = async (dir, request) => solvedCube(request), describe = describeCube, partWait } = {}) {
  const root = temp(t), parts = createFeaParts(root, { describe }), jobs = createFeaJobs(root, null, { parts, solve });
  const file = path.join(root, 'cube.step');
  fs.writeFileSync(file, STEP);
  return { root, file, parts, jobs, ...await inMemory(t, { parts, jobs, page: 'http://localhost:3100/fea', partWait }) };
}

test('the tools are there when the server has the solver, and only then', async (t) => {
  const { client } = await fixture(t), without = await inMemory(t, null);
  const names = async (c) => (await c.listTools()).tools.map((tool) => tool.name).filter((name) => /fea|part$/.test(name)).sort();
  assert.deepEqual(await names(client), NAMES);
  assert.deepEqual(await names(without.client), []);
  assert.match(client.getInstructions(), /describe_fea first/);
  assert.doesNotMatch(without.client.getInstructions(), /describe_fea/);
});

test('describe_fea gives the units, the materials and what is assumed', async (t) => {
  const { call } = await fixture(t), { value } = await call('describe_fea');
  assert.match(value.materials.al6061, /6061.*E 68900.*yield 276/);
  assert.match(value.assumed, /^Linear static/);
  assert.equal(value.units.force, 'N');
  assert.match(value.mesh, /result's mesh .* is the finer one/);
});

test('describe_part reads a STEP file by path or id, and a description picks faces', async (t) => {
  const { call, file } = await fixture(t), { value, picture } = await call('describe_part', { path: file });
  assert.deepEqual([value.name, value.sizeMm, value.faceCount, value.solids], ['cube.step', [10, 10, 10], 6, 1]);
  assert.deepEqual(value.faces[5], { id: 6, type: 'plane', area: 100, centre: [5, 5, 10], normal: [0, 0, 1] });
  assert.equal(value.groups.length, 6);
  assert.equal(picture.toString('latin1', 1, 4), 'PNG');
  const top = await call('describe_part', { id: value.id, faces: { normal: '+z' }, picture: false });
  assert.deepEqual([top.value.faces.map((f) => f.id), top.picture], [[6], undefined]);
  assert.match((await call('describe_part', { id: value.id, path: file })).error, /a path or an id/);
  assert.match((await call('describe_part', { id: '../../etc' })).error, /No such part/);
  assert.match((await call('describe_part', { id: value.id, faces: {} })).error, /empty description/);
  assert.match((await call('describe_part', { id: value.id, faces: { within: 2 } })).error, /empty description/);
  assert.match((await call('describe_part', { id: value.id, faces: { within: 2, minArea: 1 } })).error, /give near too/);
  const none = await call('describe_part', { id: value.id, faces: { type: 'cylinder' } });
  assert.match(none.error, /No face fits \{"type":"cylinder"\}/);
  assert.equal(none.picture, undefined);
});

test('a path reaches STEP files only, and every refusal reads the same', async (t) => {
  const { call, root, file } = await fixture(t), at = (name) => path.join(root, name);
  fs.writeFileSync(at('secret.txt'), 'the secret');
  fs.writeFileSync(at('secret.step'), 'the secret');
  fs.symlinkSync(at('secret.txt'), at('link.step'));
  fs.mkdirSync(at('folder.step'));
  fs.symlinkSync(file, at('good.stp'));
  const refusals = [at('secret.txt'), at('secret.step'), at('link.step'), at('folder.step'), at('missing.step'), `${file}\0.txt`,
    'cube.step', '/etc/passwd', '/dev/zero', `${root}/cube.step/../secret.txt`].map((p) => call('describe_part', { path: p }));
  const errors = new Set((await Promise.all(refusals)).map((r) => r.error));
  assert.deepEqual([...errors], ['No STEP file at that path. Give the full path of a .step or .stp file on the machine the server runs on.']);
  assert.equal((await call('describe_part', { path: at('good.stp') })).value.name, 'cube.step');
  fs.truncateSync(file, 151 * 1024 * 1024);
  assert.match((await call('describe_part', { path: file })).error, /over 150 MB/);
});

test('a pick of some faces of a group says how many of the group it is', async (t) => {
  const describe = async () => {
    const cube = await describeCube();
    return { ...cube, faces: cube.faces.map((f) => (f.id >= 5 ? { ...f, group: '2 planes, facing z' } : f)) };
  };
  const { call, file } = await fixture(t, { describe }), { value: part } = await call('describe_part', { path: file, picture: false });
  assert.deepEqual(part.groups.map((g) => g.group).slice(-1), ['2 planes, facing z']);
  const one = await call('describe_part', { id: part.id, faces: { normal: '+z' }, picture: false });
  assert.deepEqual(one.value.groups, [{ group: '1 of 2 planes, facing z', faces: [6] }]);
  const run = await call('run_fea', { part: part.id, material: 'al6061', supports: [{ faces: [5, 6] }], cases: [{ loads: [{ faces: [1], type: 'force', vector: [1, 0, 0] }] }] });
  assert.deepEqual(run.value.used.supports[0].are, ['2 planes, facing z']);
  const some = await call('run_fea', { part: part.id, material: 'al6061', supports: [{ faces: [5] }], cases: [{ loads: [{ faces: [1], type: 'force', vector: [1, 0, 0] }] }] });
  assert.deepEqual(some.value.used.supports[0].are, ['1 of 2 planes, facing z']);
});

test('describe_part answers at once that a large part is still being read, and a second ask picks it up', async (t) => {
  let release, reads = 0;
  const describe = async () => { reads++; await new Promise((resolve) => { release = resolve; }); return describeCube(); };
  const { call, file } = await fixture(t, { describe, partWait: 0.05 });
  const first = await call('describe_part', { path: file });
  assert.equal(first.value.reading, true);
  for (let i = 0; i < 100 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = await call('describe_part', { path: file, picture: false });
  assert.deepEqual([second.value.name, reads], ['cube.step', 1]);
});

test('a part with hundreds of faces is told in groups, with the largest faces listed', async (t) => {
  const describe = async () => {
    const cube = await describeCube();
    return { ...cube, faces: Array.from({ length: 300 }, (_, i) => ({ ...cube.faces[5], id: i + 1, area: i + 1, group: '300 planes, facing z' })) };
  };
  const { call, file } = await fixture(t, { describe }), { value, bytes } = await call('describe_part', { path: file, picture: false });
  assert.deepEqual([value.groups.length, value.groups[0].faces.length, value.faces.length, value.faces[0].id], [1, 300, 80, 221]);
  assert.match(value.more, /80 largest of 300/);
  assert.ok(bytes < 12_000, `${bytes} characters`);
});

test('run_fea picks faces by description, says what it used, and check_fea draws the result', async (t) => {
  const { call, file } = await fixture(t), { value: part } = await call('describe_part', { path: file });
  const study = { part: part.id, material: 'al6061', supports: [{ name: 'Floor', faces: { normal: '-z' } }],
    cases: [{ name: 'Down', loads: [{ faces: [6], type: 'force', vector: [0, 0, -100] }] },
      { name: 'Side', loads: [{ faces: [{ normal: '+x' }, 4], type: 'pressure', value: 2 }] }] };
  const { value, bytes } = await call('run_fea', study);
  assert.equal(value.status, 'done');
  assert.deepEqual(value.used.supports, [{ name: 'Floor', faces: [5], are: ['1 plane, facing -z'] }]);
  assert.deepEqual(value.used.cases[1].loads[0].faces, [2, 4]);
  assert.equal(value.used.mesh.size, part.meshSizeMm.suggested);
  assert.deepEqual([value.result.confirmed, value.result.cases[0].factorOnYield, value.result.cases[0].peaks[0].state], [true, 5.52, 'settled']);
  assert.match(value.assumed, /Held faces do not move at all/);
  assert.equal(value.page, `http://localhost:3100/fea?job=${value.id}`, 'a page, when the server is given one');
  assert.ok(bytes < 4000, `${bytes} characters`);
  const seen = await call('check_fea', { id: value.id, case: 'side', field: 'displacement', deform: 'auto', view: 'top' });
  assert.deepEqual([seen.value.picture.case, seen.picture.toString('latin1', 1, 4)], ['Side', 'PNG']);
  assert.match((await call('check_fea', { id: value.id, case: 'Up' })).error, /There are: Down, Side/);

  const refused = async (change, sentence) => assert.match((await call('run_fea', { ...study, ...change })).error, sentence);
  await refused({ part: 'none' }, /No such part/);
  await refused({ material: 'wood' }, /No material "wood".*al6061/);
  await refused({ material: 'constructor' }, /No material/);
  await refused({ supports: [{ name: 'Bolts', faces: { type: 'cylinder' } }] }, /Bolts: no face fits/);
  await refused({ supports: [{ faces: [7] }] }, /no face 7/);
  await refused({ supports: [{ faces: { colour: 'red' } }] }, /colour|Unrecognized|Invalid/i);
  assert.match((await call('check_fea', { id: 'none' })).error, /No such FEA job/);
});

test('an unconfirmed stress comes with no factor and says so', async (t) => {
  const solve = async (dir, request) => solvedCube(request, [[{ stress: request.mesh.size === 2 ? 100 : 140 }]]);
  const { call, file } = await fixture(t, { solve }), { value: part } = await call('describe_part', { path: file, picture: false });
  const run = async (mesh) => (await call('run_fea', { part: part.id, material: 's235', mesh, supports: [{ faces: [5] }],
    cases: [{ loads: [{ faces: [6], type: 'force', vector: [0, 0, -100] }] }] })).value.result;
  const rising = await run({ size: 2 }), once = await run({ size: 2, check: false });
  assert.deepEqual([rising.cases[0].factorOnYield, rising.cases[0].settledStressMPa, rising.cases[0].peaks[0].state], [null, null, 'still rising']);
  assert.deepEqual([once.confirmed, once.cases[0].factorOnYield, once.cases[0].peaks[0].state], [false, null, 'one mesh only, not confirmed']);
  assert.doesNotMatch(JSON.stringify([rising, once]), /\bsafe\b/i);
});

test('the whole loop over HTTP on a real part, with a cancelled job and a restart', { skip: dockerSkip(), timeout: 400_000 }, async (t) => {
  const root = temp(t), file = path.join(root, 'bracket.step'), data = path.join(root, 'data');
  fs.writeFileSync(file, await bracketStep(t));
  const start = async () => {
    const db = await openDb(data), store = createStore(db).of('local');
    const parts = createFeaParts(root), jobs = createFeaJobs(root, store, { parts, image: IMAGE }), cut = await jobs.recover();
    const server = express().use('/mcp', mcpRouter(createScreen(), null, undefined, { parts, jobs })).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
    const stop = async () => { jobs.close(); await client.close(); server.closeAllConnections(); server.close(); await new Promise((r) => setTimeout(r, 1500)); await db.close(); };
    return { call: callOn(client), cut, stop };
  };
  let server = await start();
  const { value: part, picture } = await server.call('describe_part', { path: file });
  assert.ok(part.solids === 1 && !part.problems.length && picture.length > 5000);
  assert.ok(part.groups.some((g) => g.group === '2 holes, Ø5, along x'), JSON.stringify(part.groups));
  const study = { part: part.id, material: 'al6061', mesh: { size: 4 }, supports: [{ name: 'Wall', faces: { normal: '-x' } }],
    cases: [{ name: 'Down', loads: [{ name: 'Hole', faces: { type: 'cylinder', axis: 'z' }, type: 'force', vector: [0, 0, -200] }] }] };

  const first = (await server.call('run_fea', { ...study, wait: 0 })).value, second = (await server.call('run_fea', { ...study, wait: 0 })).value;
  assert.deepEqual([second.status, second.position], ['queued', 1]);
  assert.match(second.next, /check_fea/);
  assert.equal((await server.call('cancel_fea', { id: second.id })).value.status, 'cancelled');
  let done;
  do done = await server.call('check_fea', { id: first.id, wait: 50 }); while (['queued', 'running'].includes(done.value.status));
  assert.equal(done.value.status, 'done', done.value.error);
  const [step] = done.value.result.cases;
  t.diagnostic(`${done.value.seconds} s, ${JSON.stringify(step.peaks[0])}, factor ${step.factorOnYield}, ${done.bytes} characters`);
  assert.ok(step.peaks[0].state === 'settled' && step.factorOnYield > 3 && step.factorOnYield < 6, JSON.stringify(step));
  assert.ok(done.picture.length > 10_000 && done.bytes < 4000);

  const cut = (await server.call('run_fea', { ...study, wait: 1 })).value;
  assert.equal(cut.status, 'running');
  await server.stop();
  server = await start();
  t.after(() => server.stop());
  assert.equal(server.cut, 1);
  const lost = (await server.call('check_fea', { id: cut.id })).value;
  assert.deepEqual([lost.status, lost.error], ['failed', 'The server stopped before it finished.']);
  const again = await server.call('check_fea', { id: first.id });
  assert.deepEqual(again.value, done.value);
  assert.deepEqual(again.picture, done.picture);
  assert.equal((await server.call('check_fea', { id: second.id })).value.status, 'cancelled');
  assert.equal((await server.call('run_fea', { ...study, mesh: { size: 6, check: false }, wait: 50 })).value.status, 'done');
});

test('server.js gives the tools the Stress page\'s address, so a result links to the page that now exists', () => {
  const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /mcpRouter\([^\n]*page: `http:\/\/localhost:\$\{PORT\}\/fea`/);
});
