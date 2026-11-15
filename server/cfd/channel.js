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
// Offset strip fins (stripChannelCase): the cell runs from one fin's middle plane to the half-pitch line, which holds
// half of that fin's strip in the even rows and half of the next fin's in the odd rows (each odd row sits half a pitch
// across), with the same symmetry planes. Across, three bands (half a fin, the gap between the two rows' faces, half
// a fin); along, one block per row; each block solid or fluid by which row's strip it holds. Still all hex, conformal.
//
// Pin fins (pinChannelCase): a column of half-pin cells along the flow (server/cfd/pinMesh.js), from the line through
// one row's pin centres to the line half a pitch across, symmetry planes on both: in line, every pin on the first;
// staggered, the odd rows' on the second. The O-grid around each pin is fine at its wall; the cells are not on one
// grid, so the run gives the numbers but not the section pictures.
//
// channelCase(design, mesh) returns { files: { path: text }, meta } for a case directory; the run is server/cfd/run.js.
import { MATERIALS, finPitch, isPin, totalPower } from '../../src/lib/thermal/design.js';
import { caseFiles, coolant, dict, onPatch } from './common.js';
import { blockMeshDict as pinBlocks, halfPinCell, sheet } from './pinMesh.js';

export const MESHES = {
  fine: { nx: 160, nyFin: 4, nyGap: 10, nzBase: 6, nzFin: 60 },
  base: { nx: 106, nyFin: 3, nyGap: 7, nzBase: 4, nzFin: 40 }, // each count ÷ 1.5
};

// The strip rows along the sink: { rows, len } (mm), as the solver has them (lib/thermal/geometry stripSegments)
export const stripRows = (d) => { const rows = Math.max(1, Math.round(d.base.L / d.fin.Ls)); return { rows, len: d.base.L / rows }; };

