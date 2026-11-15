// Tier 2, second case: the whole plate-fin sink with its real heat source, to check how heat spreads from a small
// source through the base, which the channel cell can't. Half of it when the design is symmetric about the middle of
// its width (an even number of fins and every source centred across), with a symmetry plane there; else all of it.
// The duct's side walls are no-slip and adiabatic (the edge half-channels), the shroud on the tips likewise.
//
// All-hex blockMesh: a station at every fin face and source edge across the flow, at every source edge along it, so
// each block is all fluid or all solid and the source is a patch of whole faces (its power is set as a total, so the
// patch's area needn't match the source's to the micrometre). Gaps graded to both walls, the fin height to the base
// and the shroud, the first stretch of the flow to the leading edge.
import { finPitch, isPin, totalPower } from '../../src/lib/thermal/design.js';
import { finCenters } from '../../src/lib/thermal/geometry.js';
import { caseFiles, coolant, dict, onPatch } from './common.js';

// target cell sizes (mm) and counts; the fine mesh 1.5× finer each way
export const SINK_MESHES = {
  base: { dx: 1.25, gapCells: 8, finCells: 3, nzBase: 4, nzFin: 30 },
  fine: { dx: 0.83, gapCells: 12, finCells: 4, nzBase: 6, nzFin: 45 },
};

const uniq = (a, tol = 1e-6) => a.sort((p, q) => p - q).filter((v, i, s) => !i || v - s[i - 1] > tol);

