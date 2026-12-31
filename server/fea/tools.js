// The MCP tools for stress in a STEP part (server/mcp.js registers them, on the local server only): describe_fea,
// describe_part, run_fea, check_fea, cancel_fea. They use the page's own parts and queue (parts.js, jobs.js).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { MATERIALS } from '../../src/lib/fea/materials.js';
import { filterFaces } from './faces.js';
import { isStep, MAX_BYTES, partPicture, VIEWS } from './parts.js';
import { bad, FINER } from './setup.js';

export const FEA_INSTRUCTIONS = `- Stress in a real part (a STEP file) is separate from the calculators: describe_fea first, then describe_part on a STEP file (its faces, numbered, with a picture), run_fea with what holds it and what loads it, and check_fea for the numbers and a stress picture. Faces are given by id or by a description. Check in the reply that the faces used are the ones you meant. Quote a factor only when the result has one, with its notes. A stress marked anything but settled is not a value to report as the part's. Never call a part safe from it. A solve takes from seconds to several minutes, one at a time: when run_fea returns before it is done, poll check_fea.`;

const WAIT = { run: 20, most: 50, part: 45 };
const ROWS = 80;
const ASSUMED = 'Linear static: small movements, one solid of one material, no yielding. Held faces do not move at all. A force is spread evenly over the area of its faces, and a pressure pushes into the surface. No gravity, contact, bolt preload, buckling, fatigue or heat.';

const r3 = (v) => (Number.isFinite(v) ? Number(v.toPrecision(4)) : v);
const mm = (v) => Number(v.toFixed(2)) + 0;
const text = (value) => ({ type: 'text', text: JSON.stringify(value) });
const image = (png) => ({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });

const NOT_STEP = 'No STEP file at that path. Give the full path of a .step or .stp file on the machine the server runs on.';
// Reads a STEP file an agent names, and nothing else: the checks are on the file a link leads to and on the open file
// itself, and every refusal reads the same, so a path tells nothing about what is there.
export async function readStep(file) {
  let handle;
  try {
    if (!path.isAbsolute(file)) throw new Error('relative');
    const real = await fsp.realpath(file);
    if (!/\.(step|stp)$/i.test(real)) throw new Error('extension');
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    handle = await fsp.open(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('not a file');
    const head = Buffer.alloc(256), { bytesRead } = await handle.read(head, 0, 256, 0);
    if (!isStep(head.subarray(0, bytesRead))) throw new Error('not STEP');
    if (stat.size > MAX_BYTES) throw bad('The STEP file is over 150 MB.');
    // (no more than the size checked, should the file be growing)
    const bytes = Buffer.alloc(stat.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead: n } = await handle.read(bytes, at, bytes.length - at, at);
      if (!n) break;
      at += n;
    }
    return { name: path.basename(real), bytes: bytes.subarray(0, at) };
  } catch (e) {
    throw e.expose ? e : bad(NOT_STEP);
  } finally {
    await handle?.close();
  }
}

const NORMALS = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
const point = z.array(z.number()).length(3);
const filter = z.object({
  type: z.enum(['plane', 'cylinder', 'cone', 'sphere', 'other']).optional(),
  radius: z.number().positive().optional().describe('mm, of a cylinder, cone or sphere'),
  axis: z.enum(['x', 'y', 'z']).optional().describe('A cylinder or cone along this axis'),
  concave: z.boolean().optional().describe('true: the inside of a hole or an inside fillet; false: a boss or an outside round'),
  normal: z.union([z.enum(Object.keys(NORMALS)), point]).optional().describe('A plane facing this way, out of the part: "+x" … "-z" or a vector'),
  near: point.optional().describe('Face centre within `within` mm of this point'),
  within: z.number().positive().optional().describe('mm, default 1'),
  minArea: z.number().positive().optional().describe('mm²'),
}).strict();
const faces = z.union([z.array(z.union([z.number().int(), filter])).min(1).max(200), filter])
  .describe('Face ids from describe_part ([3, 7]), a description that picks every face it fits ({ type: "cylinder", radius: 3.3, concave: true }), or a list of both');

function match(part, wanted) {
  if (!Object.keys(wanted).filter((key) => key !== 'within').length) throw bad('An empty description fits every face. Say which: type, radius, axis, concave, normal, near or minArea.');
  if (wanted.within !== undefined && wanted.near === undefined) throw bad('within is the distance from near: give near too.');
  const { normal, ...rest } = wanted;
  return filterFaces(part.faces, { ...rest, normal: typeof normal === 'string' ? NORMALS[normal] : normal }).map((f) => f.id);
}
function pick(part, wanted, what) {
  return [...new Set((Array.isArray(wanted) ? wanted : [wanted]).flatMap((item) => {
    if (typeof item === 'number') return [item];
    const ids = match(part, item);
    if (!ids.length) throw bad(`${what}: no face fits ${JSON.stringify(item)}. describe_part lists the faces.`);
    return ids;
  }))];
}

