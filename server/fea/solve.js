// Run one isolated mesh and solve at a time, with a common mesh for all cases.
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { meshScript, meshVolume, readMesh, sub } from './mesh.js';
import { readResults, writeDeck } from './calculix.js';

const memoryLimit = 7;
const imageName = 'analysis/fea';
const seconds = start => (performance.now() - start)/1000;
let queue = Promise.resolve();

function check(signal) {
  if (signal?.aborted) throw Error('cancelled');
}

export function chooseSolver(solver, unknowns) {
  if (solver === 'direct' || solver === 'iterative') return solver;
  if (solver !== 'auto') throw Error('invalid solver');
  // Fit the measured direct solves to a power law. The iterative runs
  // grow almost linearly, including the largest measured mesh.
  const power = Math.log(6.5/3.8)/Math.log(812/527);
  const directGB = 3.8*(unknowns/527000)**power;
  if (directGB <= memoryLimit) return 'direct';
  if (2*unknowns/1375000 > memoryLimit) throw Error('out of memory');
  return 'iterative';
}

export function runContainer(dir, command, { image = imageName, signal, onProgress } = {}) {
  check(signal);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(image)) throw Error('invalid solver image');
  const args = [
    'run', '--rm', '--network', 'none', '--pull=never', '--init', '--cpus=4',
    '--memory=' + memoryLimit + 'g', '--memory-swap=' + memoryLimit + 'g',
    '-e', 'OMP_NUM_THREADS=4', '-e', 'CCX_NPROC_STIFFNESS=4', '-e', 'CCX_NPROC_EQUATION_SOLVER=4',
    '-v', resolve(dir) + ':/work', '-w', '/work', image, ...command,
  ];
  return new Promise((resolveRun, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore','pipe','pipe'] });
    const cancel = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', cancel, { once: true });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        log += chunk;
        onProgress?.(chunk);
      });
    }
    child.once('error', () => reject(Error('solver unavailable')));
    child.once('close', code => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(Error('cancelled'));
      else if (code === 137 || /out of memory|cannot allocate memory|bad_alloc|signal 9|insufficient memory/i.test(log)) {
        reject(Error('out of memory'));
      } else resolveRun({ code, log });
    });
  });
}

async function meshPart(dir, size, options) {
  const start = performance.now();
  await writeFile(join(dir, 'part.geo'), meshScript(size));
  const { code, log } = await runContainer(dir, ['gmsh','-nt','1','-nopopup','-v','4','-parse_and_exit','part.geo'], options);
  if (/Solids 0\b|no volumes|no solid/i.test(log)) throw Error('no solid');
  if (code) throw Error('meshing failed');
  try {
    const mesh = readMesh(await readFile(join(dir, 'part.msh'), 'utf8'));
    // Gmsh can report errors and still save part of a mesh, so trust the volume.
    const cad = Number(log.match(/CAD volume ([\d.eE+-]+)/)?.[1]);
    if (!(Math.abs(meshVolume(mesh)/cad - 1) <= 0.01)) throw Error('incomplete mesh');
    const nodes = mesh.points.length-1;
    return { mesh, stats: { elements: mesh.tets.length, nodes, unknowns: 3*nodes,
      straightened: mesh.straightened, seconds: seconds(start), size: size.size } };
  } catch {
    throw Error('meshing failed');
  }
}

async function solve(dir, request, options) {
  const { signal, onProgress } = options;
  check(signal);
  if (request.source !== 'source.step') throw Error('invalid source');
  const work = await mkdtemp(join(resolve(dir), 'fea-'));
  try {
    await copyFile(join(dir, request.source), join(work, 'source.step'));
    onProgress?.('Meshing');
    const { mesh, stats } = await meshPart(work, request.mesh, options);
    check(signal);
    const solver = chooseSolver(request.solver, stats.unknowns);
    const job = writeDeck(mesh, request, solver);
    await writeFile(join(work, 'part.inp'), job.deck);
    onProgress?.('Solving');
    const start = performance.now();
    const { code, log } = await runContainer(work, ['/usr/bin/time','-v','ccx','part'], options);
    const elapsed = seconds(start);
    if (/singular|zero pivot|nonpositive pivot|not positive definite/i.test(log)) {
      throw Error('unsupported part (free to move)');
    }
    if (code || /\*ERROR/i.test(log)) throw Error('solve failed');
    const memoryGB = Number(log.match(/Maximum resident set size \(kbytes\):\s*(\d+)/)?.[1])/1048576;
    if (!Number.isFinite(memoryGB)) throw Error('missing memory measurement');
    const frd = await readFile(join(work, 'part.frd'), 'utf8').catch(() => { throw Error('missing solver results'); });
    const dat = await readFile(join(work, 'part.dat'), 'utf8').catch(() => { throw Error('missing reactions'); });
    check(signal);
    return { mesh: stats, solver, seconds: elapsed, memoryGB,
      ...readResults(mesh, job, frd, dat, request.mesh.size, options.onStress) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function solvePart(dir, request, options = {}) {
  const result = queue.then(() => solve(dir, request, options));
  queue = result.catch(() => {});
  return result;
}

// Match each fine peak to a nearby coarse peak once. A new peak has no
// evidence of convergence, even if the global maximum barely changed.
export function compareMeshes(coarse, fine) {
  const radius = 2*(coarse.mesh?.size ?? 1);
  const cases = fine.cases.map(step => {
    const previous = coarse.cases.find(c => c.name === step.name);
    const unused = new Set(previous?.peaks);
    const peaks = step.peaks.map(peak => {
      let match, distance = radius;
      for (const candidate of unused) {
        const d = Math.hypot(...sub(peak.at, candidate.at));
        if (d <= distance) {
          distance = d;
          match = candidate;
        }
      }
      unused.delete(match);
      // Two meshes can agree by chance at a sharp corner, so it never counts as settled.
      const settled = !!match && !peak.sharpCorner && Math.abs(peak.stress - match.stress) <= 0.05*match.stress;
      const climbing = !!match && !settled && peak.stress > match.stress;
      return { ...peak, settled, climbing, coarseStress: match?.stress ?? null };
    });
    const settled = peaks.filter(p => p.settled);
    return { name: step.name, peaks, highestSettledStress: settled.length ? Math.max(...settled.map(p => p.stress)) : null };
  });
  return { cases };
}
