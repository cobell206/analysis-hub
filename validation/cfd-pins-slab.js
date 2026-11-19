// Compare the O-grid and snappy meshes on a thin, heated pin slice. Each case runs serially in Docker and prints
// its pressure drop, pressure and viscous pin drag per metre of depth, and flow-weighted temperature rise.
// node validation/cfd-pins-slab.js ref[:a,r,rr] | size[:Llevel][:layers][:near=mm] ...
//   [--tune='{}'] [--schemes='{}'] [--tag=x]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { K0 } from '../server/cfd/common.js';
import { generalSettle } from '../server/cfd/general.js';
import { slabGeneral, slabReference } from '../server/cfd/pinSlab.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { FIN_DEFAULTS } from '../src/lib/thermal/design.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const runs = fileURLToPath(new URL('../cfd/runs/', import.meta.url));
const args = process.argv.slice(2), opt = (key) => args.find((a) => a.startsWith(`--${key}=`))?.slice(key.length + 3);
if (args.some((a) => a.startsWith('--') && !/^--(tune|schemes|tag|procs)=/.test(a))) {
  throw new Error('Use --tune, --schemes, --tag or --procs=1.');
}
const tag = opt('tag') ?? '', specs = args.filter((a) => !a.startsWith('--'));
if (!/^[\w.-]*$/.test(tag)) throw new Error('Use letters, numbers, underscores, dots or hyphens in the tag.');
if (!specs.length) throw new Error('Give at least one case, such as ref:5,10,6 or 0.5:L1:layers:near=1.5.');
const d = completeDesign({ fin: { ...FIN_DEFAULTS['pin-staggered'], type: 'pin-staggered' },
  coolant: { fluid: 'air', spec: 'velocity', U: 3, Tin: 25 } });
function jsonOption(key) {
  const value = JSON.parse(opt(key) ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`--${key} needs a JSON object.`);
  return value;
}
const tune = jsonOption('tune');
if (+(opt('procs') ?? tune.procs ?? 1) !== 1) throw new Error('The slab cases run serially. Use --procs=1.');
tune.schemes = { ...tune.schemes, ...jsonOption('schemes') };

function parse(spec) {
  const [name, ...options] = spec.split(':');
  if (name === 'ref') {
    if (!options.length) return { spec, ref: true, tune };
    if (options.length !== 1 || !/^\d+,\d+(?:,\d+(?:\.\d+)?)?$/.test(options[0])) {
      throw new Error(`Use ref:a,r,rr for reference counts in ${spec}.`);
    }
    const [a, r, rr] = options[0].split(',').map(Number);
    return { spec, ref: true, counts: { a, r, rr }, tune };
  }
  const settings = { ...tune }, seen = new Set();
  for (const option of options) {
    const key = option === 'layers' ? 'layers' : /^L\d+$/.test(option) ? 'level' : /^near=\S+$/.test(option) ? 'near' : '';
    if (!key || seen.has(key)) throw new Error(`Invalid or repeated option "${option}" in ${spec}.`);
    seen.add(key);
    if (key === 'layers') settings.layers = settings.layers || {};
    if (key === 'level') settings.level = +option.slice(1);
    if (key === 'near') settings.near = +option.slice(5);
  }
  return { spec, size: +name, tune: settings };
}

const find = (m, name) => Object.entries(m).find(([k]) => k.split('/').includes(name))?.[1] ?? [];
function samples(dir, Tin) {
  const m = readMonitors(dir), byTime = (name) => new Map(find(m, name).map(([t, v]) => [t, v]));
  const outletP = byTime('outletP'), outletT = byTime('outletT');
  const flow = find(m, 'inletP').map(([t, p]) => [t, p - outletP.get(t), outletT.get(t) - Tin - K0])
    .filter((r) => r.every(Number.isFinite));
  const forces = Object.entries(m).find(([key]) => key.includes('pinForces/') && /\/force(?:s)?\.dat$/.test(key))?.[1] ?? [];
  return { flow, forces };
}

const settle = { window: generalSettle.window, tol: generalSettle.tol, read: (dir) => samples(dir, d.coolant.Tin).flow };
const number = (n) => Number.isFinite(n) ? n : null;
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
function results(dir, meta, run) {
  const log = (name) => read(path.join(dir, name)), check = log('log.checkMesh');
  const limit = log('TIME_LIMIT').trim(), { flow, forces } = samples(dir, meta.Tin), last = flow.at(-1)?.[0];
  // Use the same last window for forces and scalar monitors, including when a wake is still wobbling.
  const average = (data, column) => {
    const rows = data.filter((r) => r[0] <= last && r[0] > last - settle.window);
    return rows.reduce((s, r) => s + r[column], 0) / rows.length;
  };
  const layers = meta.layers && log('log.snappyHexMesh')
    .match(/^\s*pins[ \t]+\d+[ \t]+\d+[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]*$/m);
  return { status: limit ? `${limit}-limit` : !run.ok ? 'failed' : run.settled === null ? 'endTime' : 'settled',
    cells: number(+check.match(/^\s*cells:\s+(\d+)/m)?.[1]),
    mesh: /Mesh OK/.test(check) ? 'ok' : check.match(/Failed \d+ mesh checks?/)?.[0] ?? null,
    iterations: number(+[...run.log.matchAll(/^Time = (\d+)/gm)].at(-1)?.[1]), settled: run.settled,
    sampleIteration: last ?? null, seconds: run.ms / 1000,
    dp: number(average(flow, 1)), Tout: number(average(flow, 2)),
    pressureDrag: number(average(forces, 4) / meta.depth), viscousDrag: number(average(forces, 7) / meta.depth),
    ...(meta.layers ? { meanLayers: number(+layers?.[1]) } : {}),
  };
}

const out = [];
for (const item of specs.map(parse)) {
  const { files, meta } = item.ref ? slabReference(d, item.counts, item.tune) : slabGeneral(d, item.size, item.tune);
  const base = (item.ref ? `slab-ref-${Object.values(meta.counts).join('-')}`
    : `slab-${meta.size}${meta.level ? `-L${meta.level}` : ''}${meta.layers ? `-layers${meta.layers.n}` : ''}`
      + (item.tune.near === undefined ? '' : `-near${meta.near}`)) + (tag ? `-${tag}` : '');
  let name = base;
  for (let i = 2; fs.existsSync(path.join(runs, name)); i++) name = `${base}-${i}`;
  const dir = path.join(runs, name);
  writeCase(dir, files);
  const run = await runCase(dir, { cpus: 1, solver: meta.solver, settle });
  const row = { name, case: item.spec, ...meta, ...results(dir, meta, run) };
  if (row.status === 'failed') {
    console.error(`${name}\n${run.out.trim()}\n${run.log.trim().slice(-2000)}`);
    process.exitCode = 1;
  }
  out.push(row);
  console.log(JSON.stringify(row));
}

const fmt = (v, digits = 2) => v == null ? '—' : v.toFixed(digits);
const tableRow = (items) => console.log(`| ${items.join(' | ')} |`);
console.log('');
tableRow(['Case', 'Status', 'Cells', 'Iter.', 'Seconds', 'Δp (Pa)', 'Outlet rise (K)', 'Pressure (N/m)', 'Viscous (N/m)']);
tableRow(Array(9).fill('---'));
for (const r of out) tableRow([r.name, r.status, fmt(r.cells, 0), fmt(r.iterations, 0), fmt(r.seconds, 1),
  fmt(r.dp), fmt(r.Tout), fmt(r.pressureDrag, 4), fmt(r.viscousDrag, 4)]);
