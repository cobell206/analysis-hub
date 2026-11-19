// The pin cell with its hand-built O-grid and with snappyHexMesh on a plain box. Compare the two CHT answers and
// measure the clipped pins' area, solid volume and optional fluid layers even when only the mesh is run. Needs Docker.
// node validation/cfd-general-pins.js [ref] [size ...] [--level=N] [--mesh-only] [--procs=N] [--layers='{json}']
//   [--near=mm] [--schemes='{json}'] [--ref-mesh='{json}'] [--tune='{json}'] [--tag=x]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelCase, MESHES, PIN_MESHES } from '../server/cfd/channel.js';
import { K0, dict } from '../server/cfd/common.js';
import { evenlyHeated } from '../server/cfd/compare.js';
import { generalSettle } from '../server/cfd/general.js';
import { generalPinCase } from '../server/cfd/generalPins.js';
import { readMonitors, runCase, writeCase } from '../server/cfd/run.js';
import { FIN_DEFAULTS } from '../src/lib/thermal/design.js';
import { completeDesign } from '../src/lib/thermal/settings.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2), opt = (key) => args.find((a) => a.startsWith(`--${key}=`))?.slice(key.length + 3);
const cases = args.filter((a) => !a.startsWith('--')), meshOnly = args.includes('--mesh-only'), tag = opt('tag') ?? '';
const d = evenlyHeated(completeDesign({ fin: { ...FIN_DEFAULTS['pin-staggered'], type: 'pin-staggered' } }));
const tune = { rans: { length: d.fin.D }, ...JSON.parse(opt('tune') ?? '{}') };
if (opt('layers') !== undefined) tune.layers = JSON.parse(opt('layers'));
if (opt('near') !== undefined) tune.near = +opt('near');
const procs = +(opt('procs') ?? tune.procs ?? (meshOnly ? 1 : 2)), level = +(opt('level') ?? tune.level ?? 0);
if (!Number.isInteger(procs) || procs < 1) throw new Error('Use a positive integer process count.');
if (!/^[\w.-]*$/.test(tag)) throw new Error('Use letters, numbers, underscores, dots or hyphens in the tag.');
Object.assign(tune, { procs, level });

// The documented k-ω SST result on the 136k reference mesh (docs/validation.md, Pin fins).
const REF = { heaterMean: 13.93, heaterMax: 14.42, Tout: 4.84,
  finTipMid: 10.12, finRootMid: 13.57, finTipEnd: 10.60, dp: 80.93 };
const settle = { ...generalSettle, read: (dir) => generalSettle.read(dir, readMonitors) };
const end = 'echo done > DONE';
const init = 'mkdir -p 0 && cp -r 0.regions/* 0/';

