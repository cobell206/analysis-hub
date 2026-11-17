// The hosted service's saved designs (server/library.js): one user's library against a table, and over /mcp as two
// signed-in users, where neither may read the other's. The table is the one held in memory; with
// LIBRARY_TEST_TABLE=<a DynamoDB table with keys pk and sk> (and AWS credentials) the first test also runs on DynamoDB.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { authConfig, hostedAuth } from '../server/auth.js';
import { LIBRARY, dynamoTable, memoryTable, openLibrary, withSaved } from '../server/library.js';
import { mcpRouter } from '../server/mcp.js';
import { createScreen } from '../server/screen.js';

const tables = [['in memory', memoryTable]];
if (process.env.LIBRARY_TEST_TABLE) tables.push(['DynamoDB', () => dynamoTable(process.env.LIBRARY_TEST_TABLE)]);

for (const [where, open] of tables) {
  test(`a user's library, ${where}: names, replacing, limits, and nobody else's`, async () => {
    const lib = openLibrary(await open()), tag = `t${Date.now()}`, a = lib.forUser(`${tag}-a`), b = lib.forUser(`${tag}-b`);
    assert.deepEqual(await a.designs(), []);
    const first = await a.save({ name: ' Tall fins ', design: { fin: { H: 40 } }, metrics: { Rth: 0.31 }, note: 'first' });
    assert.deepEqual({ ...first, id: null, savedAt: null }, { id: null, name: 'Tall fins', design: { fin: { H: 40 } }, metrics: { Rth: 0.31 }, note: 'first', savedAt: null });
    await new Promise((r) => setTimeout(r, 5));
    await a.save({ name: 'Short', design: { fin: { H: 10 } } });
    assert.deepEqual((await a.designs()).map((d) => d.name), ['Short', 'Tall fins']); // newest first
    assert.deepEqual((await a.named('TALL FINS')).design, { fin: { H: 40 } }); // a name in any case
    assert.equal(await a.named('nothing'), null);

    // a name already there is refused, whatever its case, unless replace: then the same design is written over
    await assert.rejects(a.save({ name: 'tall FINS', design: {} }), /already saved/);
    const again = await a.save({ name: 'tall FINS', design: { fin: { H: 45 } } }, { replace: true });
    assert.equal(again.id, first.id); assert.equal(again.name, 'tall FINS'); assert.equal(again.metrics, null);
    assert.deepEqual((await a.designs()).map((d) => d.name), ['tall FINS', 'Short']);

    // what is refused
    await assert.rejects(a.save({ name: '', design: {} }), /name/);
    await assert.rejects(a.save({ name: 'x'.repeat(LIBRARY.name + 1), design: {} }), /name/);
    await assert.rejects(a.save({ name: 'list', design: [] }), /design/);
    await assert.rejects(a.save({ name: 'big', design: { pad: 'x'.repeat(LIBRARY.bytes) } }), /too large/);

    // the other user sees none of it, and their own design of the same name is theirs
    assert.deepEqual(await b.designs(), []); assert.equal(await b.named('Short'), null); assert.equal(await b.remove('Short'), false);
    await b.save({ name: 'Short', design: { fin: { H: 99 } } });
    assert.deepEqual((await a.named('short')).design, { fin: { H: 10 } });

    // "saved:<name>" in a tool's arguments becomes the design, for design and for each of designs
    const args = await withSaved({ design: 'saved:Short', designs: [{ label: 'x', design: 'saved: tall fins' }, { design: 'default' }, { design: { fin: {} } }], other: 1 }, a);
    assert.deepEqual(args, { design: { fin: { H: 10 } }, designs: [{ label: 'x', design: { fin: { H: 45 } } }, { design: 'default' }, { design: { fin: {} } }], other: 1 });
    await assert.rejects(withSaved({ design: 'saved:gone' }, a), /No saved design named "gone"/);

    assert.equal(await a.remove('SHORT'), true); assert.equal(await a.remove('SHORT'), false);
    assert.equal(await a.remove('tall fins'), true); assert.equal(await b.remove('short'), true);
    assert.deepEqual(await a.designs(), []);
    assert.throws(() => lib.forUser(''), /user/);
  });
}