const faceRow = ({ id, type, area, centre, normal, axis, radius, concave }) => ({ id, type, area: r3(area), centre: centre.map(mm),
  ...(normal && { normal: normal.map((v) => Number(v.toFixed(3)) + 0) }), ...(axis && { axis: axis.map((v) => Number(v.toFixed(3)) + 0) }),
  ...(radius && { radius: r3(radius) }), ...(concave !== undefined && { concave }) });
// A group's name counts the whole part's faces of that kind: when only some of them are in the list, it says how many.
const groupsOf = (list, whole) => [...Map.groupBy(list, (f) => f.group)].map(([group, members]) => {
  const all = whole.filter((f) => f.group === group).length;
  return { group: members.length === all ? group : `${members.length} of ${all} ${group.replace(/^\d+ /, '')}`, faces: members.map((f) => f.id) };
});

// One word for how far to believe a peak.
const state = (p, checked) => (p.sharpCorner ? 'sharp corner, not a real value' : p.nearSupport ? 'beside a held face, not counted'
  : p.settled ? 'settled' : p.climbing ? 'still rising' : checked ? 'not settled' : 'one mesh only, not confirmed');

export function feaTools(server, { parts, jobs, page = null, partWait = WAIT.part }, { read, fail }) {
  const tool = (name, about, run) => server.registerTool(name, about, async (args) => {
    try { return { content: await run(args) }; } catch (e) { return fail(e); }
  });
  const known = (id) => {
    const part = parts.get(id);
    if (!part) throw bad('No such part. describe_part reads a STEP file by its path and gives the id.');
    return part;
  };

  // The setup as it was solved, its faces named by what they are, so a wrong pick shows.
  function used(setup) {
    const part = parts.get(setup.part), are = (ids) => (part ? groupsOf(part.faces.filter((f) => ids.includes(f.id)), part.faces).map((g) => g.group) : undefined);
    return { material: setup.material, mesh: setup.mesh, supports: setup.supports.map((s) => ({ ...s, are: are(s.faces) })),
      cases: setup.cases.map((c) => ({ name: c.name, loads: c.loads.map((l) => ({ ...l, are: are(l.faces) })) })) };
  }

  function report(j) {
    const over = !['queued', 'running'].includes(j.status), { result } = j;
    return { id: j.id, status: j.status, part: j.part, ...(!over && { stage: j.stage }), ...(j.position && { position: j.position }),
      seconds: j.seconds === null ? null : Math.round(j.seconds), ...(j.error && { error: j.error }),
      ...(result && { result: {
        confirmed: result.checked, mesh: { ...result.mesh, size: r3(result.mesh.size) }, massG: r3(result.mass), notes: result.notes,
        cases: result.cases.map((c) => ({ name: c.name, movementMm: r3(c.movement), factorOnYield: r3(c.factor),
          settledStressMPa: c.governing === null ? null : r3(c.peaks[c.governing].stress), notes: c.notes,
          peaks: c.peaks.map((p) => ({ MPa: r3(p.stress), state: state(p, result.checked), face: p.faceId, at: p.at.map(mm) })) })) } }),
      used: used(j.setup), assumed: ASSUMED, ...(page && { page: `${page}?job=${j.id}` }),
      ...(!over && { next: 'check_fea with this id (it can wait); cancel_fea stops it' }) };
  }

  tool('describe_fea', {
    title: 'Describe the part stress solver',
    description: 'What the stress solver for STEP parts can do and cannot, its units, materials and limits, how to choose faces and a mesh size, and how to read a result. Read it before run_fea.',
    inputSchema: {}, annotations: read,
  }, () => [text({
    does: 'Linear static stress and movement in one solid from a STEP file, meshed by Gmsh with quadratic tetrahedra and solved by CalculiX in Docker on this machine.',
    assumed: ASSUMED,
    units: { length: 'mm', force: 'N', pressure: 'MPa (N/mm²)', stress: 'MPa, von Mises', E: 'MPa', yield: 'MPa', density: 'g/cm³', mass: 'g' },
    materials: Object.fromEntries(Object.entries(MATERIALS).map(([id, m]) => [id, `${m.name}: E ${m.E}, nu ${m.nu}, yield ${m.yield}, density ${m.density}`])),
    materialNote: 'Give an id or your own { name, E, nu, yield, density }. Yield is the specified minimum for structural steels and typical for the rest: a certificate\'s value replaces it. Without a yield there is no factor.',
    supports: 'Faces held perfectly still. There is no roller, pin or spring. Holding more than the real part is held makes it look stiffer.',
    loads: 'force: vector [Fx, Fy, Fz] in N, the total over all its faces, spread evenly by area. pressure: value in MPa, positive into the surface. A held face can\'t be loaded. A twist can be made from opposite forces on two faces.',
    limits: { solids: 1, supports: 20, cases: 10, loadsPerCase: 20, fileMB: 150, minutesPerMesh: 15, memoryGB: 7, jobsAtOnce: 1 },
    faces: 'describe_part numbers the faces and groups them ("4 holes, Ø6.6, along z"). Use the ids, or a description: type, radius, axis, concave, normal, near with within, minArea. An inside fillet is a concave cylinder, so it is also called a hole: tell them apart by radius, area and centre. The ids stay the same for the same file, not for a new export.',
    mesh: `size is the largest element's edge, mm. Left out, it is the part's suggested size, about two elements through the mean wall. Curves get finer elements on their own. Each study is solved on that mesh and again ${FINER} times finer (check: false skips it, and then no stress is confirmed). The result's mesh (size, elements, nodes) is the finer one, and so are its peaks and picture: its size is the one asked for divided by ${FINER}. If a peak is still rising, use about half the size: the solve takes roughly eight times as long.`,
    reading: {
      settled: 'The stress changed by less than 5% on the finer mesh. Only these count.',
      'still rising / not settled': 'Not a value yet. Try a smaller mesh size.',
      'sharp corner': 'A sharp inside corner has no real value in this method: it rises for ever. The real part has some radius there, so model the fillet to get its stress.',
      'beside a held face': 'Holding a face perfectly still raises the stress along its edge. It is not counted, but a real joint can be highly stressed there too.',
      factorOnYield: 'Yield over the highest settled stress away from those places, or null. It covers yielding under these loads and supports only. It does not make a part safe.',
    },
  })]);

  tool('describe_part', {
    title: 'Read a STEP part and number its faces',
    description: 'Reads a STEP part, by the full path of a file on the server\'s machine or by the id of one read before (also one uploaded on the FEA page), and returns its id, size, volume, any problems, a suggested mesh size, its faces in groups ("2 holes, Ø6.6, along x") and one by one (id, type, area mm², centre, normal or axis, radius, concave), with a picture that has the ids on it. faces: only the faces that fit a description, lit in the picture, to check a pick before run_fea. One solid, up to 150 MB.',
    inputSchema: {
      path: z.string().max(4096).optional().describe('Full path of a .step or .stp file'),
      id: z.string().optional().describe('Or: the id of a part already read'),
      faces: filter.optional().describe('Only the faces that fit'),
      view: z.enum(VIEWS).optional().describe('The picture\'s view, default iso (from the front left, above). z is up, front looks along +y'),
      picture: z.boolean().optional().describe('Default true'),
    }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, // (it keeps a copy of the part)
  }, async ({ path: file, id, faces: wanted, view = 'iso', picture = true }) => {
    if (!file === !id) throw bad('Give a path or an id.');
    let part;
    if (id) part = known(id);
    else {
      const { name, bytes } = await readStep(file), reading = parts.add(name, bytes);
      let timer;
      part = await Promise.race([reading, new Promise((resolve) => { timer = setTimeout(resolve, 1000 * partWait); })]).finally(() => clearTimeout(timer));
      if (!part) {
        reading.catch(() => {});
        return [text({ reading: true, next: 'The part is large and is still being read. Call describe_part again with the same path.' })];
      }
    }
    const ids = wanted ? match(part, wanted) : [];
    if (wanted && !ids.length) throw bad(`No face fits ${JSON.stringify(wanted)}. Call describe_part without faces to see them all.`);
    const shown = wanted ? part.faces.filter((f) => ids.includes(f.id)) : part.faces;
    const rows = [...shown].sort((a, b) => b.area - a.area).slice(0, ROWS).sort((a, b) => a.id - b.id);
    const about = { id: part.id, name: part.name, sizeMm: part.size.map(mm), boundsMm: part.bounds.map((p) => p.map(mm)), volumeMm3: r3(part.volume),
      solids: part.solids, problems: part.problems, meshSizeMm: part.mesh, faceCount: part.faces.length, groups: groupsOf(shown, part.faces), faces: rows.map(faceRow),
      ...(rows.length < shown.length && { more: `Only the ${ROWS} largest of ${shown.length} faces are listed one by one. Ask with faces to see others.` }) };
    if (!picture) return [text(about)];
    return [text(about), image(partPicture(part, await parts.surface(part.id), { ids, view }))];
  });

  tool('run_fea', {
    title: 'Solve the stress in a part',
    description: 'Queues a linear static stress solve of a part from describe_part: a material, the faces held still, and load cases of forces (N) and pressures (MPa) on faces. Solves on two meshes to see which stresses have settled. One study solves at a time, never beside a CFD run. Waits up to `wait` seconds and returns the result, or the job id for check_fea. The reply says which faces were used and what they are, what was assumed, and for each case the largest movement, the peaks with how far to believe each, and a factor on yield only from a settled stress.',
    inputSchema: {
      part: z.string().describe('The part\'s id from describe_part'),
      material: z.union([z.string(), z.object({ name: z.string().optional(), E: z.number().describe('MPa'), nu: z.number(), yield: z.number().nullish().describe('MPa'), density: z.number().nullish().describe('g/cm³') }).strict()])
        .describe('An id from describe_fea ("al6061", "s235") or your own { name, E, nu, yield, density }'),
      supports: z.array(z.object({ name: z.string().optional(), faces }).strict()).min(1).max(20).describe('What holds the part still'),
      cases: z.array(z.object({ name: z.string().optional(), loads: z.array(z.object({
        name: z.string().optional(), faces, type: z.enum(['force', 'pressure']),
        vector: point.optional().describe('force: the total [Fx, Fy, Fz], N'), value: z.number().optional().describe('pressure: MPa, positive into the surface'),
      }).strict()).min(1).max(20) }).strict()).min(1).max(10).describe('Load cases, each solved on its own'),
      mesh: z.object({ size: z.number().positive().optional().describe('mm, default the part\'s suggested size'), check: z.boolean().optional().describe('Solve again on a finer mesh, default true. false is quicker and confirms nothing') }).strict().optional(),
      wait: z.number().min(0).max(WAIT.most).optional().describe(`Seconds to wait for the result, default ${WAIT.run}`),
    }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async ({ part: id, material, supports, cases, mesh, wait = WAIT.run }) => {
    const part = known(id);
    const chosen = typeof material === 'string' ? Object.hasOwn(MATERIALS, material) && MATERIALS[material] : material;
    if (!chosen) throw bad(`No material "${material.slice(0, 40)}". describe_fea lists them: ${Object.keys(MATERIALS).join(', ')}.`);
    const job = await jobs.submit({ part: id, material: chosen, mesh: { size: mesh?.size ?? part.mesh.suggested, check: mesh?.check ?? true },
      supports: supports.map((s, i) => ({ ...s, faces: pick(part, s.faces, s.name || `Support ${i + 1}`) })),
      cases: cases.map((c) => ({ ...c, loads: c.loads.map((l, i) => ({ ...l, faces: pick(part, l.faces, l.name || `Load ${i + 1}`) })) })) });
    return [text(report(await jobs.wait(job.id, wait)))];
  });

  tool('check_fea', {
    title: 'Read a stress solve',
    description: 'An FEA job by its id: queued (its position), running (what it is doing), done, failed (why) or cancelled. When done, the numbers and notes as run_fea gives them and a picture of the stress, with the highest marked. The mesh in the reply is the finer of the two solved. wait holds the call until it finishes, up to that many seconds.',
    inputSchema: {
      id: z.string(), wait: z.number().min(0).max(WAIT.most).optional().describe('Seconds to wait for it to finish, default 0'),
      picture: z.boolean().optional().describe('Default true'),
      case: z.string().optional().describe('The load case to draw, by name. Default the one with the highest stress'),
      field: z.enum(['stress', 'displacement']).optional().describe('Default stress'),
      view: z.enum(['peak', ...VIEWS]).optional().describe('Default peak: turned to show the stress the factor uses, or else the highest'),
      deform: z.union([z.literal('auto'), z.number().min(0)]).optional().describe('Draw the movement this many times its size, or auto. Default 0'),
    }, annotations: read,
  }, async ({ id, wait = 0, picture = true, case: name, field = 'stress', view = 'peak', deform = 0 }) => {
    const j = await jobs.wait(id, wait), about = report(j);
    if (!picture || j.status !== 'done') return [text(about)];
    const { cases } = j.result, highest = cases.reduce((best, c, i) => (c.peak.stress > cases[best].peak.stress ? i : best), 0);
    const index = name === undefined ? highest : cases.findIndex((c) => c.name.toLowerCase() === name.trim().toLowerCase());
    if (index < 0) throw bad(`No load case "${name.slice(0, 60)}". There are: ${cases.map((c) => c.name).join(', ')}.`);
    if (!j.surface) return [text({ ...about, picture: 'The pictures of older jobs are removed. Run it again to see them.' })];
    return [text({ ...about, picture: { case: cases[index].name, field, view, deform } }), image(await jobs.picture(id, { index, field, view, deform }))];
  });

  tool('cancel_fea', {
    title: 'Cancel a stress solve',
    description: 'Stops a queued or running FEA job. A job already over stays as it is.',
    inputSchema: { id: z.string() }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ id }) => {
    const { id: job, status, part } = await jobs.cancel(id);
    return [text({ id: job, status, part })];
  });
}
