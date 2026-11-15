// Tier 2, first case (docs/thermal-solver.md §6): one channel of a ducted plate-fin sink, solved by OpenFOAM's
// conjugate heat transfer solver (chtMultiRegionSimpleFoam, our develop build) as the check on the in-browser solver.
//
// The unit cell: half a fin (y 0 → t/2) and half the gap beside it (→ t/2 + s/2), symmetry planes on both sides,
// the base under them, a no-slip adiabatic shroud on the fin tips, the inlet and outlet at the sink's ends. Every
// channel of a sink heated evenly over its base is this cell, so its temperatures are the whole sink's. Laminar
// (the spec's default for Re_Dh < 2000), uniform inlet velocity (as the solver's correlations assume), the heater's
// flux on the base underside. Four conformal hex blocks from blockMesh, graded to the fin wall, the base, the shroud
// and the leading edge; the fluid and solid split by cell zone. All-hex, no snapping: deterministic.
//
// channelCase(design, mesh) returns { files: { path: text }, meta } for a case directory; the run is server/cfd/run.js.
import { MATERIALS, finPitch, isPin, totalPower } from '../../src/lib/thermal/design.js';
import { caseFiles, coolant, dict, onPatch } from './common.js';

export const MESHES = {
  fine: { nx: 160, nyFin: 4, nyGap: 10, nzBase: 6, nzFin: 60 },
  base: { nx: 106, nyFin: 3, nyGap: 7, nzBase: 4, nzFin: 40 }, // each count ÷ 1.5
};

