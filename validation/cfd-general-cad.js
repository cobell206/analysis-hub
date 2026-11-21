// Mesh an imported STL in a duct and solve for heat transfer or incompressible drag. Mesh-only mode checks the CAD too.
// node validation/cfd-general-cad.js <name or path.stl> [size ...] [--flow=z] [--up=y] [--mount=floor|float]
//   [--sink=mm] [--U=3] [--W=10] [--level=1] [--near=mm] [--layers='{json}'|--no-layers] [--margins='{json}']
//   [--flow-only] [--walls=wall|slip] [--floor=wall|slip] [--half] [--wake=length[:level[:grow]]] [--area=mm²]
//   [--tune='{json}'] [--mesh-only] [--procs=1] [--tag=x]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { K0 } from '../server/cfd/common.js';
import { dragAveraged, generalPartCase, partDragRows, partMonitor, partSettle } from '../server/cfd/generalPart.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';

const runs = fileURLToPath(new URL('../cfd/runs/', import.meta.url));
const args = process.argv.slice(2), opt = (key) => args.find((a) => a.startsWith(`--${key}=`))?.slice(key.length + 3);
const [part, ...sizes] = args.filter((a) => !a.startsWith('--'));
if (!part) throw new Error('Pass a CAD name or a path to an ASCII STL, followed by one or more sizes in mm.');
const meshOnly = args.includes('--mesh-only'), flowOnly = args.includes('--flow-only'), tag = opt('tag') ?? '';
const isPath = /\.stl$/i.test(part);
if (!isPath && (!/^[\w.-]+$/.test(part) || ['.', '..'].includes(part))) {
  throw new Error('Pass a bare CAD name or a path ending in .stl.');
}
const name = (isPath ? path.parse(part).name : part).replace(/[^\w.-]/g, '-');
const stlPath = isPath ? path.resolve(part) : path.join(runs, 'cad', part, 'part.stl');
if (!/^[\w.-]*$/.test(tag)) throw new Error('Use letters, numbers, underscores, dots or hyphens in the tag.');
if (args.includes('--no-layers') && opt('layers') !== undefined) throw new Error('Use --layers or --no-layers.');

