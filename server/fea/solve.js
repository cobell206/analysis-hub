// Run one isolated mesh and solve at a time, with a common mesh for all cases.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { caseMount } from '../cfd/run.js';
import { meshScript, meshVolume, readMesh, sub } from './mesh.js';
import { balanceMessage, resultsReader, writeDeck } from './calculix.js';

const memoryLimit = 7;
export const defaultLimitSeconds = 900;
const limitMessage = 'the solve passed its time limit: use a coarser mesh';
const imageName = 'analysis/fea';
const docker = (args, timeout = 10_000) => promisify(execFile)('docker', args, { timeout });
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

const containerLabel = 'analysis-hub.fea';
// A server killed in the middle of a solve leaves its container running. The next one removes it before it starts its own.
export async function removeContainers(label) {
  const { stdout } = await docker(['ps', '-aq', '--filter', 'label=' + containerLabel + '=' + label]);
  const ids = stdout.split('\n').filter(Boolean);
  if (ids.length) await docker(['rm', '-f', ...ids]);
  return ids.length;
}

// The container is stripped of capabilities, networking and privilege gain: it
// parses an uploaded STEP file. It runs as the caller's user so that it can
// still write the mounted folder without them. Lines of output, not chunks,
// go to onProgress. `label` marks a server's own containers for removeContainers.
export function runContainer(dir, command, { image = imageName, signal, onProgress, timeoutMs, solverThreads = 4, label } = {}) {
  check(signal);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(image)) throw Error('invalid solver image');
  if (timeoutMs <= 0) throw Error(limitMessage);
  const user = process.getuid ? ['--user', process.getuid() + ':' + process.getgid()] : [];
  const name = 'fea-' + randomUUID(), at = caseMount(dir);
  const args = [
    'run', '--rm', '--name', name, ...(label ? ['--label', containerLabel + '=' + label] : []), '--network', 'none', '--pull=never', '--init', '--cpus=4',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=512', ...user,
    '--memory=' + memoryLimit + 'g', '--memory-swap=' + memoryLimit + 'g',
    '-e', 'OMP_NUM_THREADS=4', '-e', 'CCX_NPROC_STIFFNESS=4', '-e', 'CCX_NPROC_EQUATION_SOLVER=' + solverThreads,
    ...at.args, '-w', at.cwd, image, ...command,
  ];
  return new Promise((resolveRun, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore','pipe','pipe'] });
    let timedOut = false;
    const cancel = () => child.kill('SIGTERM');
    const timer = timeoutMs === undefined ? null : setTimeout(() => {
      timedOut = true;
      cancel();
    }, Math.max(0, timeoutMs));
    signal?.addEventListener('abort', cancel, { once: true });
    let log = '';
    const pending = new Map();
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      pending.set(stream, '');
      stream.on('data', chunk => {
        log += chunk;
        if (!onProgress) return;
        const lines = (pending.get(stream) + chunk).split('\n');
        pending.set(stream, lines.pop());
        for (const line of lines) onProgress(line.replace(/\r$/, ''));
      });
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    };
    child.once('error', () => {
      done();
      reject(Error('solver unavailable'));
    });
    child.once('close', async code => {
      done();
      for (const rest of pending.values()) if (rest) onProgress?.(rest);
      // A signal that arrives while Docker is still creating the container ends the client, not the container.
      if (timedOut || signal?.aborted) await docker(['rm', '-f', name], 3000).catch(() => {});
      if (timedOut) reject(Error(limitMessage));
      else if (signal?.aborted) reject(Error('cancelled'));
      else if (code === 137 || /out of memory|cannot allocate memory|bad_alloc|signal 9|insufficient memory/i.test(log)) {
        reject(Error('out of memory'));
      } else if (code === 125 && /no such image|unable to find image/i.test(log)) reject(Error('missing solver image'));
      else if (code && /cannot connect to the docker|failed to connect to the docker|docker\.sock/i.test(log)) reject(Error('solver unavailable'));
      else resolveRun({ code, log });
    });
  });
}

async function meshOnce(dir, size, adapt, options) {
  await writeFile(join(dir, 'part.geo'), meshScript(size, adapt));
  await rm(join(dir, 'part.msh'), { force: true });
  const { code, log } = await runContainer(dir, ['gmsh','-nt','1','-nopopup','-v','4','-parse_and_exit','part.geo'],
    { ...options, onProgress: undefined });
  if (/Solids 0\b|no volumes|no solid/i.test(log)) throw Error('no solid');
  if (code) throw Error('meshing failed');
  let mesh;
  try {
    mesh = readMesh(await readFile(join(dir, 'part.msh'), 'utf8'));
  } catch (error) {
    throw Error('meshing failed', { cause: error });
  }
  // Gmsh can report errors and still save part of a mesh, so trust the volume.
  const cad = Number(log.match(/CAD volume ([\d.eE+-]+)/)?.[1]);
  if (!(Math.abs(meshVolume(mesh)/cad - 1) <= 0.01)) throw Error('incomplete mesh');
  return mesh;
}

