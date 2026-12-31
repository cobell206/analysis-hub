// A 10 mm cube as the STEP importer describes it and as the solver answers for it, for tests with no Docker.
// Its faces are 1 to 6 (left, right, front, back, bottom, top), CAD tags 101 to 106.
import { describeMesh } from '../../server/fea/surface.js';

const corners = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
const quads = [[0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2], [0, 3, 2, 1], [4, 5, 6, 7]];
const mesh = {
  positions: corners.flat(), triangles: quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]),
  faceIds: quads.flatMap((_, i) => [101 + i, 101 + i]),
};
export const STEP = Buffer.from('ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n');
export const describeCube = async () => describeMesh(mesh);

// peaks: one list a case, each { stress, at?, sharpCorner?, nearSupport? }
export function solvedCube(request, peaks = request.cases.map(() => [{ stress: 50 }])) {
  const cases = request.cases.map(({ name }, i) => ({ name, maxDisplacement: 0.01 * (i + 1), maxStress: peaks[i][0].stress,
    peaks: peaks[i].map((p, k) => ({ at: corners[6 - k], sharpCorner: false, nearSupport: false, ...p })) }));
  return { mesh: { size: request.mesh.size, elements: 100, nodes: 200 }, solver: 'direct', fellBack: false, retry: null, seconds: 1, memoryGB: 0.5, cases,
    surface: { positions: Float32Array.from(mesh.positions), triangles: Uint32Array.from(mesh.triangles), faceIds: Uint32Array.from(mesh.faceIds),
      cases: cases.map((_, i) => ({ stress: Float32Array.from(corners, (c, k) => k + i), displacement: new Float32Array(24).fill(0.001) })) } };
}

export const setupFor = (part, extra = {}) => ({ part, material: { name: 'Steel', E: 200000, nu: 0.3, yield: 250, density: 7.85 },
  mesh: { size: 2, check: true }, supports: [{ name: 'Base', faces: [5] }],
  cases: [{ name: 'Pull', loads: [{ name: 'Top', faces: [6], type: 'force', vector: [0, 0, 100] }] }], ...extra });