export function sinkCase(d, which = 'base', tune = {}) {
  if (isPin(d.fin.type) || d.fin.type !== 'plate') throw new Error('The CFD sink case is for plate fins.');
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') throw new Error('Set the flow by velocity or volume for the CFD case.');
  const M = SINK_MESHES[which], L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, t = d.fin.t, N = d.fin.N, s = finPitch(d).gap;
  const half = N % 2 === 0 && d.sources.every((q) => Math.abs(q.y - W / 2) < 1e-6);
  const Ymax = half ? W / 2 : W;
  const fins = finCenters(d).filter((y) => y < Ymax).map((y) => [y - t / 2, y + t / 2]);
  const inFin = (y) => fins.some(([a, b]) => y > a + 1e-6 && y < b - 1e-6);
  // sources clipped to the modelled width; their edges snapped out of fin footprints to the nearest fin face
  const srcs = d.sources.map((q) => {
    const snap = (y) => { const f = fins.find(([a, b]) => y > a && y < b); return f ? (y - f[0] < f[1] - y ? f[0] : f[1]) : y; };
    return { x0: q.x - q.l / 2, x1: q.x + q.l / 2, y0: snap(Math.max(0, q.y - q.w / 2)), y1: snap(Math.min(Ymax, q.y + q.w / 2)), P: q.P * (half ? 0.5 : 1) };
  });
  const X = uniq([0, L, ...srcs.flatMap((q) => [q.x0, q.x1]).filter((x) => x > 0 && x < L)]);
  const Y = uniq([0, Ymax, ...fins.flat(), ...srcs.flatMap((q) => [q.y0, q.y1]).filter((y) => y > 0 && y < Ymax && !inFin(y))]);
  const Z = [0, tb, tb + H];
  const nX = X.length - 1, nY = Y.length - 1;
  const isFinSeg = (j) => inFin((Y[j] + Y[j + 1]) / 2);
  const wallAt = (y) => y < 1e-6 || fins.some(([a, b]) => Math.abs(y - a) < 1e-6 || Math.abs(y - b) < 1e-6);

  // cells and grading per segment (so neighbouring blocks always match)
  const xs = X.slice(0, -1).map((x, i) => ({ n: Math.max(4, Math.round((X[i + 1] - x) / M.dx)), g: i === 0 ? 0.3 : 1 }));
  const ys = Y.slice(0, -1).map((y, j) => {
    const len = Y[j + 1] - y;
    if (isFinSeg(j)) return { n: M.finCells, g: '1' };
    const n = Math.max(3, Math.round((M.gapCells * len) / s));
    const lo = wallAt(y), hi = wallAt(Y[j + 1]) && Y[j + 1] < Ymax - 1e-6;
    return { n, g: lo && hi ? '((0.5 0.5 3) (0.5 0.5 0.333))' : lo ? '3' : hi ? '0.333' : '1' };
  });
  const zs = [{ n: M.nzBase, g: '1' }, { n: M.nzFin, g: '((0.5 0.5 4) (0.5 0.5 0.25))' }];

  const v = (i, j, k) => i + (nX + 1) * (j + (nY + 1) * k);
  const verts = [];
  for (let k = 0; k < 3; k++) for (let j = 0; j <= nY; j++) for (let i = 0; i <= nX; i++) verts.push(`(${X[i]} ${Y[j]} ${Z[k]})`);
  const blocks = [], faces = { inlet: [], outlet: [], solidEnds: [], top: [], heater: [], bottom: [], side: [], symMid: [], farSide: [] };
  const quad = (a) => `(${a.join(' ')})`;
  for (let k = 0; k < 2; k++) for (let j = 0; j < nY; j++) for (let i = 0; i < nX; i++) {
    const solid = k === 0 || isFinSeg(j);
    blocks.push(`hex (${[v(i, j, k), v(i + 1, j, k), v(i + 1, j + 1, k), v(i, j + 1, k), v(i, j, k + 1), v(i + 1, j, k + 1), v(i + 1, j + 1, k + 1), v(i, j + 1, k + 1)].join(' ')}) ${solid ? 'solid' : 'fluid'} (${xs[i].n} ${ys[j].n} ${zs[k].n}) simpleGrading (${xs[i].g} ${ys[j].g} ${zs[k].g})`);
    const xf = (ii) => quad([v(ii, j, k), v(ii, j + 1, k), v(ii, j + 1, k + 1), v(ii, j, k + 1)]);
    if (i === 0) (solid ? faces.solidEnds : faces.inlet).push(xf(0));
    if (i === nX - 1) (solid ? faces.solidEnds : faces.outlet).push(xf(nX));
    if (k === 1) faces.top.push(quad([v(i, j, 2), v(i, j + 1, 2), v(i + 1, j + 1, 2), v(i + 1, j, 2)]));
    if (k === 0) {
      const xm = (X[i] + X[i + 1]) / 2, ym = (Y[j] + Y[j + 1]) / 2, heated = srcs.some((q) => xm > q.x0 && xm < q.x1 && ym > q.y0 && ym < q.y1);
      (heated ? faces.heater : faces.bottom).push(quad([v(i, j, 0), v(i, j + 1, 0), v(i + 1, j + 1, 0), v(i + 1, j, 0)]));
    }
    if (j === 0) faces.side.push(quad([v(i, 0, k), v(i + 1, 0, k), v(i + 1, 0, k + 1), v(i, 0, k + 1)]));
    if (j === nY - 1) (half ? faces.symMid : faces.farSide).push(quad([v(i, nY, k), v(i, nY, k + 1), v(i + 1, nY, k + 1), v(i + 1, nY, k)]));
  }
  const types = { inlet: 'patch', outlet: 'patch', solidEnds: 'wall', top: 'wall', heater: 'wall', bottom: 'wall', side: 'wall', symMid: 'symmetryPlane', farSide: 'wall' };
  const patches = Object.entries(faces).filter(([, f]) => f.length).map(([name, f]) => `    ${name}\n    {\n        type ${types[name]};\n        faces\n        (\n${f.map((q) => `            ${q}`).join('\n')}\n        );\n    }`);
  const blockMeshDict = dict('blockMeshDict', `convertToMeters 0.001;\n\nvertices\n(\n${verts.map((q) => `    ${q}`).join('\n')}\n);\n\nblocks\n(\n${blocks.map((b) => `    ${b}`).join('\n')}\n);\n\nboundary\n(\n${patches.join('\n')}\n);\n`, 'system');

  const { Q, pr } = coolant(d), Uch = Q / ((W - N * t) * 1e-3 * H * 1e-3), P = srcs.reduce((a, q) => a + q.P, 0);
  const cells = xs.reduce((a, q) => a + q.n, 0) * ys.reduce((a, q) => a + q.n, 0) * (M.nzBase + M.nzFin);
  const monitors = [
    onPatch('heaterMean', 'solid', 'heater', 'areaAverage', 'T'),
    onPatch('heaterMax', 'solid', 'heater', 'max', 'T'),
    onPatch('baseBottom', 'solid', 'bottom', 'areaAverage', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
  ];
  const files = { 'system/blockMeshDict': blockMeshDict, ...caseFiles({ d, Uch, heater: { patch: 'heater', mode: 'power', value: P }, monitors, endTime: 3000, ...(tune.endTime ? { endTime: tune.endTime } : {}), tune }) };
  return { files, meta: { mesh: which, cells, half, Uch, P, Ptotal: totalPower(d), Tin: d.coolant.Tin, props: { cp: pr.cp } } };
}