export function channelCase(d, which = 'fine', tune = {}) {
  if (d.fin.type === 'strip') return stripChannelCase(d, which, tune);
  if (isPin(d.fin.type)) return pinChannelCase(d, which, tune);
  if (isPin(d.fin.type) || d.fin.type !== 'plate') throw new Error('The CFD channel case is for plate and offset strip fins.');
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

// The strip cell (see the top): x one block per row, y three bands, z the base and the fin height.
function stripChannelCase(d, which, tune) {
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') throw new Error('Set the flow by velocity or volume for the CFD case (a fan curve needs the operating point first).');
  const M = MESHES[which], L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, t = d.fin.t, N = d.fin.N;
  const p = finPitch(d).pitch, y2 = p / 2, s = p - t, { rows, len } = stripRows(d);
  if (y2 - t / 2 <= t / 2 + 1e-6) throw new Error('The strips are too close for the CFD cell: the gap must be wider than a fin.');
  const { Q, pr } = coolant(d), Uch = Q / ((W - N * t) * 1e-3 * H * 1e-3);
  const q = totalPower(d) / ((L * 1e-3) * (W * 1e-3)), mat = MATERIALS[d.material];
  const X = Array.from({ length: rows + 1 }, (_, r) => r * len), Y = [0, t / 2, y2 - t / 2, y2], Z = [0, tb, tb + H];
  const nX = X.length, v = (ix, iy, iz) => ix + nX * (iy + 4 * iz);
  const verts = [];
  for (let iz = 0; iz < 3; iz++) for (let iy = 0; iy < 4; iy++) for (let ix = 0; ix < nX; ix++) verts.push(`(${+X[ix].toFixed(9)} ${+Y[iy].toFixed(9)} ${+Z[iz].toFixed(9)})`);
  const hex = (ix, iy, iz) => [v(ix, iy, iz), v(ix + 1, iy, iz), v(ix + 1, iy + 1, iz), v(ix, iy + 1, iz), v(ix, iy, iz + 1), v(ix + 1, iy, iz + 1), v(ix + 1, iy + 1, iz + 1), v(ix, iy + 1, iz + 1)].join(' ');
  // a strip in the block: the even rows' in the first band, the odd rows' in the last
  const solidAt = (r, b, c) => c === 0 || (b === 0 && r % 2 === 0) || (b === 2 && r % 2 === 1);
  // cells: along each strip, fine at its leading edge (the boundary layer starts again on every strip); across the
  // gap, fine at both rows' faces; up the fin, fine at the base and the shroud
  const nxr = Math.max(10, Math.round(M.nx / rows)), ny = [M.nyFin, M.nyGap, M.nyFin], nz = [M.nzBase, M.nzFin];
  const gy = ['1', '((0.5 0.5 3) (0.5 0.5 0.333333))', '1'], gz = ['1', '((0.5 0.5 4) (0.5 0.5 0.25))'];
  const blocks = [];
  for (let c = 0; c < 2; c++) for (let b = 0; b < 3; b++) for (let r = 0; r < rows; r++) {
    blocks.push(`hex (${hex(r, b, c)}) ${solidAt(r, b, c) ? 'solid' : 'fluid'} (${nxr} ${ny[b]} ${nz[c]}) simpleGrading (3 ${gy[b]} ${gz[c]})`);
  }
  const face = (a) => `(${a.join(' ')})`;
  const xFace = (ix, iy, iz) => face([v(ix, iy, iz), v(ix, iy + 1, iz), v(ix, iy + 1, iz + 1), v(ix, iy, iz + 1)]);
  const yFace = (ix, iy, iz) => face([v(ix, iy, iz), v(ix + 1, iy, iz), v(ix + 1, iy, iz + 1), v(ix, iy, iz + 1)]);
  const zFace = (ix, iy, iz) => face([v(ix, iy, iz), v(ix, iy + 1, iz), v(ix + 1, iy + 1, iz), v(ix + 1, iy, iz)]);
  const ends = { inlet: [], outlet: [], solid: [] };
  for (let c = 0; c < 2; c++) for (let b = 0; b < 3; b++) {
    (solidAt(0, b, c) ? ends.solid : ends.inlet).push(xFace(0, b, c));
    (solidAt(rows - 1, b, c) ? ends.solid : ends.outlet).push(xFace(rows, b, c));
  }
  const all = (fn) => { const out = []; for (let r = 0; r < rows; r++) for (let b = 0; b < 3; b++) out.push(fn(r, b)); return out; };
  const patch = (name, type, faces) => `    ${name}\n    {\n        type ${type};\n        faces\n        (\n${faces.map((f) => `            ${f}`).join('\n')}\n        );\n    }`;
  const sides = (iy) => { const out = []; for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) out.push(yFace(r, iy, c)); return out; };
  const blockMeshDict = dict('blockMeshDict', `convertToMeters 0.001;

vertices
(
${verts.map((q) => `    ${q}`).join('\n')}
);

blocks
(
${blocks.map((q) => `    ${q}`).join('\n')}
);

boundary
(
${[
    patch('inlet', 'patch', ends.inlet),
    patch('outlet', 'patch', ends.outlet),
    patch('solidEnds', 'wall', ends.solid),
    patch('top', 'wall', all((r, b) => zFace(r, b, 2))),
    patch('bottom', 'wall', all((r, b) => zFace(r, b, 0))),
    patch('symFin', 'symmetryPlane', sides(0)),
    patch('symGap', 'symmetryPlane', sides(3)),
  ].join('\n')}
);
`, 'system');

  const cells = rows * nxr * (ny[0] + ny[1] + ny[2]) * (nz[0] + nz[1]);
  // the fin probes: the middle of the strip at mid-length (tip and root), and the last strip's tip at its trailing end
  const probe = stripProbes(d);
  const monitors = [
    onPatch('baseBottom', 'solid', 'bottom', 'areaAverage', 'T'),
    onPatch('baseBottomMax', 'solid', 'bottom', 'max', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    onPatch('wallT', 'solid', 'solid_to_fluid', 'areaAverage', 'T'),
    `    finProbes { type probes; libs (sampling); region solid; fields (T); writeControl timeStep; writeInterval 10; log false;
        probeLocations ( ${probe.map(([x, y, z]) => `(${x * 1e-3} ${y * 1e-3} ${z * 1e-3})`).join(' ')} ); }`,
  ];
  const files = { 'system/blockMeshDict': blockMeshDict, ...caseFiles({ d, Uch, heater: { patch: 'bottom', mode: 'flux', value: q }, monitors, endTime: which === 'fine' ? 2500 : 2000, ...(tune.endTime ? { endTime: tune.endTime } : {}), tune }) };
  const meta = {
    mesh: which, cells, Uch, q, Tin: d.coolant.Tin, L, W, tb, H, t, s, N, k: mat.k, rows, len,
    cellWidth: y2 * 1e-3, heatIn: q * (L * 1e-3) * (y2 * 1e-3), props: { cp: pr.cp, mu: pr.mu, Pr: pr.Pr, k: pr.k },
  };
  return { files, meta };
}

// The strip cell's fin probes, [x, y, z] mm in the cell (y from the even rows' fin's middle plane): the strip at
// mid-length at its middle, its tip and its root; the last strip's tip near its trailing end. With the rows they are
// in, for the solver's side (server/cfd/compare.js tier1Channel).
export function stripProbes(d) {
  const { rows, len } = stripRows(d), t = d.fin.t, y2 = finPitch(d).pitch / 2, tb = d.base.t, H = d.fin.H;
  const rm = Math.min(rows - 1, Math.floor(rows / 2)), last = rows - 1, yIn = (r) => (r % 2 ? y2 - t / 4 : t / 4);
  const xm = (rm + 0.5) * len, xe = d.base.L - 0.02 * len;
  return Object.assign([[xm, yIn(rm), tb + H - 0.05], [xm, yIn(rm), tb + 0.05], [xe, yIn(last), tb + H - 0.05]], { rows: [rm, rm, last] });
}

// the pin cell's O-grid: cells per 45° of arc, radially in the fluid and in the core, the radial grading
export const PIN_MESHES = { base: { a: 5, r: 10, c: 3, rr: 6 }, fine: { a: 7, r: 15, c: 4, rr: 6 } };

// The pin cell's probes, [x, y, z] mm (the cell's y from its first edge): the pin at mid-length near its middle (tip
// and root), the last pin's tip; and the rows they are in.
export function pinProbes(d) {
  const { nx, ny, D, H, type } = d.fin, SL = d.base.L / nx, b = d.base.W / ny / 2, tb = d.base.t;
  const im = Math.min(nx - 1, Math.floor(nx / 2)), last = nx - 1, yIn = (r) => (type === 'pin-staggered' && r % 2 ? b - D / 8 : D / 8);
  const x = (r) => (r + 0.5) * SL;
  return Object.assign([[x(im), yIn(im), tb + H - 0.05], [x(im), yIn(im), tb + 0.05], [x(last), yIn(last), tb + H - 0.05]], { rows: [im, im, last] });
}

function pinChannelCase(d, which, tune) {
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') throw new Error('Set the flow by velocity or volume for the CFD case (a fan curve needs the operating point first).');
  const M = MESHES[which], n = PIN_MESHES[which], L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, { nx, ny, D } = d.fin;
  const SL = L / nx, ST = W / ny, R = D / 2, a = SL / 2, b = ST / 2, staggered = d.fin.type === 'pin-staggered';
  if (R > Math.min(a, b) - 0.1) throw new Error('The pins are too close for the CFD cell: leave at least 0.2 mm between them.');
  const { Q, pr } = coolant(d), Uch = Q / ((W * 1e-3) * (H * 1e-3)); // the approach velocity: the cell's inlet has no pin
  const q = totalPower(d) / ((L * 1e-3) * (W * 1e-3)), mat = MATERIALS[d.material];
  const sh = sheet();
  for (let i = 0; i < nx; i++) halfPinCell(sh, { xc: (i + 0.5) * SL, y0: 0, a, b, R, top: staggered && i % 2 === 1, n });
  const layers = [
    { z0: 0, z1: tb, n: M.nzBase, grading: 1, zone: () => 'solid' },
    { z0: tb, z1: tb + H, n: M.nzFin, grading: '((0.5 0.5 4) (0.5 0.5 0.25))', zone: (qd) => (qd.zone === 'pin' ? 'solid' : 'fluid') },
  ];
  const e = 1e-6;
  const patchOf = ({ x0, x1, y0, y1, layer }) => {
    if (Math.abs(x0) < e && Math.abs(x1) < e) return layer === 0 ? 'solidEnds' : 'inlet';
    if (Math.abs(x0 - L) < e && Math.abs(x1 - L) < e) return layer === 0 ? 'solidEnds' : 'outlet';
    if (Math.abs(y0) < e && Math.abs(y1) < e) return 'symFin';
    if (Math.abs(y0 - b) < e && Math.abs(y1 - b) < e) return 'symGap';
    return null;
  };
  const m = pinBlocks(sh, layers, patchOf);
  const types = { inlet: 'patch', outlet: 'patch', solidEnds: 'wall', zmax: 'wall', zmin: 'wall', symFin: 'symmetryPlane', symGap: 'symmetryPlane' };
  const names = { zmax: 'top', zmin: 'bottom' };
  const boundary = Object.entries(m.faces).map(([k, fs]) => `    ${names[k] || k}\n    {\n        type ${types[k]};\n        faces\n        (\n${fs.map((f) => `            ${f}`).join('\n')}\n        );\n    }`).join('\n');
  const blockMeshDict = dict('blockMeshDict', `convertToMeters 0.001;

vertices
(
${m.verts.map((v) => `    ${v}`).join('\n')}
);

blocks
(
${m.blocks.map((v) => `    ${v}`).join('\n')}
);

edges
(
${m.edges.map((v) => `    ${v}`).join('\n')}
);

boundary
(
${boundary}
);
`, 'system');
  const per2d = sh.quads.reduce((t, qd) => t + qd.n[0] * qd.n[1], 0), cells = per2d * (M.nzBase + M.nzFin);
  const probe = pinProbes(d);
  const monitors = [
    onPatch('baseBottom', 'solid', 'bottom', 'areaAverage', 'T'),
    onPatch('baseBottomMax', 'solid', 'bottom', 'max', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    onPatch('wallT', 'solid', 'solid_to_fluid', 'areaAverage', 'T'),
    `    finProbes { type probes; libs (sampling); region solid; fields (T); writeControl timeStep; writeInterval 10; log false;
        probeLocations ( ${probe.map(([x, y, z]) => `(${x * 1e-3} ${y * 1e-3} ${z * 1e-3})`).join(' ')} ); }`,
  ];
  const files = { 'system/blockMeshDict': blockMeshDict, ...caseFiles({ d, Uch, heater: { patch: 'bottom', mode: 'flux', value: q }, monitors, endTime: which === 'fine' ? 2500 : 2000, ...(tune.endTime ? { endTime: tune.endTime } : {}), tune }) };
  const meta = {
    mesh: which, cells, Uch, q, Tin: d.coolant.Tin, L, W, tb, H, D, nx, ny, SL, ST, k: mat.k, pins: true,
    cellWidth: b * 1e-3, heatIn: q * (L * 1e-3) * (b * 1e-3), props: { cp: pr.cp, mu: pr.mu, Pr: pr.Pr, k: pr.k },
  };
  return { files, meta };
}
