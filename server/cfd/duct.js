// Tier 2, third case: an open plate-fin sink in its duct, to check how the air divides between the fins and the
// clearances around them (the solver's bypass split, docs/bypass.md) and the pressure drop across the sink, with
// nothing fitted. Flow only (isothermal, incompressible simpleFoam): the split is a question of the flow, and the
// solver's heat transfer follows from its channel velocity.
//
// The domain: the duct from upstream of the sink to far behind it, the floor at the base's top (the base sits below
// it, as in Butterbaugh & Kang's and Hossain's tunnels), the side and top walls at the clearances. Half of it across
// the width, with a symmetry plane on the centreline: the fins are placed as the solver places them (the design's
// layout: an even pitch with half gaps at the edges, or flush with the edges), symmetric about the middle. One blockMesh
// box, multi-graded so that a cell face lies on every fin face, the base's edge, the fin tips and the sink's ends (fine
// at each wall); then topoSet and subsetMesh cut the fins out, their faces becoming the patch fins. All hex, no
// snapping.
//
// Turbulence: k-ω SST, steady. The channels between the fins run laminar (Re_Dh a few hundred to ~1500) but the
// bypass and the wake behind a 50 mm block at 1–4 m/s do not (Re_H 3000–15 000); SST damps itself out in the channels.
// Walls no-slip with Spalding's law for ν_t (valid at any y+), the inlet uniform at the duct velocity with 1%
// intensity (a wind tunnel's), the outlet at fixed pressure. The run stops when its answers have settled (the floor
// taps' pressure drop and the middle channel's velocity, ductSettle in ductFields.js: typically 200–300 iterations),
// when the residuals fall below their targets, or at 1200 iterations. Residuals alone stopped identical cases anywhere
// from 430 to 720 iterations, and some cases (an enclosed sink at low speed) keep a residual floor near 1e-4 from the
// fins' small trailing-edge wakes while their answers wobble by ±0.2% about a steady mean; so the pressure drop is read
// as the mean over the last 200.
//
// Offset strip fins: the box's lines fall on both rows' fin faces and on every row's ends, and each strip is cut out
// as its own box; the rows sit symmetric about the centreline as the plates do (odd rows half a pitch across, their
// last strip dropped where it would hang off the base), so the half domain holds.
//
// tune.heat: a passive temperature carried with the flow (scalarTransport, the laminar and turbulent diffusivities
// ν/Pr + ν_t/Pr_t), the fins and the base's top between them held at 1, the inlet air at 0, every other wall
// adiabatic: the sink's conductance to the air with ideal (isothermal) fins, ρc_p∫φT over the outlet, to set beside the
// solver's for a sink of infinite conductivity. Open against shrouded, it says whether an open sink sheds heat as the
// solver's channel correlations say at the velocity the split gives (docs/bypass.md).
//
// ductCase(design, mesh, tune) → { files, meta }; the run is server/cfd/run.js (solver simpleFoam), the reading
// server/cfd/ductFields.js.
import { props } from '../../src/engine/thermal/properties.js';
import { dict, head } from './common.js';
import { finPitch } from '../../src/lib/thermal/design.js';