function jsonEntries(option) {
  const value = JSON.parse(opt(option) ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Use a JSON object for --${option}.`);
  return Object.entries(value);
}

function withSchemes(files) {
  const entries = {
    grad: ['fvSchemes', /(gradSchemes\s*\{\s*default\s+)[^;}]+;/],
    divU: ['fvSchemes', /(^\s*div\(phi,U\)\s+)[^;]+;/m],
    divH: ['fvSchemes', /(^\s*div\(phi,h\)\s+)[^;]+;/m],
    nonOrtho: ['fvSolution', /(\bnNonOrthogonalCorrectors\s+)\d+\s*;/],
  };
  for (const [key, value] of jsonEntries('schemes')) {
    if (!Object.hasOwn(entries, key)) throw new Error(`Unknown --schemes key: ${key}`);
    if (key === 'nonOrtho' ? !Number.isInteger(value) || value < 0
      : typeof value !== 'string' || !value.trim() || value.includes(';')) {
      throw new Error(`Invalid --schemes value for ${key}.`);
    }
    const [name, pattern] = entries[key], file = `system/fluid/${name}`;
    if (!pattern.test(files[file])) throw new Error(`Missing ${key} entry in ${file}.`);
    files[file] = files[file].replace(pattern, (_, prefix) => `${prefix}${value};`);
  }
}

function referenceCase() {
  const grid = { ...PIN_MESHES.base }, heights = { nzFin: MESHES.base.nzFin, nzBase: MESHES.base.nzBase };
  const overrides = jsonEntries('ref-mesh');
  for (const [key, value] of overrides) {
    if (!Object.hasOwn(grid, key) && !Object.hasOwn(heights, key)) throw new Error(`Unknown --ref-mesh key: ${key}`);
    if (!Number.isFinite(value) || value <= 0 || (key !== 'rr' && !Number.isInteger(value))) {
      throw new Error(`Invalid --ref-mesh value for ${key}.`);
    }
  }
  let ref;
  try {
    for (const [key, value] of overrides) (Object.hasOwn(grid, key) ? PIN_MESHES.base : MESHES.base)[key] = value;
    ref = channelCase(d, 'base', tune);
    ref.meta.inPlaneSize = Math.PI * d.fin.D / (8 * PIN_MESHES.base.a);
  } finally {
    Object.assign(PIN_MESHES.base, grid);
    Object.assign(MESHES.base, heights);
  }
  const { files, meta } = ref;
  const baseArea = meta.L * 1e-3 * meta.cellWidth, footprint = meta.nx * Math.PI * (meta.D * 0.5e-3) ** 2 / 2;
  Object.assign(meta, { oGrid: true, level: 0, b: meta.cellWidth * 1e3, baseTopArea: baseArea - footprint,
    exactPinArea: meta.nx * Math.PI * meta.D * meta.H * 0.5e-6,
    exactSolidVolume: (baseArea * meta.tb + footprint * meta.H) * 1e-3 });
  files['system/controlDict'] = files['system/controlDict']
    .replace('baseBottomMax {', 'heaterMax {').replace('baseBottom {', 'heaterMean {')
    .replace('    finProbes {', `    settled
    {
        type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow;
    }
    finProbes {`);
  files.Allrun = files.Allrun
    .replace('runApplication blockMesh', `SECONDS=0
runApplication blockMesh
echo "$SECONDS" > MESH_SECONDS
runApplication checkMesh`)
    .replace(init, `runApplication -s fluid checkMesh -region fluid
runApplication -s solid checkMesh -region solid
${init}`);
  return { files, meta };
}

// The interface area is measured on the mesh's faces. Test the same point-in-cell lookup as the solver's probes
// on the initial solid T field, so a mesh-only run also checks probes lying just below the shroud and above the root.
function withGeometryChecks(files, meta) {
  files['system/interfaceArea'] = dict('interfaceArea', `functions
{
    interfaceArea { type surfaceFieldValue; libs (fieldFunctionObjects); region fluid;
        regionType patch; name fluid_to_solid;
        operation none; fields (); writeArea true; writeFields false; log true; }
}
`, 'system');
  const checks = [init, 'runApplication -s interfaceArea postProcess -region fluid -time 0 -dict system/interfaceArea'];
  if (!meta.oGrid) {
    files['system/pinProbeCheck'] = dict('pinProbeCheck', `functions
{
    pinProbeCheck { type probes; libs (sampling); region solid; fields (T);
        probeLocations ( ${meta.probeLocations} ); }
}
`, 'system');
    checks.push("runApplication -s pinProbeCheck postProcess -region solid -time 0 -dict system/pinProbeCheck -fields '(T)'");
  }
  if (meta.layers || meta.oGrid) {
    checks.push("runApplication -s layerGeometry postProcess -region fluid -time 0 -funcs '(writeCellCentres writeCellVolumes)'");
  }
  files.Allrun = files.Allrun.replace(init, checks.join('\n'));
}

const number = (s) => s == null || s === '' || !Number.isFinite(+s) ? null : +s;
const last = (m, key) => Object.entries(m).find(([k]) => k.split('/').includes(key))?.[1].at(-1) ?? [];

// After snappy rejoins the baffled zone the layer counts are still marked on its cells. Region addressing maps
// those markers onto the split mesh. The reference has a wall cell at each O-grid face. Coverage is area-weighted.
// The first cell height is its volume divided by wall area. The centre distance is projected onto the face normal.
function layerResults(log, meta) {
  const layers = meta.layers, shroud = layers?.shroud, target = layers?.n ?? 1;
  const snappyLog = log(`log.snappyHexMesh${shroud ? '.layers' : ''}`);
  const patchStats = (name) => {
    const row = snappyLog.match(new RegExp(`^${name} +\\d+ +\\d+ +(\\S+) +(\\S+) +(\\S+) *$`, 'm'));
    return row ? { meanLayers: +row[1], meanThicknessMm: 1e3 * row[2], thicknessPct: +row[3] } : null;
  };
  const snappy = layers ? { snappy: { interface: patchStats('pins_slave'), ...(shroud ? { top: patchStats('top') } : {}) } } : {};
  const meshList = (name, region = 'fluid') => log(`constant/${region}/polyMesh/${name}`)
    .split(/\r?\n\s*\d+\s*\(\r?\n/, 2)[1]?.split(/\r?\n\)/, 1)[0];
  const list = (s) => s?.trim().split(/\s+/).map(Number);
  const tuples = (s) => Array.from(s.matchAll(/\(([^()]+)\)/g), (m) => list(m[1]));
  const field = (name) => log(`0/${name}`).match(
    /internalField\s+(?:nonuniform\s+List<\w+>\s+\d+\s*\(([\s\S]*?)\)|uniform\s+([^;]+))\s*;/);
  const scalarField = (name, size) => {
    const match = field(name);
    return match?.[2] === undefined ? list(match?.[1]) : new Float64Array(size).fill(+match[2]);
  };
  const cellMap = list(meshList('cellRegionAddressing'));
  const solidMap = layers ? list(meshList('cellRegionAddressing', 'solid')) : [];
  const layerCounts = layers ? scalarField('nSurfaceLayers', (cellMap?.length ?? 0) + (solidMap?.length ?? 0)) : null;
  const owner = list(meshList('owner')), pointsRaw = meshList('points'), facesRaw = meshList('faces');
  const centresRaw = field('fluid/C')?.[1], volumes = scalarField('fluid/V', cellMap?.length ?? 0);
  const boundary = log('constant/fluid/polyMesh/boundary');
  if ((layers && (!layerCounts || !solidMap)) || !cellMap || !owner || !pointsRaw || !facesRaw || !centresRaw || !volumes) {
    return { ...snappy, interface: null };
  }
  const points = tuples(pointsRaw), centres = tuples(centresRaw);
  const faceLines = facesRaw.split('\n');
  const band = 1e-3 * meta.inPlaneSize / 2 ** meta.level, base = 1e-3 * meta.tb, tip = 1e-3 * (meta.tb + meta.H);
  const width = 1e-3 * meta.b, sub = (a, b) => a.map((v, j) => v - b[j]);
  const keys = ['interface', 'pins', 'base', 'root', 'symmetry', 'tip', ...(shroud ? ['top'] : [])];
  const sums = Object.fromEntries(keys.map((key) =>
    [key, { faces: 0, layeredFaces: 0, area: 0, layered: 0, full: 0, height: 0, distance: 0 }]));
  for (const name of shroud ? ['fluid_to_solid', 'top'] : ['fluid_to_solid']) {
    const patch = boundary.match(new RegExp(`\\b${name}\\s*\\{[^}]*\\bnFaces\\s+(\\d+);[^}]*\\bstartFace\\s+(\\d+);`));
    if (!patch) return { ...snappy, interface: null };
    const start = +patch[2], faces = tuples(faceLines.slice(start, start + +patch[1]).join('\n'));
    for (const [i, face] of faces.entries()) {
      const pts = face.map((v) => points[v]), cell = owner[start + i];
      const c = [0, 0, 0], a = [0, 0, 0];
      for (const p of pts) for (let j = 0; j < 3; j++) c[j] += p[j] / pts.length;
      for (let j = 0; j < pts.length; j++) {
        const [x, y, z] = sub(pts[j], c), [u, v, w] = sub(pts[(j + 1) % pts.length], c);
        a[0] += (y * w - z * v) / 2; a[1] += (z * u - x * w) / 2; a[2] += (x * v - y * u) / 2;
      }
      const area = Math.hypot(...a), n = layers ? layerCounts[cellMap[cell]] : 1, bins = [];
      if (name === 'top') bins.push('top');
      else {
        bins.push('interface');
        if (Math.abs(c[2] - base) < band / 2 && Math.abs(a[2]) > area * Math.SQRT1_2) bins.push('base');
        else {
          bins.push('pins');
          if (pts.some((p) => p[2] < base + band)) bins.push('root');
          if (pts.some((p) => p[2] > tip - band)) bins.push('tip');
          if (pts.some((p) => Math.min(Math.abs(p[1]), Math.abs(p[1] - width)) < 1e-7)) bins.push('symmetry');
        }
      }
      const distance = n > 0 ? Math.abs(sub(centres[cell], c).reduce((s, v, j) => s + v * a[j], 0)) : 0;
      for (const key of bins) {
        const s = sums[key];
        s.faces++; s.area += area;
        if (n > 0) {
          s.layeredFaces++; s.layered += area; s.height += volumes[cell]; s.distance += distance;
          if (n >= target) s.full += area;
        }
      }
    }
  }
  const solidLayerCells = solidMap.reduce((count, cell) => count + (layerCounts[cell] > 0 ? 1 : 0), 0);
  return { ...snappy, ...(layers ? { solidLayerCells } : {}),
    ...Object.fromEntries(Object.entries(sums).map(([key, s]) => [key, {
      faces: s.faces, layeredFaces: s.layeredFaces, coveragePct: s.area ? 100 * s.layered / s.area : null,
      fullCoveragePct: s.area ? 100 * s.full / s.area : null,
      firstCellHeightMm: s.layered ? 1e3 * s.height / s.layered : null,
      firstCellCentreMm: s.layered ? 1e3 * s.distance / s.layered : null,
    }])) };
}

function results(dir, meta) {
  const log = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const read = (s, re) => number(re.exec(s)?.[1]);
  const check = (s) => ({
    cells: read(s, /cells:\s+(\d+)/),
    quality: /Mesh OK/.test(s) ? 'ok' : (/Failed \d+ mesh checks/.exec(s)?.[0] ?? null),
    nonOrtho: read(s, /non-orthogonality Max:\s+([\d.]+)/),
    skewness: read(s, /Max skewness\s*=\s*([\d.]+)/),
    aspectRatio: read(s, /Max aspect ratio\s*=\s*([\d.]+)/),
  });
  const solidLog = log('log.checkMesh.solid'), fluidLog = log('log.checkMesh.fluid'), stl = log('log.surfaceCheck');
  const interfaceArea = read(log('log.postProcess.interfaceArea'), /total area\s*=\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i);
  const solidVolume = read(solidLog, /Total volume\s*=\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i);
  const pinArea = interfaceArea === null ? null : interfaceArea - meta.baseTopArea;
  const meshSeconds = number(log('MESH_SECONDS').trim());
  const m = readMonitors(dir), probeCheck = last(m, 'pinProbeCheck').slice(1);
  const probesInSolid = probeCheck.length ? probeCheck.map((T) => Math.abs(T - meta.Tin - K0) < 0.01) : null;
  return {
    meshSeconds, whole: check(log('log.checkMesh')), fluid: check(fluidLog), solid: check(solidLog),
    ...(meta.layers ? { layers: layerResults(log, meta) } : {}),
    ...(meta.oGrid ? (meshOnly ? { oGrid: layerResults(log, meta) } : {})
      : { stlClosed: /Surface is closed/.test(stl), snappyFinished: meshSeconds !== null, probesInSolid }),
    interfaceArea, pinArea, exactPinArea: meta.exactPinArea, solidVolume, exactSolidVolume: meta.exactSolidVolume,
    m,
  };
}

const out = [];
for (const which of cases.length ? cases : ['1']) {
  const ref = which === 'ref', size = ref ? null : number(which) ?? which;
  const { files, meta } = ref ? referenceCase() : generalPinCase(d, size, tune);
  withSchemes(files);
  if (meshOnly) files.Allrun = files.Allrun.slice(0, files.Allrun.indexOf(init) + init.length) + `\n${end}\n`;
  if (!ref || meshOnly) withGeometryChecks(files, meta);
  const layerTag = meta.layers ? `-layers${meta.layers.n}-${createHash('sha256')
    .update(JSON.stringify(meta.layers)).digest('hex').slice(0, 8)}` : '';
  const name = ref ? `gpins-ref${tag}` : `gpins-${which}${level ? `-L${level}` : ''}${layerTag}${tag}`;
  if (meta.layers) {
    files[`system/${meta.layers.shroud ? 'snappyLayerDict' : 'snappyHexMeshDict'}`] += '\nwriteFlags (layerFields);\n';
  }
  if (meta.layers || (ref && meshOnly)) {
    files['system/controlDict'] = files['system/controlDict'].replace('writeFormat binary;', 'writeFormat ascii;');
  }
  const dir = path.join(root, 'cfd', 'runs', name);
  writeCase(dir, files);
  const run = await runCase(dir, { cpus: procs, settle: meshOnly ? undefined : settle });
  const { m, ...mesh } = results(dir, meta);
  const row = { name, size, level: ref ? null : level, ok: run.ok, seconds: run.ms / 1000, ...mesh };
  const temp = (key, i = 1) => last(m, key)[i] - K0 - meta.Tin;
  const Tout = temp('outletT'), flow = last(m, 'outletFlow')[1];
  const probes = [temp('finProbes', 1), temp('finProbes', 2), temp('finProbes', 3)];
  Object.assign(row, { iterations: last(m, 'heaterMax')[0] ?? null, settled: run.settled,
    heaterMean: number(temp('heaterMean')), heaterMax: number(temp('heaterMax')), Tout: number(Tout),
    finTipMid: number(probes[0]), finRootMid: number(probes[1]), finTipEnd: number(probes[2]),
    dp: number(last(m, 'inletP')[1] - last(m, 'outletP')[1]),
    balance: number(flow * meta.props.cp * Tout / meta.heatIn - 1) });
  if (!run.ok) { console.error(run.out.trim().slice(-1500)); process.exitCode = 1; }
  out.push(row);
  console.log(JSON.stringify(row));
}

const fmt = (v, digits = 2) => v == null ? '—' : v.toFixed(digits);
const pct = (v, exact) => v == null || exact == null ? '—' : `${fmt(100 * (v / exact - 1), 1)}%`;
const tableRow = (items) => console.log(`| ${items.join(' | ')} |`);
const answers = (r) => [...Object.keys(REF).map((k) => fmt(r[k])), pct(r.balance == null ? null : 1 + r.balance, 1)];
console.log('');
tableRow(['Case', 'Fluid / solid cells', 'Mesh (s)', 'Pin area error', 'Solid volume error', 'Iter.',
  'Base mean (°C)', 'Base max (°C)', 'Coolant (°C)', 'Mid tip (°C)', 'Mid root (°C)', 'End tip (°C)',
  'Δp (Pa)', 'Energy balance']);
tableRow(Array(14).fill('---'));
tableRow(['Documented SST', '136k total', '—', '—', '—', '—', ...answers({ ...REF, balance: -0.004 })]);
for (const r of out) {
  tableRow([r.name, `${fmt(r.fluid.cells, 0)} / ${fmt(r.solid.cells, 0)}`, fmt(r.meshSeconds, 0),
    pct(r.pinArea, r.exactPinArea), pct(r.solidVolume, r.exactSolidVolume), fmt(r.iterations, 0), ...answers(r)]);
}
