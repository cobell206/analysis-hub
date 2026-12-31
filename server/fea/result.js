// What a study says of its solves: each case's movement, peaks and factor on yield, with plain notes on how far to believe
// them. One rule holds throughout: a stress is only used for the factor when a finer mesh has confirmed it.
import { compareMeshes } from './solve.js';

const show = (v) => String(Number(v.toPrecision(3)));

// A peak is a node of the mesh. Its face is the one whose surface has that node, or none for a node inside the solid.
export function faceFinder({ positions, triangles, faceIds }) {
  return (at) => {
    let best = Infinity, point = -1;
    for (let i = 0; i < positions.length; i += 3) {
      const d = (positions[i] - at[0]) ** 2 + (positions[i + 1] - at[1]) ** 2 + (positions[i + 2] - at[2]) ** 2;
      if (d < best) { best = d; point = i / 3; }
    }
    // (positions are single precision: a coordinate's rounding grows with its size)
    if (!(Math.sqrt(best) <= 1e-6 * Math.max(1, ...at.map(Math.abs)))) return null;
    const corner = triangles.indexOf(point);
    return corner < 0 ? null : faceIds[Math.floor(corner / 3)];
  };
}

// The solver's surface is numbered by CAD tag: number it by the part's faces, as its drawing surface is.
export function byFace(surface, part) {
  const ids = new Map(part.faces.flatMap((f) => f.tags.map((tag) => [tag, f.id])));
  return { ...surface, faceIds: surface.faceIds.map((tag) => ids.get(tag) ?? 0) };
}

const place = (p) => (p.faceId ? `at face ${p.faceId}` : 'inside the part');
// Why a peak can't be used, or null when it can.
function doubt(p, checked) {
  if (p.sharpCorner) return 'is at a sharp inside corner, where the stress rises with every finer mesh, so it is not a real value. A fillet drawn there would have one';
  if (p.nearSupport) return 'is beside a held face, where holding it perfectly still raises the stress, so it is not counted';
  if (!checked) return 'comes from one mesh only, so it is not confirmed';
  if (p.climbing) return `is still rising: it was ${show(p.coarseStress)} MPa on the coarser mesh. A smaller mesh size is needed to settle it`;
  if (!p.settled) return p.coarseStress === null ? 'was not there on the coarser mesh, so it is not confirmed. A smaller mesh size may settle it'
    : `has not settled: it was ${show(p.coarseStress)} MPa on the coarser mesh. A smaller mesh size may settle it`;
  return null;
}

const places = (list, faceAt) => {
  const ids = [...new Set(list.map((p) => faceAt(p.at)).filter(Boolean))];
  return ids.length ? ` (at face${ids.length > 1 ? 's' : ''} ${ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}` : ids[0]})` : '';
};
// The stress around a held face or a sharp inside corner is left out of the factor, and so is what lies within three
// mesh sizes of such a peak (server/fea/calculix.js peaks): one sentence says where, and that nothing is known there.
function zones(all, { faceAt, reach }) {
  const held = all.filter((p) => p.nearSupport), corners = all.filter((p) => p.sharpCorner && !p.nearSupport);
  if (!held.length && !corners.length) return null;
  const where = [held.length && `the held faces${places(held, faceAt)}`, corners.length && `a sharp inside corner${places(corners, faceAt)}`].filter(Boolean).join(' or of ');
  return `Nothing within ${show(reach)} mm of ${where} is counted in the factor, and the highest stress there is not known.`;
}

function caseResult(step, peaks, { setup, checked, faceAt, diagonal, reach }) {
  const limit = setup.material.yield, notes = [];
  const all = peaks.map(({ stress, at, sharpCorner, nearSupport, settled = false, climbing = false, coarseStress = null }) =>
    ({ stress, at, faceId: faceAt(at), settled, climbing, sharpCorner, nearSupport, coarseStress }));
  const usable = (p) => p.settled && !p.sharpCorner && !p.nearSupport;
  const governing = all.findIndex(usable), top = all[0], best = all[governing];
  // A higher stress in the open that has not settled is as real as the settled one, and may be higher still.
  const open = all.slice(0, governing < 0 ? all.length : governing).find((p) => !p.sharpCorner && !p.nearSupport);
  const factor = best && !open && limit ? limit / best.stress : null;
  const why = doubt(top, checked);
  if (why) notes.push(`The highest stress, ${show(top.stress)} MPa ${place(top)}, ${why}.`);
  if (open && open !== top) notes.push(`The next, ${show(open.stress)} MPa ${place(open)}, ${doubt(open, checked)}.`);
  if (best && (why || open)) notes.push(`The highest stress that settled is ${show(best.stress)} MPa ${place(best)}.`);
  if (factor !== null) {
    notes.push(`The factor is the yield strength, ${show(limit)} MPa, over ${show(best.stress)} MPa ${place(best)}.${why ? ' It says nothing about the higher stress above.' : ''}`);
    if (factor < 1) notes.push('That stress is above yield: the part would bend for good there, and this solve no longer describes it.');
  } else if (!limit) notes.push('There is no factor: the material has no yield strength.');
  else if (best) notes.push('There is no factor: a higher stress away from corners and supports has not settled.');
  else notes.push('There is no factor: no stress away from corners and supports has settled.');
  const zone = zones(all, { faceAt, reach });
  if (zone) notes.push(zone);
  if (step.maxDisplacement > 0.05 * diagonal) notes.push('The part moves by more than 5% of its size. The solve assumes small movements, so it is off by an unknown amount here.');
  return { name: step.name, movement: step.maxDisplacement, peak: top, peaks: all, governing: governing < 0 ? null : governing, factor, notes };
}

// solves: the coarser mesh's result and the finer's, or one alone. missing: why a second mesh that was asked for is not there.
export function studyResult({ setup, part, solves, seconds, missing = null }) {
  const last = solves.at(-1), checked = solves.length > 1, surface = byFace(last.surface, part), faceAt = faceFinder(surface);
  const compared = checked ? compareMeshes(solves[0], last).cases : null;
  const diagonal = Math.hypot(...part.size), notes = [];
  if (missing) notes.push(`The finer mesh that would confirm the stresses did not finish: ${missing} The numbers are from the first mesh.`);
  else if (!checked) notes.push('Solved on one mesh, as asked, so no stress is confirmed.');
  if (solves.some((s) => s.retry)) notes.push('The solver was run twice: the first run\'s reactions did not balance the loads.');
  const { density } = setup.material;
  return { surface, result: {
    // (the finer mesh's, as the surface and the peaks are: its size is the setup's divided by FINER when two meshes were solved)
    mesh: { size: last.mesh.size, elements: last.mesh.elements, nodes: last.mesh.nodes },
    solver: last.solver, seconds, memoryGB: Math.max(...solves.map((s) => s.memoryGB)), checked,
    mass: density ? part.volume * density / 1000 : null, notes,
    cases: last.cases.map((step, i) => caseResult(step, compared ? compared[i].peaks : step.peaks, { setup, checked, faceAt, diagonal, reach: 3 * last.mesh.size })),
  } };
}
