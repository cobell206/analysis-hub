// The local-only guard on /api and /mcp (server/local.js): another Host (DNS rebinding) and another site's Origin are
// refused; this machine's page and tools without an Origin are let through.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { localOnly } from '../server/local.js';

const app = express();
app.use('/api', ...localOnly());
app.post('/api/x', (req, res) => res.json({ ok: true }));
const server = app.listen(0, '127.0.0.1');
after(() => server.close());
await new Promise((r) => server.once('listening', r));
const port = server.address().port;

const post = (headers) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/api/x', method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject); req.end();
});

test('this machine\'s page and local tools get through', async () => {
  assert.equal(await post({ Host: `127.0.0.1:${port}` }), 200);
  assert.equal(await post({ Host: `localhost:${port}`, Origin: `http://localhost:${port}` }), 200);
  assert.equal(await post({ Host: `127.0.0.1:${port}`, Origin: 'http://127.0.0.1:5173' }), 200);
});

test('another site\'s page and a rebound host name are refused', async () => {
  assert.equal(await post({ Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' }), 403);
  assert.equal(await post({ Host: `evil.example:${port}` }), 403);
  assert.equal(await post({ Host: `127.0.0.1:${port}`, Origin: 'null' }), 403);
});
