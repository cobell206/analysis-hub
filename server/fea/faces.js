// Read a STEP part into a numbered face table and its matching drawing surface.
// The caller puts the part in its working folder as source.step or source.stp,
// in lower case, and the folder is mounted into the Gmsh container.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { caseMount } from '../cfd/run.js';
import { dot, length, sub } from './fit.js';
import { describeMesh } from './surface.js';

export { describeMesh };
const exec = promisify(execFile), image = 'analysis/openfoam-gmsh';

function stepGeo(ext, mesh) {
  return `SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
imported() = ShapeFromFile("source.${ext}");
v() = Volume{:};
Printf("SOLIDS %g", #v());
total = 0;
If (#v() > 0)
  For i In {0:#v()-1}
    total += Mass Volume{v(i)};
  EndFor
EndIf
Printf("VOLUME %.16g", total);
s() = Surface{:};
If (#s() > 0)
  For i In {0:#s()-1}
    area = Mass Surface{s(i)};
    c() = CenterOfMass Surface{s(i)};
    Printf("FACE %g %.16g %.16g %.16g %.16g", s(i), area, c(0), c(1), c(2));
  EndFor
  bb() = BoundingBox Surface{s()};
  diagonal = Sqrt((bb(3)-bb(0))^2 + (bb(4)-bb(1))^2 + (bb(5)-bb(2))^2);
  Mesh.MeshSizeMax = diagonal / 20;
  Mesh.MeshSizeMin = diagonal / 4000;
  Mesh.MeshSizeFromCurvature = 16;
  Mesh.MeshSizeExtendFromBoundary = 0;
  Mesh.MeshSizeFromPoints = 0;
  Mesh.Algorithm = 6;
  Mesh.ElementOrder = 2;
  Mesh.MshFileVersion = 2.2;
  Mesh.Binary = 0;
  Mesh.SaveAll = 1;
  Mesh 2;
  Save "${mesh}";
EndIf
`;
}

// MSH 2 stores the surface tag after the physical group. Split each six-node
// triangle at its midpoints to use the extra samples for both fitting and drawing.
export function readSurface(text) {
  const lines = text.split(/\r?\n/), positions = [], triangles = [], faceIds = [], indices = new Map();
  const section = name => {
    const start = lines.indexOf('$'+name);
    const count = Number(lines[start+1]);
    if (start < 0 || !Number.isInteger(count) || lines[start+count+2] !== '$End'+name) {
      throw new Error('Could not read the STEP mesh');
    }
    return lines.slice(start+2,start+2+count);
  };
  for (const line of section('Nodes')) {
    const [id,x,y,z] = line.trim().split(/\s+/).map(Number);
    indices.set(id,positions.length/3);
    positions.push(x,y,z);
  }
  for (const line of section('Elements')) {
    const row = line.trim().split(/\s+/).map(Number);
    const [,type,count,,tag] = row;
    if (type !== 2 && type !== 9) continue;
    const nodes = row.slice(3+count).map(id => indices.get(id));
    if (!tag || nodes.length !== (type === 2 ? 3 : 6) || nodes.includes(undefined)) {
      throw new Error('Could not read the STEP triangles');
    }
    const [a,b,c,d,e,f] = nodes;
    if (type === 2) {
      triangles.push(a,b,c);
      faceIds.push(tag);
    } else {
      triangles.push(a,d,f, d,b,e, f,e,c, d,e,f);
      faceIds.push(tag,tag,tag,tag);
    }
  }
  return { positions, triangles, faceIds };
}

async function runGmsh(dir, geo, signal) {
  const at = caseMount(dir), container = 'fea-gmsh-'+randomUUID();
  try {
    const { stdout, stderr } = await exec('docker', ['run', '--rm', '--pull=never', '--name', container,
      '--cpus=1', '--memory=2g', '--network=none', ...at.args, '-w', at.cwd, image,
      'timeout', '-k', '2s', '298s', 'gmsh', '-nt', '1', '-nopopup', '-v', '3', '-parse_and_exit', geo],
    { signal, timeout: 300_000, maxBuffer: 8*1024*1024 });
    return stdout + stderr;
  } catch (e) {
    if (signal?.aborted || e.killed || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      await exec('docker', ['rm', '-f', container], { timeout: 5_000 }).catch(() => {});
    }
    signal?.throwIfAborted();
    const cause = { cause: e };
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('The part has too many faces to import', cause);
    if (e.killed || e.code === 124) throw new Error('STEP import took more than 5 minutes', cause);
    if (e.code === 137) throw new Error('STEP import ran out of time or memory', cause);
    if (/no such image|unable to find image/i.test(e.stderr)) throw new Error('STEP import needs the Gmsh image', cause);
    if (e.code === 'ENOENT' || /docker daemon|docker\.sock/i.test(e.stderr)) throw new Error('Start Docker to import STEP', cause);
    throw new Error('Could not mesh STEP. Export a solid STEP file', cause);
  }
}