test('a full library takes no new name, but still replaces', async () => {
  const lib = openLibrary(memoryTable()).forUser('u');
  for (let i = 0; i < LIBRARY.designs; i++) await lib.save({ name: `d${i}`, design: { i } });
  await assert.rejects(lib.save({ name: 'one more', design: {} }), /full/);
  await lib.save({ name: 'd3', design: { i: 'again' } }, { replace: true });
  assert.equal((await lib.designs()).length, LIBRARY.designs);
});

// ---- over /mcp, signed in ----
const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE', MCP = 'https://app.example.com/mcp';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
const token = (sub) => new SignJWT({ iss: ISSUER, aud: MCP, sub, token_use: 'access', client_id: 'dcr_1example' }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('5m').sign(privateKey);
const app = express();
app.use('/mcp', mcpRouter(createScreen(), null, hostedAuth(authConfig({ AUTH_ISSUER: ISSUER, MCP_URL: MCP }), keys), openLibrary(memoryTable())));
const server = app.listen(0, '127.0.0.1');
after(() => server.close());
await new Promise((r) => server.once('listening', r));
const rpc = async (method, params, bearer) => (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${bearer}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})).json()).result;
const call = async (name, args, bearer) => { const r = await rpc('tools/call', { name, arguments: args }, bearer); return { error: r.isError ? r.content[0].text : null, value: r.isError ? null : JSON.parse(r.content[0].text) }; };

test('signed in: a design saved, listed, used by name and deleted, and only by its owner', async () => {
  const ann = await token('ann'), bob = await token('bob');
  const names = (await rpc('tools/list', {}, ann)).tools.map((t) => t.name);
  for (const t of ['list_designs', 'save_design', 'delete_design', 'evaluate_design']) assert.ok(names.includes(t), t);
  for (const t of ['current_design', 'propose_design', 'optimize_design', 'run_cfd_check']) assert.ok(!names.includes(t), t);
  assert.match((await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, ann)).instructions, /saved to the user's account/);

  // saved as solved: the design complete, with its metrics
  const saved = await call('save_design', { name: '30 fins', note: 'more fins', design: 'default', changes: [{ path: 'fin.N', value: 30 }] }, ann);
  assert.equal(saved.error, null);
  assert.equal(saved.value.design, 'saved:30 fins'); assert.ok(saved.value.metrics.Rth > 0); assert.equal(saved.value.note, 'more fins');
  assert.deepEqual((await call('list_designs', {}, ann)).value.map((d) => d.name), ['30 fins']);

  // by name it is the design that was saved: the same answer as the default with the change, here and among several
  const direct = await call('evaluate_design', { design: 'default', changes: [{ path: 'fin.N', value: 30 }] }, ann);
  const byName = await call('evaluate_design', { design: 'saved:30 fins' }, ann);
  assert.equal(byName.error, null); assert.equal(byName.value.metrics.Rth, direct.value.metrics.Rth); assert.equal(byName.value.metrics.Rth, saved.value.metrics.Rth);
  const many = await call('evaluate_designs', { designs: [{ design: 'saved:30 fins' }, { design: 'default' }] }, ann);
  assert.equal(many.error, null);

  // a second save under the name asks first; replace writes over it
  assert.match((await call('save_design', { name: '30 FINS', design: 'default' }, ann)).error, /already saved/);
  assert.equal((await call('save_design', { name: '30 fins', design: 'default', replace: true }, ann)).error, null);
  // a design that doesn't check is not saved
  assert.ok((await call('save_design', { name: 'bad', design: 'default', changes: [{ path: 'fin.N', value: -3 }] }, ann)).error);
  assert.equal((await call('list_designs', {}, ann)).value.length, 1);

  // the other user: an empty library, no reading or deleting of ann's, and still no screen
  assert.deepEqual((await call('list_designs', {}, bob)).value, []);
  assert.match((await call('evaluate_design', { design: 'saved:30 fins' }, bob)).error, /No saved design named "30 fins"/);
  assert.match((await call('delete_design', { name: '30 fins' }, bob)).error, /No saved design/);
  assert.match((await call('evaluate_design', { design: 'current' }, bob)).error, /no link to your page/);
  assert.equal((await call('list_designs', {}, ann)).value.length, 1);

  assert.deepEqual((await call('delete_design', { name: '30 fins' }, ann)).value, { deleted: '30 fins' });
  assert.deepEqual((await call('list_designs', {}, ann)).value, []);
});