function json(key) {
  const value = JSON.parse(opt(key) ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Use a JSON object for --${key}.`);
  return value;
}

const numOpt = (name, fallback) => opt(name) === undefined ? fallback : Number(opt(name));
const wakeFields = opt('wake')?.split(':');
if (wakeFields?.length > 3) throw new Error('Use --wake=length[:level[:grow]].');
const [wakeLength, wakeLevel, wakeGrow] = wakeFields ?? [];
const tune = json('tune');
tune.procs = numOpt('procs', tune.procs ?? 1);
const opts = { flow: opt('flow'), up: opt('up'), mount: opt('mount'), meshOnly,
  sink: numOpt('sink'), U: numOpt('U'), W: numOpt('W'), level: numOpt('level', 1), near: numOpt('near'),
  layers: args.includes('--no-layers') ? false : json('layers'), margins: json('margins'), solid: !flowOnly,
  walls: opt('walls'), floor: opt('floor'), half: args.includes('--half'), area: numOpt('area'),
  wake: wakeFields && { length: Number(wakeLength), level: wakeLevel ? Number(wakeLevel) : undefined,
    grow: wakeGrow ? Number(wakeGrow) : undefined } };

const num = (v) => v != null && v !== '' && Number.isFinite(+v) ? +v : null;
const read = (s, re) => num(re.exec(s)?.[1]?.replace(/[.,]$/, ''));
const check = (s) => ({
  cells: read(s, /^\s*cells:\s+(\d+)/m),
  quality: /Mesh OK/.test(s) ? 'ok' : (/Failed \d+ mesh checks/.exec(s)?.[0] ?? null),
  nonOrtho: read(s, /non-orthogonality Max:\s+(\S+)/),
  skewness: read(s, /Max skewness\s*=\s*(\S+)/),
  aspectRatio: read(s, /Max aspect ratio\s*=\s*(\S+)/),
});

function meshResults(log, meta) {
  const report = Object.fromEntries(log('MESH_REPORT').trim().split('\n').filter(Boolean)
    .map((line) => { const [key, ...values] = line.split(/\s+/); return [key, values.map(num)]; }));
  const [requested, achieved, faces, coveredFaces, coveredArea] = report.layers ?? [];
  const [volume, , volumeErrorPct, wettedArea, , areaErrorPct, coveragePct] = report.geometry ?? [];
  const snapTolerance = num(log('SNAP_TOLERANCE').trim());
  const snappy = snapTolerance === null ? '' : log(`log.snappyHexMesh.${snapTolerance}`);
  return {
    meshSeconds: num(log('MESH_SECONDS').trim()), snapTolerance,
    snappyIllegalFaces: /Finished meshing without any errors/.test(snappy) ? 0
      : read(snappy, /Finished meshing with (\d+) illegal faces/),
    regions: report.regions?.[0] ?? null,
    fluid: check(log('log.checkMesh.fluid')), ...(meta.solid ? { solid: check(log('log.checkMesh.solid')) } : {}),
    layers: { requested: meta.layers?.n ?? 0, achieved: achieved ?? null, coveragePct: coveragePct ?? null,
      faces: faces ?? null, coveredFaces: coveredFaces ?? null, coveredArea: coveredArea ?? null,
      zeroAdded: requested > 0 ? coveredFaces === 0 : null },
    stlVolume: meta.stlVolume, stlArea: meta.stlArea,
    ...(meta.solid ? { solidVolume: volume ?? null, exactSolidVolume: meta.exactSolidVolume }
      : { fluidVolume: volume ?? null, exactFluidVolume: meta.exactFluidVolume }), volumeErrorPct: volumeErrorPct ?? null,
    wettedArea: wettedArea ?? null, exactWettedArea: meta.exactWettedArea, areaErrorPct: areaErrorPct ?? null,
    ...(meta.solid && meta.mount === 'floor' ? { footprintArea: report.footprint?.[0] ?? null } : {}),
  };
}

function solveResults(dir, log, run, meta) {
  const m = readMonitors(dir), last = (key) => partMonitor(m, key).at(-1)?.[1];
  const solverLog = log(`log.${meta.solver}`);
  const iterations = Number([...solverLog.matchAll(/^Time = (\d+)\s*$/gm)].at(-1)?.[1]) || null;
  // Convert the volumetric flux to mass flow in the incompressible case.
  const outletFlow = num(last('outletFlow') * meta.scale * (meta.solid ? 1 : meta.rho));
  if (!meta.solid) {
    const rows = partDragRows(m, meta.scale).slice(-dragAveraged(run.settled));
    const mean = (fn) => num(rows.reduce((sum, row) => sum + fn(row), 0) / rows.length);
    const drag = mean((r) => r[1]), pressureDrag = mean((r) => r[2]), viscousDrag = mean((r) => r[3]);
    const dragSD = Math.sqrt(mean((r) => (r[1] - drag) ** 2) ?? NaN);
    const rhoIn = meta.rho, inletP = last('inletP') * rhoIn, outletP = last('outletP') * rhoIn;
    return { iterations, settled: run.settled, samples: rows.length, drag, dragSD: num(dragSD), pressureDrag,
      viscousDrag, rhoIn, outletFlow, inletP: num(inletP), outletP: num(outletP), dp: num(inletP - outletP),
      cd: drag === null ? null : drag / (0.5 * rhoIn * meta.U ** 2 * meta.area * 1e-6), minutes: run.ms / 60000 };
  }
  const Tk = K0 + meta.Tin, rise = (key) => num(last(key) - Tk);
  const outletT = new Map(partMonitor(m, 'outletT'));
  const heatBalanceTrend = partMonitor(m, 'outletFlow').flatMap(([iteration, flow]) => {
    const outletW = num(flow * meta.scale * meta.cp * (outletT.get(iteration) - Tk));
    const errorPct = meta.heatIn && outletW !== null ? 100 * (outletW / meta.heatIn - 1) : null;
    return outletW === null ? [] : [{ iteration, outletW, errorPct }];
  });
  return {
    iterations, settled: run.settled,
    inletP: num(last('inletP')), outletP: num(last('outletP')), dp: num(last('inletP') - last('outletP')),
    partMax: rise('partMax'), partMean: rise('partMean'), Tout: rise('outletT'), outletFlow,
    ...(meta.mount === 'floor' ? { heaterMean: rise('heaterMean'), heaterMax: rise('heaterMax') } : {}),
    heatIn: meta.heatIn, heatBalancePct: heatBalanceTrend.at(-1)?.errorPct ?? null, heatBalanceTrend,
    minutes: run.ms / 60000,
  };
}

const out = [];
for (const size of sizes.length ? sizes : ['1']) {
  const { files, meta, stl } = await generalPartCase(stlPath, { ...opts, size }, tune);
  const label = `cad-${name}-${size}${meta.level ? `-L${meta.level}` : ''}${tag}`, dir = path.join(runs, label);
  if (!/^[\w.+-]+$/.test(label)) throw new Error('Use one number or dx x dy x dz without spaces for the size.');
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) {
    throw new Error(`Run directory already exists. Choose another --tag (${dir}).`);
  }
  writeCase(dir, files);
  fs.copyFileSync(stl.from, path.join(dir, stl.to));
  const run = await runCase(dir, { cpus: 1, solver: meta.solver, settle: meshOnly ? undefined : partSettle(meta),
    onLine: (line) => { if (/^(WARNING|ERROR):/.test(line)) console.error(line); } });
  const log = (file) => { try { return fs.readFileSync(path.join(dir, file), 'utf8'); } catch { return ''; } };
  const row = { name: label, size, level: meta.level, mount: meta.mount, ok: run.ok, ...meshResults(log, meta),
    ...(flowOnly ? { frontalArea: meta.area, areaPixel: meta.areaPixel } : {}),
    ...(meshOnly ? {} : solveResults(dir, log, run, meta)) };
  if (run.ok && flowOnly && !meshOnly && row.cd === null) {
    console.error(`Missing drag samples in ${dir}.`);
    row.ok = false;
    process.exitCode = 1;
  }
  if (!run.ok) {
    const latest = fs.readdirSync(dir).filter((file) => file.startsWith('log.'))
      .map((file) => [file, fs.statSync(path.join(dir, file)).mtimeMs]).sort((a, b) => b[1] - a[1])[0]?.[0];
    console.error((latest ? log(latest) : run.log).trim().slice(-2000));
    process.exitCode = 1;
  }
  out.push(row);
  console.log(JSON.stringify(row));
}

const fmt = (v, digits = 2) => v == null ? '—' : v.toFixed(digits);
const pct = (v, digits = 1) => v == null ? '—' : `${fmt(v, digits)}%`;
const sci = (v) => v == null ? '—' : v.toExponential(3);
const table = (items) => console.log(`| ${items.join(' | ')} |`);
const header = flowOnly
  ? ['Case', 'Cells', 'Mesh (s)', 'Snap tol.', 'Mesh quality', 'Layers (mean / wall)', 'Wetted area error']
  : ['Case', 'Fluid / solid cells', 'Mesh (s)', 'Snap tol.', 'Quality (fluid / solid)',
    'Layers (mean / wall)', 'Solid volume error', 'Wetted area error'];
if (flowOnly) {
  if (!meshOnly) header.push('Iter.', 'Settled at', 'Drag ± SD (N)', 'Pressure / viscous');
  header.push('Frontal area (mm²)');
  if (!meshOnly) header.push('Cd', 'Min.');
} else if (!meshOnly) header.push('Iter.', 'Settled at', 'Δp (Pa)', 'Part max / mean rise (°C)', 'Outlet rise (°C)',
  'Heat balance error', 'Min.');
console.log(flowOnly ? '\nFrontal area from the STL uses 2048 pixels across its longer projected dimension unless supplied.' : '');
table(header);
table(header.map(() => '---'));
for (const r of out) {
  const cells = fmt(r.fluid.cells, 0) + (flowOnly ? '' : ` / ${fmt(r.solid.cells, 0)}`);
  const snappy = r.snappyIllegalFaces ? ` (snappy: ${r.snappyIllegalFaces} illegal faces)` : '';
  const quality = (r.fluid.quality ?? '—') + (flowOnly ? '' : ` / ${r.solid.quality ?? '—'}`) + snappy;
  const layers = r.layers.requested ? `${fmt(r.layers.achieved)} / ${pct(r.layers.coveragePct)}` : 'off';
  const items = [r.name, cells, fmt(r.meshSeconds, 0), fmt(r.snapTolerance, 0), quality, layers];
  if (!flowOnly) items.push(pct(r.volumeErrorPct));
  items.push(pct(r.areaErrorPct));
  if (!meshOnly) items.push(fmt(r.iterations, 0), fmt(r.settled, 0));
  if (flowOnly) {
    const share = (force) => pct(r.drag ? 100 * force / r.drag : null);
    if (!meshOnly) items.push(`${sci(r.drag)} ± ${sci(r.dragSD)}`, `${share(r.pressureDrag)} / ${share(r.viscousDrag)}`);
    items.push(fmt(r.frontalArea));
    if (!meshOnly) items.push(fmt(r.cd, 3), fmt(r.minutes));
  } else if (!meshOnly) items.push(fmt(r.dp),
    `${fmt(r.partMax)} / ${fmt(r.partMean)}`, fmt(r.Tout), pct(r.heatBalancePct), fmt(r.minutes));
  table(items);
}
