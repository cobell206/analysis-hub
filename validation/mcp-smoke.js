// Against the running server (npm run dev): a stand-in page sends its design and listens for proposals; an agent
// (the SDK's HTTP client) reads the screen, sweeps, runs a batch, proposes a design; the page answers. Prints timings.
// `node validation/mcp-smoke.js`
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const BASE = 'http://127.0.0.1:3100';
const page = completeDesign(); page.fin.N = 18;
await fetch(`${BASE}/api/screen`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: page }) });
// the page's event stream
const ac = new AbortController(), got = [];
fetch(`${BASE}/api/events`, { signal: ac.signal }).then(async (res) => {
  const rd = res.body.getReader(), dec = new TextDecoder();
  for (;;) { const { value, done } = await rd.read(); if (done) break; const m = /data: (.*)/.exec(dec.decode(value)); if (m) got.push(JSON.parse(m[1])); }
}).catch(() => {});
await new Promise((r) => setTimeout(r, 200));

const client = new Client({ name: 'smoke', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return JSON.parse(r.content[0].text); };

const cur = await call('current_design');
console.log('current_design: fin.N =', cur.design.fin.N, '(the page sent 18)');
let t = performance.now();
const sw = await call('sweep_setting', { path: 'fin.N', from: 10, to: 34, steps: 13, grid: 'coarse' });
console.log(`sweep_setting fin.N, 13 points, coarse: ${(performance.now() - t).toFixed(0)} ms; best Rth at N =`, sw.rows.reduce((a, r) => (r.metrics.Rth < a.metrics.Rth ? r : a)).value);
for (const grid of ['coarse', 'normal']) {
  const designs = Array.from({ length: 64 }, (_, i) => ({ label: `N${10 + (i % 24)} H${30 + 5 * Math.floor(i / 24)}`, changes: [{ path: 'fin.N', value: 10 + (i % 24) }, { path: 'fin.H', value: 30 + 5 * Math.floor(i / 24) }] }));
  t = performance.now();
  const rows = await call('evaluate_designs', { designs, grid });
  const ms = performance.now() - t;
  console.log(`evaluate_designs, 64 designs, ${grid}: ${ms.toFixed(0)} ms, ${(64 / (ms / 1000)).toFixed(0)} designs/s, ${rows.filter((r) => r.error).length} errors`);
}
const p = await call('propose_design', { name: '24 fins', note: 'smoke test', changes: [{ path: 'fin.N', value: 24 }] });
await new Promise((r) => setTimeout(r, 200));
console.log('propose_design:', p.id, '; the page received', got.map((g) => g.name));
await fetch(`${BASE}/api/proposals/${p.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'dismissed' }) });
console.log('check_proposal after the page dismissed it:', (await call('check_proposal', { id: p.id })).status);
ac.abort(); await client.close();