// The quick surface method can cross itself where faces nearly touch, at one size and not the next.
// The slower one meshed every such case it was tried on, so it gets a turn before the part is refused.
async function meshPart(dir, size, options) {
  const start = performance.now();
  let mesh, adapted = false;
  try {
    mesh = await meshOnce(dir, size, false, options);
  } catch (error) {
    if (!['meshing failed', 'incomplete mesh'].includes(error.message)) throw error;
    adapted = true;
    mesh = await meshOnce(dir, size, true, { ...options, timeoutMs: options.timeoutMs - 1000*seconds(start) });
  }
  const nodes = mesh.points.length-1;
  return { mesh, stats: { adapted, elements: mesh.tets.length, nodes, unknowns: 3*nodes,
    straightened: mesh.straightened, seconds: seconds(start), size: size.size } };
}

// CalculiX prints one line per step and one per iteration of the iterative solver.
const progressLine = /^\s*(iteration=|step\s+\d)/i;

async function readFrd(path, reader) {
  try {
    for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) reader.line(line);
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('missing solver results', { cause: error });
    throw error;
  }
}

async function solve(dir, request, options) {
  const { signal, onProgress } = options;
  check(signal);
  if (request.source !== 'source.step') throw Error('invalid source');
  const limit = request.limitSeconds ?? defaultLimitSeconds;
  if (!(Number.isFinite(limit) && limit > 0)) throw Error('invalid time limit');
  const begin = performance.now();
  // One budget for the whole job, whichever container is running.
  const remaining = () => 1000*limit - (performance.now() - begin);
  const work = await mkdtemp(join(resolve(dir), 'fea-'));
  try {
    await copyFile(join(dir, request.source), join(work, 'source.step'));
    onProgress?.('Meshing');
    const { mesh, stats } = await meshPart(work, request.mesh, { ...options, timeoutMs: remaining() });
    check(signal);
    let solver = chooseSolver(request.solver, stats.unknowns);
    // Run CalculiX once and read everything back.
    const attempt = async name => {
      const job = writeDeck(mesh, request, name);
      await writeFile(join(work, 'part.inp'), job.deck);
      await Promise.all(['part.frd', 'part.dat'].map(file => rm(join(work, file), { force: true })));
      onProgress?.('Solving');
      const start = performance.now();
      const { code, log } = await runContainer(work, ['/usr/bin/time','-v','ccx','part'], {
        ...options, timeoutMs: remaining(), onProgress: onProgress && (line => progressLine.test(line) && onProgress(line)),
      });
      const elapsed = seconds(start);
      if (/singular|zero pivot|nonpositive pivot|not positive definite/i.test(log)) {
        throw Error('unsupported part (free to move)');
      }
      if (code || /\*ERROR/i.test(log)) throw Error('solve failed');
      const memoryGB = Number(log.match(/Maximum resident set size \(kbytes\):\s*(\d+)/)?.[1])/1048576;
      if (!Number.isFinite(memoryGB)) throw Error('missing memory measurement');
      const dat = await readFile(join(work, 'part.dat'), 'utf8').catch(() => { throw Error('missing reactions'); });
      // The results file is hundreds of MB for a large part, too big for one string.
      const reader = resultsReader(mesh, job, dat, request.mesh.size, options.onStress);
      await readFrd(join(work, 'part.frd'), reader);
      check(signal);
      return { seconds: elapsed, memoryGB, ...reader.finish() };
    };
    let fellBack = false, retry = null;
    const run = async () => {
      try {
        return await attempt(solver);
      } catch (error) {
        // The direct solver's memory is only an estimate, so a part it just misses can still be solved iteratively.
        if (request.solver !== 'auto' || solver !== 'direct' || error.message !== 'out of memory') throw error;
        solver = 'iterative';
        fellBack = true;
        return attempt(solver);
      }
    };
    let result;
    try {
      result = await run();
    } catch (error) {
      // A refused balance gets one more run, and the retry is reported rather than hidden:
      // a solver that is sometimes wrong must not pass silently, nor fail on a fluke.
      if (error.message !== balanceMessage) throw error;
      retry = { reason: error.message, imbalance: error.imbalance };
      result = await run();
    }
    return { mesh: stats, solver, fellBack, retry, ...result };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// A job waiting its turn can still be cancelled at once; the queue itself only
// moves on when the job ahead has really finished and cleaned up.
export function solvePart(dir, request, options = {}) {
  const { signal } = options;
  const run = queue.then(() => solve(dir, request, options));
  queue = run.catch(() => {});
  if (!signal) return run;
  return new Promise((resolveJob, reject) => {
    const abort = () => reject(Error('cancelled'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    run.then(resolveJob, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

// Settles once the last job has cleaned up: a cancelled one answers before its container has gone.
export const solverIdle = () => queue;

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
      // Two meshes can agree by chance at a sharp corner, so it never counts as settled. Nor does a stress that was
      // beside a support on the coarser mesh: which nodes are beside one changes with the mesh.
      const settled = !!match && !peak.sharpCorner && !match.sharpCorner && !match.nearSupport && Math.abs(peak.stress - match.stress) <= 0.05*match.stress;
      const climbing = !!match && !settled && peak.stress > match.stress;
      return { ...peak, settled, climbing, coarseStress: match?.stress ?? null };
    });
    // A peak beside a support is where a fixed face meets free surface: another edge singularity.
    const reported = peaks.filter(p => p.settled && !p.nearSupport);
    return { name: step.name, peaks, highestSettledStress: reported.length ? Math.max(...reported.map(p => p.stress)) : null };
  });
  return { cases };
}
