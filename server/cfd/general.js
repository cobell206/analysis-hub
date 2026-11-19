// A spike: the whole-sink case (server/cfd/halfsink.js) again, but meshed as a general tool would have to mesh an
// imported part. The sink is written as an STL surface, the duct is a plain box of cubes that knows nothing of where
// the fins are, and snappyHexMesh cuts the box to the surface. Everything after the mesh (physics, numerics, fields,
// monitors) is the reference's, so a difference in the answer is the mesh's.
//
// The reference's sink fills its duct (the base on the floor, the tips on the shroud, the ends at the inlet and the
// outlet), so the surface is written larger than the duct by `pad` on those sides and the box clips it: a surface
// lying in the box's own boundary is the one thing snappyHexMesh can't snap to.
import { isPin, totalPower } from '../../src/lib/thermal/design.js';
import { finCenters } from '../../src/lib/thermal/geometry.js';
import { caseFiles, coolant, dict, onPatch } from './common.js';
import { ductCase } from './duct.js';

// The sink as one closed surface (ASCII STL, metres): the comb profile across the flow, extruded along it. Every
// edge is shared by exactly two triangles (the caps and the underside are cut at every fin face).
export function sinkStl(d, pad = 5) {
  const L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, t = d.fin.t;
  const x0 = -pad, x1 = L + pad, zb = -pad, zt = tb + H + pad;
  const fins = finCenters(d).map((y) => [y - t / 2, y + t / 2]);
  const Y = [-pad, ...fins.flat(), W + pad];
  const tris = [];
  // a rectangle a→b→c→d, counter-clockwise seen from outside
  const quad = (a, b, c, e) => { tris.push([a, b, c], [a, c, e]); };
  for (let j = 0; j < Y.length - 1; j++) {
    const ya = Y[j], yb = Y[j + 1], fin = j % 2 === 1, top = fin ? zt : tb;
    quad([x0, ya, zb], [x0, yb, zb], [x1, yb, zb], [x1, ya, zb]);       // underside (−z)
    quad([x0, ya, top], [x1, ya, top], [x1, yb, top], [x0, yb, top]);   // base top between fins, or a fin's tip (+z)
    // the ends (∓x): the base's part and, on a fin, the fin's part above it, so that their edges meet the neighbours'
    for (const [za, zc] of fin ? [[zb, tb], [tb, zt]] : [[zb, tb]]) {
      quad([x0, ya, za], [x0, ya, zc], [x0, yb, zc], [x0, yb, za]);
      quad([x1, ya, za], [x1, yb, za], [x1, yb, zc], [x1, ya, zc]);
    }
  }
  quad([x0, Y[0], zb], [x1, Y[0], zb], [x1, Y[0], tb], [x0, Y[0], tb]);               // base side (−y)
  quad([x0, Y.at(-1), zb], [x0, Y.at(-1), tb], [x1, Y.at(-1), tb], [x1, Y.at(-1), zb]); // base side (+y)
  for (const [ya, yb] of fins) {
    quad([x0, ya, tb], [x1, ya, tb], [x1, ya, zt], [x0, ya, zt]);       // a fin's −y face
    quad([x0, yb, tb], [x0, yb, zt], [x1, yb, zt], [x1, yb, tb]);       // its +y face
  }
  const m = (v) => v.map((c) => (c * 1e-3).toExponential(6)).join(' ');
  const normal = ([a, b, c]) => {
    const u = b.map((q, i) => q - a[i]), v = c.map((q, i) => q - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], s = Math.hypot(...n);
    return n.map((q) => (q / s).toFixed(6)).join(' ');
  };
  return `solid sink\n${tris.map((f) => ` facet normal ${normal(f)}\n  outer loop\n${f.map((v) => `   vertex ${m(v)}`).join('\n')}\n  endloop\n endfacet`).join('\n')}\nendsolid sink\n`;
}