export const DUCT_MESHES = {
  // cells per section: gap halves, fin, edge half-gap, the sink's halves along the flow, upstream, downstream, the
  // fin height's halves; clearances by length (mm per cell at their widest)
  base: { gapHalf: 4, fin: 2, edge: 3, sinkHalf: 14, up: 16, down: 44, finHalf: 14, side: 1.5, tip: 2.5 },
  fine: { gapHalf: 6, fin: 3, edge: 4, sinkHalf: 21, up: 22, down: 64, finHalf: 21, side: 1.0, tip: 1.7 },
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// One axis of the box: sections [{ len, n, ratio }] (ratio: last cell over first) → the total cells, the multi-grading
// entry, and the section ends (mm, from the axis's start).
function axis(sections, start = 0) {
  const L = sections.reduce((a, s) => a + s.len, 0), N = sections.reduce((a, s) => a + s.n, 0);
  const ends = [start];
  for (const s of sections) ends.push(ends[ends.length - 1] + s.len);
  const grading = `(${sections.map((s) => `(${(s.len / L).toPrecision(15)} ${(s.n / N).toPrecision(15)} ${s.ratio})`).join(' ')})`;
  return { L, N, grading, ends, start };
}

// The fins in the half domain (y ≥ 0 from the centreline): [y0, y1] mm, in order. layout 'pitch' (the solver's: pitch
// W/N, half gaps at the base's edges) or 'edge' (the outer fins flush with the base's edges, N − 1 equal gaps: most
// extrusions, and the sinks Butterbaugh & Kang and Hossain tested).
export function finsAcross(d, layout = 'pitch') {
  const W = d.base.W, N = d.fin.N, t = d.fin.t, out = [];
  for (let n = 0; n < N; n++) {
    const c = layout === 'edge' && N > 1 ? t / 2 + n * ((W - t) / (N - 1)) - W / 2 : (n + 0.5) * (W / N) - W / 2;
    if (c + t / 2 > 1e-9) out.push([Math.max(0, c - t / 2), c + t / 2]);
  }
  return out;
}

// Offset strips in the half domain: the even rows' fins and the odd rows' (half a pitch across), [y0, y1] mm each,
// as finsAcross; and the rows along the sink.
export function stripsAcross(d, layout = 'pitch') {
  const W = d.base.W, t = d.fin.t, { pitch: p, first } = finPitch({ ...d, fin: { ...d.fin, layout } });
  // the fins' centres across the base (lib/thermal/geometry stripSegments: an odd row's last dropped where it would
  // hang off the base), then those reaching into the half from the centreline
  const half = (cs) => cs.filter((c) => c + t / 2 <= W + 1e-9).map((c) => c - W / 2).filter((c) => c + t / 2 > 1e-9).map((c) => [Math.max(0, c - t / 2), c + t / 2]);
  const even = Array.from({ length: d.fin.N }, (_, i) => first + i * p), rows = Math.max(1, Math.round(d.base.L / d.fin.Ls));
  return { even: half(even), odd: half(even.map((c) => c + p / 2)), rows, len: d.base.L / rows };
}

export function ductCase(d, which = 'base', tune = {}) {
  if (d.fin.type !== 'plate' && d.fin.type !== 'strip') throw new Error('The duct case is for plate and offset strip fins.');
  const M = DUCT_MESHES[which], L = d.base.L, W = d.base.W, H = d.fin.H, c = d.coolant;
  const side = c.duct === 'open' ? Math.max(0, c.side) : 0, tip = c.duct === 'open' ? Math.max(0, c.tip) : 0;
  // the duct velocity: as set, or the volume set (CFM) over the whole duct
  const Wd = W / 2 + side, Hd = H + tip, V = c.spec === 'velocity' ? c.U : c.spec === 'flow' ? (c.Q * 4.719474e-4) / (2 * Wd * Hd * 1e-6) : NaN;
  if (!(V > 0)) throw new Error('Set the flow by velocity or volume for the duct case.');
  const Lu = Math.round(1.5 * Math.max(L, H)), Ld = Math.round(5 * Math.max(L, Hd));

  // across: the fins and gaps from the centreline out, then the base's edge, then the side clearance; strips: both
  // rows' fins (fins: the row at mid-length's, for the flow there and the side view)
  const layout = tune.layout ?? d.fin.layout ?? 'pitch', strip = d.fin.type === 'strip', sr = strip ? stripsAcross(d, layout) : null;
  const rowFins = (r) => (r % 2 ? sr.odd : sr.even), midRow = strip ? Math.min(sr.rows - 1, Math.floor(sr.rows / 2)) : 0;
  const fins = strip ? rowFins(midRow) : finsAcross(d, layout), faces = strip ? [...sr.even, ...sr.odd].sort((a, b) => a[0] - b[0]) : fins, ys = [];
  let y = 0;
  const gap = (a, b, toA, toB) => {
    // a gap between y = a and b: graded to the walls named (toA: a is a wall, toB: b is a wall)
    const len = b - a;
    if (len < 1e-9) return;
    if (toA && toB) { ys.push({ len: len / 2, n: M.gapHalf, ratio: 2.5 }, { len: len / 2, n: M.gapHalf, ratio: 0.4 }); return; }
    ys.push({ len, n: M.gapHalf, ratio: toA ? 2.5 : 0.4 });
  };
  for (const [y0, y1] of faces) {
    if (y0 > y + 1e-9) gap(y, y0, y > 0, true);
    ys.push({ len: y1 - y0, n: y0 < 1e-9 ? Math.max(1, Math.round(M.fin / 2)) : M.fin, ratio: 1 });
    y = y1;
  }
  // the half gap over the base's edge, then the clearance beside it (or the duct wall at the edge)
  if (side > 1e-6) {
    if (W / 2 > y + 1e-9) ys.push({ len: W / 2 - y, n: M.edge, ratio: 2 });
    ys.push({ len: side, n: clamp(Math.round(side / M.side), 4, 60), ratio: 8 });
  } else if (W / 2 > y + 1e-9) gap(y, W / 2, true, true);
  const ay = axis(ys);

  // up: the fin height, fine at the floor and at the tips; then the clearance over them
  const zs = [{ len: H / 2, n: M.finHalf, ratio: 4 }, { len: H / 2, n: M.finHalf, ratio: 0.25 }];
  if (tip > 1e-6) zs.push({ len: tip, n: clamp(Math.round(tip / M.tip), 4, 60), ratio: 10 });
  const az = axis(zs);

  // along: upstream (fine at the leading edge), the sink (fine at both ends; strips: each row fine at its leading edge,
  // where the boundary layer starts again), the wake (fine at the trailing edge)
  const sink = strip
    ? Array.from({ length: sr.rows }, () => ({ len: sr.len, n: Math.max(16, Math.round((8 * M.sinkHalf) / sr.rows)), ratio: 3 }))
    : [{ len: L / 2, n: M.sinkHalf, ratio: 3 }, { len: L / 2, n: M.sinkHalf, ratio: 1 / 3 }];
  const xs = [{ len: Lu, n: M.up, ratio: 0.12 }, ...sink, { len: Ld, n: M.down, ratio: 15 }], ax = axis(xs, -Lu);
  // the solid boxes, [x0, x1, y0, y1] mm: a fin the sink's length, or a strip its row's
  const boxes = strip
    ? Array.from({ length: sr.rows }, (_, r) => rowFins(r).map(([a, b]) => [r * sr.len, (r + 1) * sr.len, a, b])).flat()
    : fins.map(([a, b]) => [0, L, a, b]);
  const sideY = faces.length > 1 ? (faces[0][1] + faces[1][0]) / 2 : faces.length ? (faces[0][1] + W / 2) / 2 : W / 4;

  const x0 = -Lu, x1 = L + Ld;
  const P = (x, yy, z) => `(${x} ${yy} ${z})`;
  const verts = [P(x0, 0, 0), P(x1, 0, 0), P(x1, Wd, 0), P(x0, Wd, 0), P(x0, 0, Hd), P(x1, 0, Hd), P(x1, Wd, Hd), P(x0, Wd, Hd)];
  const blockMeshDict = dict('blockMeshDict', `convertToMeters 0.001;

vertices
(
${verts.map((v) => `    ${v}`).join('\n')}
);

blocks
(
    hex (0 1 2 3 4 5 6 7) (${ax.N} ${ay.N} ${az.N}) simpleGrading (${ax.grading} ${ay.grading} ${az.grading})
);

boundary
(
    inlet { type patch; faces ((0 4 7 3)); }
    outlet { type patch; faces ((1 2 6 5)); }
    floor { type wall; faces ((0 3 2 1)); }
    top { type wall; faces ((4 5 6 7)); }
    side { type wall; faces ((3 7 6 2)); }
    centre { type symmetryPlane; faces ((0 1 5 4)); }
    fins { type wall; faces (); }
);
`, 'system');

  // the fins, cut out: every cell whose centre lies inside one (metres)
  const box = ([xa, xb, a, b]) => `(${xa * 1e-3} ${(a - (a < 1e-9 ? 1 : 0)) * 1e-3} ${-1e-3}) (${xb * 1e-3} ${b * 1e-3} ${(H + (tip > 1e-6 ? 0 : 1)) * 1e-3})`;
  const topoSetDict = dict('topoSetDict', `actions
(
    { name fluid; type cellSet; action new; source boxToCell; box (-1e3 -1e3 -1e3) (1e3 1e3 1e3); }
    { name fluid; type cellSet; action subtract; source boxToCell; boxes (${boxes.map(box).join(' ')}); }
);
`, 'system');

  const pr = props('air', c.Tin), nu = pr.mu / pr.rho, procs = tune.procs ?? 4, heat = !!tune.heat;
  const k0 = 1.5 * (0.01 * V) ** 2, w0 = Math.sqrt(k0) / (0.09 ** 0.25 * 0.005);
  // the floor taps 5 mm before and after the sink (Butterbaugh & Kang's, Hossain's), just off the floor on the
  // centreline; and the middle channel at mid-length, to watch the run settle
  const tapZ = 0.1e-3, tapY = 0.05e-3, midY = sideY;
  const files = {
    'system/blockMeshDict': blockMeshDict,
    'system/topoSetDict': topoSetDict,
    'system/controlDict': dict('controlDict', `application simpleFoam;
startFrom startTime;
startTime 0;
stopAt endTime;
endTime ${tune.endTime ?? 1200};
deltaT 1;
writeControl timeStep;
writeInterval ${tune.endTime ?? 1200};
purgeWrite 1;
writeFormat binary;
writePrecision 8;
timeFormat general;
runTimeModifiable false;

functions
{
    taps { type probes; libs (sampling); fields (p U); writeControl timeStep; writeInterval 10; log false;
        probeLocations ( (${-5e-3} ${tapY} ${tapZ}) (${(L + 5) * 1e-3} ${tapY} ${tapZ}) (${L * 0.5e-3} ${midY * 1e-3} ${H * 0.5e-3}) ); }
    // the sink's drag (pressure and friction on the fins' faces; the floor between them, ~2% of the wetted area, left
    // out): over the duct's area, the static drop once the streams have mixed, the solver's Δp (what a fan sees)
    sinkForce { type forces; libs (forces); patches (fins); rho rhoInf; rhoInf ${pr.rho.toFixed(5)}; CofR (0 0 0); writeControl timeStep; writeInterval 10; log false; }
${heat ? `    heat { type scalarTransport; libs (solverFunctionObjects); field T; alphaD ${(1 / pr.Pr).toFixed(5)}; alphaDt ${(1 / 0.85).toFixed(5)}; nCorr 1; bounded01 true; writeControl writeTime; }
    heatOut { type surfaceFieldValue; libs (fieldFunctionObjects); regionType patch; name outlet; operation weightedSum; weightField phi; fields (T); writeFields false; writeControl timeStep; writeInterval 10; log false; }
` : ''}    // the runner's stop once the taps and the channel velocity have settled (server/cfd/run.js settledAt)
    settled { type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow; }
}
`, 'system'),
    'system/fvSchemes': dict('fvSchemes', `ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; grad(U) cellLimited Gauss linear 1; }
divSchemes
{
    default none;
    div(phi,U) bounded Gauss linearUpwind grad(U);
    div(phi,k) bounded Gauss upwind;
    div(phi,omega) bounded Gauss upwind;
    div(phi,T) bounded Gauss linearUpwind grad(T);
    div((nuEff*dev2(T(grad(U))))) Gauss linear;
}
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
wallDist { method meshWave; }
`, 'system'),
    'system/fvSolution': dict('fvSolution', `solvers
{
    p { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.05; }
    "(U|k|omega|T)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0.1; }
}
SIMPLE
{
    consistent yes;
    nNonOrthogonalCorrectors 0;
    residualControl { p ${tune.residual?.p ?? 2e-4}; U ${tune.residual?.U ?? 2e-5}; "(k|omega)" ${tune.residual?.k ?? 5e-5}; }
}
relaxationFactors { equations { U 0.9; ".*" 0.7; } }
`, 'system'),
    'system/decomposeParDict': dict('decomposeParDict', `numberOfSubdomains ${procs};\nmethod scotch;\n`, 'system'),
    'constant/transportProperties': dict('transportProperties', `transportModel Newtonian;\nnu ${nu.toExponential(6)};\n`, 'constant'),
    // tune.model: 'kOmegaSST' (the default) or 'laminar' (a check on what the model does inside the laminar channels)
    'constant/turbulenceProperties': dict('turbulenceProperties', (tune.model ?? 'kOmegaSST') === 'laminar' ? 'simulationType laminar;\n' : `simulationType RAS;\nRAS { RASModel ${tune.model ?? 'kOmegaSST'}; turbulence on; printCoeffs off; }\n`, 'constant'),
    '0.orig/U': head('volVectorField', 'U', '0') + `dimensions [0 1 -1 0 0 0 0];
internalField uniform (${V} 0 0);
boundaryField
{
    inlet { type fixedValue; value uniform (${V} 0 0); }
    outlet { type inletOutlet; inletValue uniform (0 0 0); value uniform (${V} 0 0); }
    "(floor|top|side|fins|baseTop)" { type noSlip; }
    centre { type symmetryPlane; }
}
`,
    '0.orig/p': head('volScalarField', 'p', '0') + `dimensions [0 2 -2 0 0 0 0];
internalField uniform 0;
boundaryField
{
    inlet { type zeroGradient; }
    outlet { type fixedValue; value uniform 0; }
    "(floor|top|side|fins|baseTop)" { type zeroGradient; }
    centre { type symmetryPlane; }
}
`,
    '0.orig/k': head('volScalarField', 'k', '0') + `dimensions [0 2 -2 0 0 0 0];
internalField uniform ${k0.toExponential(4)};
boundaryField
{
    inlet { type turbulentIntensityKineticEnergyInlet; intensity 0.01; value uniform ${k0.toExponential(4)}; }
    outlet { type inletOutlet; inletValue uniform ${k0.toExponential(4)}; value uniform ${k0.toExponential(4)}; }
    "(floor|top|side|fins|baseTop)" { type kqRWallFunction; value uniform ${k0.toExponential(4)}; }
    centre { type symmetryPlane; }
}
`,
    '0.orig/omega': head('volScalarField', 'omega', '0') + `dimensions [0 0 -1 0 0 0 0];
internalField uniform ${w0.toExponential(4)};
boundaryField
{
    inlet { type turbulentMixingLengthFrequencyInlet; mixingLength 0.005; k k; value uniform ${w0.toExponential(4)}; }
    outlet { type inletOutlet; inletValue uniform ${w0.toExponential(4)}; value uniform ${w0.toExponential(4)}; }
    "(floor|top|side|fins|baseTop)" { type omegaWallFunction; value uniform ${w0.toExponential(4)}; }
    centre { type symmetryPlane; }
}
`,
    '0.orig/nut': head('volScalarField', 'nut', '0') + `dimensions [0 2 -1 0 0 0 0];
internalField uniform 0;
boundaryField
{
    inlet { type calculated; value uniform 0; }
    outlet { type calculated; value uniform 0; }
    "(floor|top|side|fins|baseTop)" { type nutUSpaldingWallFunction; value uniform 0; }
    centre { type symmetryPlane; }
}
`,
    ...(heat ? {
      // the floor under the sink between the fins (the fins' own footprint went with their cells): the base's top
      'system/topoSetDict.base': dict('topoSetDict', `actions
(
    { name baseTop; type faceSet; action new; source patchToFace; patch floor; }
    { name baseTop; type faceSet; action subset; source boxToFace; box (-1e-6 -1e-6 -1e-6) (${(L * 1e-3 + 1e-6).toExponential(6)} ${(W * 0.5e-3 + 1e-6).toExponential(6)} 1e-6); }
);
`, 'system'),
      'system/createPatchDict': dict('createPatchDict', `pointSync false;
patches
(
    { name baseTop; patchInfo { type wall; } constructFrom set; set baseTop; }
);
`, 'system'),
      '0.orig/T': head('volScalarField', 'T', '0') + `dimensions [0 0 0 1 0 0 0];
internalField uniform 0;
boundaryField
{
    inlet { type fixedValue; value uniform 0; }
    outlet { type inletOutlet; inletValue uniform 0; value uniform 0; }
    "(fins|baseTop)" { type fixedValue; value uniform 1; }
    "(floor|top|side)" { type zeroGradient; }
    centre { type symmetryPlane; }
}
`,
    } : {}),
    Allrun: `#!/bin/bash
# the box → the fins cut out → fields → decompose → solve in parallel → reconstruct → cell centres
set -e
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 processor* postProcessing log.* [1-9]* SETTLED
runApplication blockMesh
runApplication topoSet
runApplication subsetMesh fluid -patch fins -overwrite
${heat ? `runApplication -s base topoSet -dict system/topoSetDict.base
runApplication createPatch -overwrite
` : ''}mkdir -p 0 && cp -r 0.orig/* 0/
${procs > 1 ? `runApplication decomposePar
mpirun -np ${procs} simpleFoam -parallel > log.simpleFoam 2>&1
runApplication reconstructPar -latestTime` : 'simpleFoam > log.simpleFoam 2>&1'}
runApplication postProcess -latestTime -func writeCellCentres || true
echo done > DONE
`,
  };
  const within = (secs, ends, a, b) => secs.reduce((n, sec, i) => n + (ends[i] >= a - 1e-9 && ends[i + 1] <= b + 1e-9 ? sec.n : 0), 0);
  const cellsBox = ax.N * ay.N * az.N, finCells = boxes.reduce((n, [xa, xb, a, b]) => n + within(xs, ax.ends, xa, xb) * within(ys, ay.ends, a, b), 0) * (2 * M.finHalf);
  const meta = {
    mesh: which, cells: cellsBox - finCells, V, rho: pr.rho, cp: pr.cp, nu, heat, L, W, H, side, tip, Wd, Hd, Lu, Ld, fins, sideY, ...(strip ? { strips: boxes } : {}),
    // the domain's start on each axis (mm), for laying the cells on their grid
    start: [x0, 0, 0], end: [x1, Wd, Hd], taps: [-5, L + 5],
  };
  return { files, meta };
}
