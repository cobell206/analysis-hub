// Runs an OpenFOAM case against our build of OpenCFD's develop branch (cfd/openfoam: the analysis/openfoam-build
// image, the source and build in the openfoam-develop volume, mounted read-only), native arm64, and reads its
// monitors. The case directory is bind-mounted; the run writes log.* and postProcessing/ there.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IMAGE = 'analysis/openfoam-build';
export const VOLUME = 'openfoam-develop';
// the tree a run uses: OpenFOAM-develop (the app's: develop + our branches) or OpenFOAM-mrtest (cfd/openfoam/mrtest.sh)
const bashrc = (tree = 'develop') => `/opt/OpenFOAM/OpenFOAM-${tree}/etc/bashrc`;

// Where the solver's container finds a case directory. Run from this machine (npm run dev, the validation scripts):
// bind-mounted from its own path. In the app's container (Dockerfile) the Docker daemon resolves a bind mount's path
// on the host, not in that container, so the cases live on a named volume (CFD_RUNS_VOLUME) mounted at the app's
// cfd/runs, and the solver's container mounts the same volume and works in the case's place on it.
const RUNS = fileURLToPath(new URL('../../cfd/runs/', import.meta.url));
export function caseMount(dir) {
  const vol = process.env.CFD_RUNS_VOLUME, rel = path.relative(RUNS, path.resolve(dir));
  if (!vol) return { args: ['-v', `${path.resolve(dir)}:/case`], cwd: '/case' };
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`A case outside cfd/runs (${dir}) can't reach the solver from the app's container.`);
  return { args: ['-v', `${vol}:/runs`], cwd: path.posix.join('/runs', ...rel.split(path.sep)) };
}

export function writeCase(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  fs.chmodSync(path.join(dir, 'Allrun'), 0o755);
}

// The cores a case may use: its own process count (system/decomposeParDict), so a run never takes more of the machine
// than it was set up for; MPI's processes spin while they wait, which would otherwise read as full load on every core.
function caseCpus(dir) {
  try { return +/numberOfSubdomains\s+(\d+)/.exec(fs.readFileSync(path.join(dir, 'system/decomposeParDict'), 'utf8'))[1] || 1; } catch { return 1; }
}

// Whether the monitored answers have settled: rows [[iteration, q1, q2, …]] (oldest first); settled when, for every
// quantity, the mean over the last `window` iterations is within `tol` (relative) of the mean over the window before.
// Means, not values: some cases wobble by a few tenths of a percent for ever (a small unsteady wake), which no residual
// or value test gets past, while their means are steady.
export function settledAt(rows, window, tol) {
  if (rows.length < 4) return null;
  const last = rows[rows.length - 1][0], A = rows.filter((r) => r[0] > last - window), B = rows.filter((r) => r[0] > last - 2 * window && r[0] <= last - window);
  if (rows[0][0] > last - 2 * window + 10 || A.length < 2 || B.length < 2) return null;
  for (let c = 1; c < rows[0].length; c++) {
    const a = A.reduce((s, r) => s + r[c], 0) / A.length, b = B.reduce((s, r) => s + r[c], 0) / B.length;
    if (!(Math.abs(a - b) <= tol * Math.abs(a))) return null;
  }
  return last;
}

// Runs ./Allrun; resolves with { ms, ok, log, settled } (log: the solver log's tail). solver: the application whose log
// (log.<solver>) gives the iteration. cpus: Docker's hard limit on the cores the run may use (default: the case's
// process count). settle: { read(dir) → rows, window, tol } stops the solver once its answers have settled
// (settledAt, or the case's own test settle.at(rows)), by writing the trigger file its abort function object watches (<case>/SETTLED; it then writes and ends);
// settled is the iteration it was asked to stop at.
export function runCase(dir, { onLine, onIteration, tree, solver = 'chtMultiRegionSimpleFoam', cpus = caseCpus(dir), settle, name } = {}) {
  const t0 = Date.now();
  let settled = null;
  return new Promise((resolve) => {
    const at = caseMount(dir);
    const p = spawn('docker', ['run', '--rm', ...(name ? ['--name', name] : []), `--cpus=${cpus}`, ...at.args, '-v', `${VOLUME}:/opt/OpenFOAM:ro`, '-w', at.cwd, IMAGE, 'bash', '-c', `. ${bashrc(tree)} && cd ${at.cwd} && ./Allrun`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (b) => { const s = b.toString(); out += s; s.split('\n').forEach((l) => l && onLine?.(l)); };
    // the solver's iteration, from its log as it writes it
    const logFile = path.join(dir, `log.${solver}`);
    const poll = setInterval(() => {
      try { const tail = fs.readFileSync(logFile, 'utf8').slice(-4000), it = [...tail.matchAll(/^Time = (\d+)/gm)].pop(); if (it) onIteration?.(+it[1]); } catch { /* not started */ }
      if (settle && settled === null) {
        try {
          const rows = settle.read(dir), at = settle.at ? settle.at(rows) : settledAt(rows, settle.window, settle.tol);
          if (at !== null) { settled = at; fs.writeFileSync(path.join(dir, 'SETTLED'), 'action=writeNow\n'); }
        } catch { /* no monitors yet */ }
      }
    }, 1000);
    p.stdout.on('data', take); p.stderr.on('data', take);
    p.on('close', (code) => {
      clearInterval(poll);
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n') : out.slice(-4000);
      resolve({ ms: Date.now() - t0, ok: code === 0 && fs.existsSync(path.join(dir, 'DONE')), log, out, settled });
    });
  });
}

// Every monitor's history: { name: [[iteration, ...values]] }, from postProcessing/**/*.dat.
export function readMonitors(dir) {
  const root = path.join(dir, 'postProcessing'), out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.dat') || ['T', 'p', 'U'].includes(e.name)) read(p); } };
  // a probe's vector "(x y z)" reads as its three numbers
  const read = (p) => {
    const name = path.relative(root, p).split(path.sep).filter((s) => !/^\d+(\.\d+)?$/.test(s)).join('/');
    const rows = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.replace(/[()]/g, ' ').trim().split(/\s+/).map(Number));
    out[name] = rows;
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}