// generalSinkCase(d, size, tune) → { files, meta }. size: the cubes' edge (mm), the same everywhere.
export function generalSinkCase(d, size = 1, tune = {}) {
  if (isPin(d.fin.type) || d.fin.type !== 'plate') throw new Error('The spike is for plate fins.');
  const L = d.base.L, W = d.base.W, tb = d.base.t, H = d.fin.H, t = d.fin.t, N = d.fin.N;
  const half = N % 2 === 0 && d.sources.every((q) => Math.abs(q.y - W / 2) < 1e-6);
  const Ymax = half ? W / 2 : W, Z = tb + H;
  const n = [L, Ymax, Z].map((len) => Math.max(1, Math.round(len / size)));
  const srcs = d.sources.map((q) => ({ x0: q.x - q.l / 2, x1: q.x + q.l / 2, y0: Math.max(0, q.y - q.w / 2), y1: Math.min(Ymax, q.y + q.w / 2), P: q.P * (half ? 0.5 : 1) }));
  const mm = (v) => (v * 1e-3).toFixed(7);

  const blockMeshDict = dict('blockMeshDict', `scale 0.001;
vertices ((0 0 0) (${L} 0 0) (${L} ${Ymax} 0) (0 ${Ymax} 0) (0 0 ${Z}) (${L} 0 ${Z}) (${L} ${Ymax} ${Z}) (0 ${Ymax} ${Z}));
blocks (hex (0 1 2 3 4 5 6 7) (${n.join(' ')}) simpleGrading (1 1 1));
boundary
(
    inlet { type patch; faces ((0 4 7 3)); }
    outlet { type patch; faces ((1 2 6 5)); }
    floor { type wall; faces ((0 3 2 1)); }
    top { type wall; faces ((4 5 6 7)); }
    side { type wall; faces ((0 1 5 4)); }
    ${half ? 'symMid { type symmetryPlane;' : 'farSide { type wall;'} faces ((3 7 6 2)); }
);
`, 'system');

  // a point in the mesh that is in neither a cell face nor the surface: in the base, off every round number
  const inBase = `(${mm(L * 0.50137)} ${mm(Ymax * 0.31713)} ${mm(tb * 0.41371)})`;
  const snappy = dict('snappyHexMeshDict', `castellatedMesh true;
snap true;
addLayers false;
geometry { sink.stl { type triSurfaceMesh; name sink; } }
castellatedMeshControls
{
    maxLocalCells 8000000;
    maxGlobalCells 12000000;
    minRefinementCells 10;
    nCellsBetweenLevels 2;
    features ({ file "sink.eMesh"; level 0; });
    // the part is a cell zone of its own (conduction is solved in it); its skin stays inside the mesh as faces
    refinementSurfaces { sink { level (0 0); faceZone sinkSkin; cellZone solid; cellZoneInside inside; } }
    resolveFeatureAngle 30;
    refinementRegions {}
    locationInMesh ${inBase};
    allowFreeStandingZoneFaces false;
}
snapControls
{
    nSmoothPatch 3;
    tolerance ${tune.snapTol ?? 2.0};
    nSolveIter 50;
    nRelaxIter 5;
    nFeatureSnapIter ${tune.featureIter ?? 10};
    implicitFeatureSnap ${tune.implicit ? 'true' : 'false'};
    explicitFeatureSnap ${tune.implicit ? 'false' : 'true'};
    multiRegionFeatureSnap true;
}
addLayersControls
{
    relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1; nGrow 0;
    featureAngle 60; nRelaxIter 3; nSmoothSurfaceNormals 1; nSmoothNormals 3; nSmoothThickness 10;
    maxFaceThicknessRatio 0.5; maxThicknessToMedialRatio 0.3; minMedialAxisAngle 90; nBufferCellsNoExtrude 0; nLayerIter 50;
}
meshQualityControls
{
    #includeEtc "caseDicts/meshQualityDict"
    nSmoothScale 4;
    errorReduction 0.75;
}
mergeTolerance 1e-6;
`, 'system');

  const { Q, pr } = coolant(d), Uch = Q / ((W - N * t) * 1e-3 * H * 1e-3), P = srcs.reduce((a, q) => a + q.P, 0);
  const monitors = [
    onPatch('heaterMean', 'solid', 'heater', 'areaAverage', 'T'),
    onPatch('heaterMax', 'solid', 'heater', 'max', 'T'),
    onPatch('baseBottom', 'solid', 'floor', 'areaAverage', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    // the runner's stop once the answers have settled (server/cfd/run.js settledAt)
    '    settled { type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow; }',
  ];
  const shared = caseFiles({ d, Uch, heater: { patch: 'heater', mode: 'power', value: P }, monitors, endTime: tune.endTime ?? 3000, tune });
  const procs = tune.procs ?? 8, app = 'chtMultiRegionSimpleFoam';
  const files = {
    ...shared,
    'system/blockMeshDict': blockMeshDict,
    'system/snappyHexMeshDict': snappy,
    'constant/triSurface/sink.stl': sinkStl(d),
    'system/surfaceFeatureExtractDict': dict('surfaceFeatureExtractDict', 'sink.stl { extractionMethod extractFromSurface; includedAngle 150; writeFeatureEdgeMesh yes; writeObj no; }\n', 'system'),
    // everything that is not the part is the fluid
    'system/topoSetDict': dict('topoSetDict', `actions
(
    { name fluidCells; type cellSet; action new; source zoneToCell; zones (solid); }
    { name fluidCells; type cellSet; action invert; }
    { name fluid; type cellZoneSet; action new; source setToCellZone; set fluidCells; }
);
`, 'system'),
    // the heat source: the floor's faces under the part whose centres are in its footprint
    'system/solid/topoSetDict': dict('topoSetDict', `actions
(
    { name heaterFaces; type faceSet; action new; source boxToFace; boxes (${srcs.map((q) => `(${mm(q.x0)} ${mm(q.y0)} -1e-4) (${mm(q.x1)} ${mm(q.y1)} 1e-4)`).join(' ')}); }
    { name heaterFaces; type faceSet; action subset; source patchToFace; patch floor; }
);
`, 'system/solid'),
    'system/solid/createPatchDict': dict('createPatchDict', 'pointSync false;\npatches ({ name heater; patchInfo { type wall; } constructFrom set; set heaterFaces; });\n', 'system/solid'),
    Allrun: `#!/bin/bash
# a box of cubes → cut to the part's surface (snappyHexMesh) → fluid = all that is not the part → split → the heat
# source's patch → fields → decompose → solve → reconstruct
set -e
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 processor* postProcessing log.* [1-9]* SETTLED constant/polyMesh constant/fluid/polyMesh constant/solid/polyMesh
runApplication blockMesh
runApplication surfaceCheck constant/triSurface/sink.stl
runApplication surfaceFeatureExtract
SECONDS=0
runApplication snappyHexMesh -overwrite
echo "$SECONDS" > MESH_SECONDS
runApplication checkMesh
runApplication topoSet
runApplication splitMeshRegions -cellZonesOnly -overwrite
runApplication -s solid topoSet -region solid
runApplication -s solid createPatch -region solid -overwrite
runApplication -s fluid checkMesh -region fluid
runApplication -s solidRegion checkMesh -region solid
mkdir -p 0 && cp -r 0.regions/* 0/
${procs > 1 ? `runApplication decomposePar -allRegions
mpirun -np ${procs} ${app} -parallel > log.${app} 2>&1
runApplication reconstructPar -allRegions -latestTime` : `${app} > log.${app} 2>&1`}
echo done > DONE
`,
  };
  return { files, meta: { size, cells: n[0] * n[1] * n[2], half, Uch, P, Ptotal: totalPower(d), Tin: d.coolant.Tin, props: { cp: pr.cp }, sourceArea: srcs.reduce((a, q) => a + (q.x1 - q.x0) * (q.y1 - q.y0), 0) * 1e-6 } };
}

// The settle test for the runner: the hottest point of the source and the pressure at the inlet, by 200-iteration means.
export const generalSettle = {
  window: 200, tol: 5e-4,
  read(dir, readMonitors) {
    const m = readMonitors(dir), find = (re) => Object.entries(m).find(([k]) => re.test(k))?.[1] ?? [];
    const hot = find(/heaterMax/), p = find(/inletP/), Tin = 273.15;
    return hot.map((r, i) => [r[0], r[1] - Tin, (p[i]?.[1] ?? NaN) - 1e5]).filter((r) => Number.isFinite(r[2]));
  },
};

// ---- The second spike: the sink standing free in its duct (server/cfd/duct.js's case: flow only, k-ω SST), its
// fins an STL with real leading edges, tips and sides; the duct a box of cubes `bg` mm on a side, refined `level`
// times at the fins' surface and less with distance from it, as a tool that knows nothing of the part would.

// A closed box per fin (ASCII STL, metres; y from the duct's centreline), reaching `pad` below the floor.
export function finsStl(d, layout = 'pitch', pad = 5) {
  const L = d.base.L, H = d.fin.H, t = d.fin.t, W = d.base.W, N = d.fin.N, tris = [];
  const quad = (a, b, c, e) => { tris.push([a, b, c], [a, c, e]); };
  for (let n = 0; n < N; n++) {
    const c = layout === 'edge' && N > 1 ? t / 2 + n * ((W - t) / (N - 1)) - W / 2 : (n + 0.5) * (W / N) - W / 2;
    const [xa, xb, ya, yb, za, zb] = [0, L, c - t / 2, c + t / 2, -pad, H];
    quad([xa, ya, za], [xa, yb, za], [xb, yb, za], [xb, ya, za]); quad([xa, ya, zb], [xb, ya, zb], [xb, yb, zb], [xa, yb, zb]);
    quad([xa, ya, za], [xa, ya, zb], [xa, yb, zb], [xa, yb, za]); quad([xb, ya, za], [xb, yb, za], [xb, yb, zb], [xb, ya, zb]);
    quad([xa, ya, za], [xb, ya, za], [xb, ya, zb], [xa, ya, zb]); quad([xa, yb, za], [xa, yb, zb], [xb, yb, zb], [xb, yb, za]);
  }
  const m = (v) => v.map((c) => (c * 1e-3).toExponential(6)).join(' ');
  return `solid fins\n${tris.map((f) => ` facet normal 0 0 0\n  outer loop\n${f.map((v) => `   vertex ${m(v)}`).join('\n')}\n  endloop\n endfacet`).join('\n')}\nendsolid fins\n`;
}

// What both duct cases get so that they can be read the same way on any mesh: the mean streamwise velocity of the
// air inside the fins' envelope over the middle fifth of the sink (a cell zone and its volume average).
function withChannelMean(files, L, W, H, meshed) {
  const out = { ...files };
  out['system/topoSetDict.chan'] = dict('topoSetDict', `actions
(
    { name chan; type cellZoneSet; action new; source boxToCell; box (${0.4e-3 * L} -1 0) (${0.6e-3 * L} ${0.5e-3 * W} ${1e-3 * H}); }
);
`, 'system');
  out['system/controlDict'] = out['system/controlDict'].replace('    settled {', '    chanU { type volFieldValue; libs (fieldFunctionObjects); fields (U); operation volAverage; regionType cellZone; name chan; writeFields false; writeControl timeStep; writeInterval 10; log false; }\n    settled {');
  out.Allrun = out.Allrun.replace(meshed, `${meshed}\nrunApplication -s chan topoSet -dict system/topoSetDict.chan`);
  return out;
}

// The reference: the hand-built mesh (server/cfd/duct.js), with the channel mean added.
export function referenceDuctCase(d, which = 'base', tune = {}) {
  const { files, meta } = ductCase(d, which, tune);
  return { files: withChannelMean(files, d.base.L, d.base.W, d.fin.H, 'runApplication subsetMesh fluid -patch fins -overwrite'), meta };
}

// generalDuctCase(d, { bg, level }, tune) → { files, meta }.
export function generalDuctCase(d, { bg = 4, level = 2 } = {}, tune = {}) {
  const ref = ductCase(d, 'base', tune), { meta } = ref, { L, H, Wd, Hd, Lu, Ld } = meta, W = d.base.W;
  const n = [Lu + L + Ld, Wd, Hd].map((len) => Math.max(1, Math.round(len / bg))), mm = (v) => (v * 1e-3).toFixed(7);
  const files = { ...ref.files };
  delete files['system/topoSetDict'];
  files['system/blockMeshDict'] = dict('blockMeshDict', `scale 0.001;
vertices ((${-Lu} 0 0) (${L + Ld} 0 0) (${L + Ld} ${Wd} 0) (${-Lu} ${Wd} 0) (${-Lu} 0 ${Hd}) (${L + Ld} 0 ${Hd}) (${L + Ld} ${Wd} ${Hd}) (${-Lu} ${Wd} ${Hd}));
blocks (hex (0 1 2 3 4 5 6 7) (${n.join(' ')}) simpleGrading (1 1 1));
boundary
(
    inlet { type patch; faces ((0 4 7 3)); }
    outlet { type patch; faces ((1 2 6 5)); }
    floor { type wall; faces ((0 3 2 1)); }
    top { type wall; faces ((4 5 6 7)); }
    side { type wall; faces ((3 7 6 2)); }
    centre { type symmetryPlane; faces ((0 1 5 4)); }
);
`, 'system');
  files['constant/triSurface/fins.stl'] = finsStl(d, tune.layout ?? d.fin.layout ?? 'pitch');
  files['system/surfaceFeatureExtractDict'] = dict('surfaceFeatureExtractDict', 'fins.stl { extractionMethod extractFromSurface; includedAngle 150; writeFeatureEdgeMesh yes; writeObj no; }\n', 'system');
  // finest within half a channel of the surface (so a channel is that fine right across), a level coarser around
  // the sink, another behind it
  const gap = (W - d.fin.N * d.fin.t) / d.fin.N, near = Math.max(gap / 2 + 0.2, 2 * bg / 2 ** level);
  files['system/snappyHexMeshDict'] = dict('snappyHexMeshDict', `castellatedMesh true;
snap true;
addLayers false;
geometry { fins.stl { type triSurfaceMesh; name fins; } }
castellatedMeshControls
{
    maxLocalCells 8000000;
    maxGlobalCells 12000000;
    minRefinementCells 10;
    nCellsBetweenLevels 3;
    features ({ file "fins.eMesh"; level ${level}; });
    refinementSurfaces { fins { level (${level} ${level}); patchInfo { type wall; } } }
    resolveFeatureAngle 30;
    refinementRegions { fins { mode distance; levels ((${mm(near)} ${level}) (${mm(4 * near)} ${Math.max(0, level - 1)}) (${mm(16 * near)} ${Math.max(0, level - 2)})); } }
    locationInMesh (${mm(-Lu * 0.5137)} ${mm(Wd * 0.5137)} ${mm(Hd * 0.4137)});
    allowFreeStandingZoneFaces false;
}
snapControls
{
    nSmoothPatch 3; tolerance 2.0; nSolveIter 50; nRelaxIter 5; nFeatureSnapIter 10;
    implicitFeatureSnap false; explicitFeatureSnap true; multiRegionFeatureSnap false;
}
addLayersControls
{
    relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1; nGrow 0;
    featureAngle 60; nRelaxIter 3; nSmoothSurfaceNormals 1; nSmoothNormals 3; nSmoothThickness 10;
    maxFaceThicknessRatio 0.5; maxThicknessToMedialRatio 0.3; minMedialAxisAngle 90; nBufferCellsNoExtrude 0; nLayerIter 50;
}
meshQualityControls
{
    #includeEtc "caseDicts/meshQualityDict"
    nSmoothScale 4;
    errorReduction 0.75;
}
mergeTolerance 1e-6;
`, 'system');
  const procs = tune.procs ?? 4;
  files.Allrun = `#!/bin/bash
# a box of cubes → refined at and cut to the fins' surface (snappyHexMesh) → fields → decompose → solve → reconstruct
set -e
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 processor* postProcessing log.* [1-9]* SETTLED constant/polyMesh
runApplication blockMesh
runApplication surfaceFeatureExtract
SECONDS=0
runApplication snappyHexMesh -overwrite
echo "$SECONDS" > MESH_SECONDS
runApplication checkMesh
mkdir -p 0 && cp -r 0.orig/* 0/
${procs > 1 ? `runApplication decomposePar
mpirun -np ${procs} simpleFoam -parallel > log.simpleFoam 2>&1
runApplication reconstructPar -latestTime` : 'simpleFoam > log.simpleFoam 2>&1'}
echo done > DONE
`;
  return { files: withChannelMean(files, L, W, H, 'runApplication checkMesh'), meta: { ...meta, bg, level, size: bg / 2 ** level, cells: null } };
}