export function channelCase(d, which = 'fine', tune = {}) {
  if (isPin(d.fin.type) || d.fin.type !== 'plate') throw new Error('The CFD channel case is for plate fins.');
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') throw new Error('Set the flow by velocity or volume for the CFD case (a fan curve needs the operating point first).');
  const M = MESHES[which], L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, t = d.fin.t, N = d.fin.N;
  // the unit cell: half a fin and half the gap beside it, at the design's fin pitch (finPitch: its layout)
  const s = finPitch(d).gap, y1 = t / 2, y2 = t / 2 + s / 2, z1 = tb, z2 = tb + H;
  const { Q, pr } = coolant(d), Uch = Q / ((W - N * t) * 1e-3 * H * 1e-3);
  const q = totalPower(d) / ((L * 1e-3) * (W * 1e-3)); // the heater's flux, W/m², over the whole base
  const mat = MATERIALS[d.material];

  // vertices: x ∈ {0, L}, y ∈ {0, y1, y2}, z ∈ {0, z1, z2}; index = ix + 2·(iy + 3·iz)
  const X = [0, L], Y = [0, y1, y2], Z = [0, z1, z2], v = (ix, iy, iz) => ix + 2 * (iy + 3 * iz);
  const verts = [];
  for (let iz = 0; iz < 3; iz++) for (let iy = 0; iy < 3; iy++) for (let ix = 0; ix < 2; ix++) verts.push(`(${X[ix]} ${Y[iy]} ${Z[iz]})`);
  const hex = (iy, iz) => [v(0, iy, iz), v(1, iy, iz), v(1, iy + 1, iz), v(0, iy + 1, iz), v(0, iy, iz + 1), v(1, iy, iz + 1), v(1, iy + 1, iz + 1), v(0, iy + 1, iz + 1)].join(' ');
  // gradings: x fine at the leading edge; the gap fine at the fin wall; the fin height fine at the base and the shroud
  const gx = 0.2, gyGap = 4, gzFin = '((0.5 0.5 4) (0.5 0.5 0.25))';
  const blocks = [
    `hex (${hex(0, 0)}) solid (${M.nx} ${M.nyFin} ${M.nzBase}) simpleGrading (${gx} 1 1)`,
    `hex (${hex(1, 0)}) solid (${M.nx} ${M.nyGap} ${M.nzBase}) simpleGrading (${gx} ${gyGap} 1)`,
    `hex (${hex(0, 1)}) solid (${M.nx} ${M.nyFin} ${M.nzFin}) simpleGrading (${gx} 1 ${gzFin})`,
    `hex (${hex(1, 1)}) fluid (${M.nx} ${M.nyGap} ${M.nzFin}) simpleGrading (${gx} ${gyGap} ${gzFin})`,
  ];
  const face = (a) => `(${a.join(' ')})`;
  const xFace = (ix, iy, iz) => face([v(ix, iy, iz), v(ix, iy + 1, iz), v(ix, iy + 1, iz + 1), v(ix, iy, iz + 1)]);
  const yFace = (iy, iz) => face([v(0, iy, iz), v(1, iy, iz), v(1, iy, iz + 1), v(0, iy, iz + 1)]);
  const zFace = (iy, iz) => face([v(0, iy, iz), v(0, iy + 1, iz), v(1, iy + 1, iz), v(1, iy, iz)]);
  const patch = (name, type, faces) => `    ${name}\n    {\n        type ${type};\n        faces\n        (\n${faces.map((f) => `            ${f}`).join('\n')}\n        );\n    }`;
  const blockMeshDict = dict('blockMeshDict', `convertToMeters 0.001;

vertices
(
${verts.map((p) => `    ${p}`).join('\n')}
);

blocks
(
${blocks.map((b) => `    ${b}`).join('\n')}
);

boundary
(
${[
    patch('inlet', 'patch', [xFace(0, 1, 1)]),
    patch('outlet', 'patch', [xFace(1, 1, 1)]),
    patch('solidEnds', 'wall', [xFace(0, 0, 0), xFace(0, 1, 0), xFace(0, 0, 1), xFace(1, 0, 0), xFace(1, 1, 0), xFace(1, 0, 1)]),
    patch('top', 'wall', [zFace(0, 2), zFace(1, 2)]),
    patch('bottom', 'wall', [zFace(0, 0), zFace(1, 0)]),
    patch('symFin', 'symmetryPlane', [yFace(0, 0), yFace(0, 1)]),
    patch('symGap', 'symmetryPlane', [yFace(2, 0), yFace(2, 1)]),
  ].join('\n')}
);
`, 'system');

  const cells = M.nx * (M.nyFin + M.nyGap) * (M.nzBase + M.nzFin);
  const monitors = [
    onPatch('baseBottom', 'solid', 'bottom', 'areaAverage', 'T'),
    onPatch('baseBottomMax', 'solid', 'bottom', 'max', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    // the wetted wall's mean temperature (the interface, solid side), for a Nusselt number on the log-mean difference
    onPatch('wallT', 'solid', 'solid_to_fluid', 'areaAverage', 'T'),
    `    finProbes { type probes; libs (sampling); region solid; fields (T); writeControl timeStep; writeInterval 10; log false;
        probeLocations ( (${L * 0.5e-3} ${y1 * 0.5e-3} ${(z2 - 0.05) * 1e-3}) (${L * 0.5e-3} ${y1 * 0.5e-3} ${(z1 + 0.05) * 1e-3}) (${L * 0.98e-3} ${y1 * 0.5e-3} ${(z2 - 0.05) * 1e-3}) ); }`,
  ];
  const files = { 'system/blockMeshDict': blockMeshDict, ...caseFiles({ d, Uch, heater: { patch: 'bottom', mode: 'flux', value: q }, monitors, endTime: which === 'fine' ? 2500 : 2000, ...(tune.endTime ? { endTime: tune.endTime } : {}), tune }) };
  const meta = {
    mesh: which, cells, Uch, q, Tin: d.coolant.Tin, L, W, tb, H, t, s, N, k: mat.k,
    cellWidth: y2 * 1e-3, heatIn: q * (L * 1e-3) * (y2 * 1e-3), props: { cp: pr.cp, mu: pr.mu, Pr: pr.Pr, k: pr.k },
  };
  return { files, meta };
}