async function importPart(dir, ext, signal) {
  signal?.throwIfAborted();
  await stat(path.join(dir,'source.'+ext)).catch(() => {
    throw new Error('Put the part in the working folder as source.'+ext);
  });
  const name = 'faces-'+randomUUID(), geo = name+'.geo', mesh = name+'.msh';
  const file = path.join(dir,mesh), script = path.join(dir,geo);
  try {
    await writeFile(script, stepGeo(ext,mesh), { signal });
    const log = await runGmsh(dir,geo,signal);
    const solids = Number(/^SOLIDS (\d+)$/m.exec(log)?.[1]);
    const volume = Number(/^VOLUME (\S+)$/m.exec(log)?.[1]);
    const metrics = new Map();
    for (const match of log.matchAll(/^FACE (\d+) (\S+) (\S+) (\S+) (\S+)$/gm)) {
      const [tag,area,...centre] = match.slice(1).map(Number);
      metrics.set(tag,{ area, centre });
    }
    if (!Number.isFinite(solids) || !Number.isFinite(volume) || /(?:^|\n)Error\s*:/i.test(log)) {
      throw new Error('Could not mesh STEP. Export a solid STEP file');
    }
    const data = metrics.size ? readSurface(await readFile(file, { encoding: 'utf8', signal }))
      : { positions: [], triangles: [], faceIds: [] };
    if (solids && !metrics.size) throw new Error('Could not read the STEP faces');
    return describeMesh(data,{ solids, volume, metrics });
  } finally {
    await Promise.all([script,file].map(p => unlink(p).catch(() => {})));
  }
}

let queue = Promise.resolve();
export async function describePart(dir, ext, { signal } = {}) {
  ext = ext?.toLowerCase().replace(/^\./,'');
  if (ext === 'stl') throw new Error('STL has no CAD face tags. Use a STEP file');
  if (ext !== 'step' && ext !== 'stp') throw new Error('Choose a STEP file');
  signal?.throwIfAborted();
  const result = queue.then(() => importPart(dir,ext,signal));
  queue = result.catch(() => {});
  if (!signal) return result;
  // A request cancelled while it waits its turn answers at once. Its slot ends when it
  // reaches the front, because importPart checks the signal before it starts.
  return Promise.race([result, new Promise((_, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    result.then(() => signal.removeEventListener('abort', stop), () => signal.removeEventListener('abort', stop));
  })]);
}

const sameRadius = (a,b) => Math.abs(a-b) <= Math.max(0.01, 0.001*Math.abs(b));
const parallel = (a,b) => a && Math.abs(dot(a,b)) > 0.99985 * length(b);
const facing = (a,b) => a && dot(a,b) > 0.99985 * length(b);

export function filterFaces(faces, { type, radius, axis, concave, normal, near, within = 1, minArea, ids } = {}) {
  const direction = { x: [1,0,0], y: [0,1,0], z: [0,0,1] }[axis];
  const selected = ids && new Set(ids);
  return faces.filter(f =>
    (!selected || selected.has(f.id)) &&
    (!type || f.type === type) &&
    (radius == null || sameRadius(f.radius,radius)) &&
    (!axis || (direction && parallel(f.axis,direction))) &&
    (concave == null || f.concave === concave) &&
    (!normal || facing(f.normal,normal)) &&
    (!near || length(sub(f.centre,near)) <= within) &&
    (minArea == null || f.area >= minArea));
}

function resembles(a,b) {
  if (a.type !== b.type || a.concave !== b.concave) return false;
  if (a.normal && !facing(b.normal,a.normal)) return false;
  if (a.axis && !parallel(b.axis,a.axis)) return false;
  if (a.radius != null && !sameRadius(b.radius,a.radius)) return false;
  // A slope is signed along its own axis: a reversed axis reverses it.
  if (a.slope != null && Math.abs(a.slope - Math.sign(dot(a.axis,b.axis))*b.slope) > Math.max(0.002, 0.02*Math.abs(a.slope))) return false;
  if (Math.abs(a.area-b.area) > Math.max(0.01, 0.02*a.area)) return false;
  const tolerance = Math.max(0.05, 0.005*length(sub(...a.bounds)));
  return length(sub(a.centre,b.centre)) <= tolerance &&
    a.bounds.every((p,i) => length(sub(p,b.bounds[i])) <= tolerance);
}

// A candidate claimed by two saved faces is ambiguous even if each has only
// one choice. Tags and ids can change when the CAD tool saves a new revision.
export function matchFaces(saved, faces) {
  const matched = [], missing = [], ambiguous = [], claims = new Map();
  const choices = saved.map(face => faces.filter(candidate => resembles(face,candidate)));
  for (const candidates of choices) {
    for (const f of candidates) claims.set(f, (claims.get(f) ?? 0) + 1);
  }
  choices.forEach((candidates,i) => {
    const face = saved[i];
    if (!candidates.length) missing.push(face);
    else if (candidates.length > 1 || claims.get(candidates[0]) > 1) ambiguous.push({ saved: face, candidates });
    else matched.push({ saved: face, face: candidates[0] });
  });
  return { matched, missing, ambiguous };
}
