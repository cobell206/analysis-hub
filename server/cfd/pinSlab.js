// A slice through the middle of the pin bank for quick fluid-only mesh comparisons. The pin walls are isothermal
// and the faces across the depth are symmetry planes, so neither the base nor the shroud enters the heat balance.
import { isPin } from '../../src/lib/thermal/design.js';
import { PIN_MESHES } from './channel.js';
import { caseFiles, coolant, dict, K0, onPatch } from './common.js';
import { pinsStl } from './generalPins.js';
import { blockMeshDict, halfPinCell, sheet } from './pinMesh.js';

const metres = (v) => v * 1e-3;
const mm = (v) => metres(v).toFixed(9);
const app = 'chtMultiRegionSimpleFoam';
const patchTypes = { inlet: 'patch', outlet: 'patch', symFin: 'symmetryPlane', symGap: 'symmetryPlane',
  symZmin: 'symmetryPlane', symZmax: 'symmetryPlane', pins: 'wall' };
const boundary = (faces) => Object.entries(faces).map(([name, fs]) =>
  `    ${name} { type ${patchTypes[name]}; faces (${fs.join(' ')}); }`).join('\n');

function slabCell(d, depth) {
  const { L, W, t } = d.base, { H, D, nx, ny, type } = d.fin, a = L / nx / 2, b = W / ny / 2, R = D / 2;
  if (!isPin(type)) throw new Error('The slab case is for pin fins.');
  if (R > Math.min(a, b) - 0.1) throw new Error('The pins are too close for the CFD cell.');
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') throw new Error('Set the flow by velocity or volume.');
  if (!(Number.isFinite(depth) && depth > 0 && depth < H)) throw new Error('Use a slab thinner than the pin height.');
  const mid = t + H / 2, { Q } = coolant(d);
  return { L, a, b, R, nx, depth, z0: mid - depth / 2, z1: mid + depth / 2, Uch: Q / (metres(W) * metres(H)) };
}

function slabFiles(d, cell, tune, meshSteps = '') {
  const { schemes = {}, endTime = 2000, solveSeconds = 175, caseSeconds = 235 } = tune;
  const { grad, divU, divH, nonOrtho } = schemes;
  if (![endTime, solveSeconds, caseSeconds].every((n) => Number.isInteger(n) && n > 0)) {
    throw new Error('Use positive integers for endTime, solveSeconds and caseSeconds.');
  }
  if (nonOrtho !== undefined && !(Number.isInteger(nonOrtho) && nonOrtho >= 0)) {
    throw new Error('Use a non-negative integer for nonOrtho.');
  }
  if (![grad, divU, divH].every((s) => s === undefined || (typeof s === 'string' && s.trim() && !/[;{}\r\n]/.test(s)))) {
    throw new Error('Set grad, divU and divH to OpenFOAM scheme entries.');
  }
  const monitor = (...args) => onPatch(...args).replace('log false;', 'log false; writePrecision 11;');
  const monitors = [
    monitor('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    monitor('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    monitor('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    `    pinForces
    {
        type forces; libs (forces); region fluid; patches (pins); pRef 1e5; CofR (0 0 0);
        executeControl timeStep; executeInterval 10; writeControl timeStep; writeInterval 10;
        writePrecision 11; log false;
    }`,
    '    settled { type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow; }',
  ];
  const files = caseFiles({ d, Uch: cell.Uch, heater: { patch: 'bottom', mode: 'flux', value: 0 }, monitors, endTime,
    tune: { rans: { length: d.fin.D }, ...tune, procs: 1 } });
  for (const name of Object.keys(files)) if (name.includes('/solid/')) delete files[name];
  files['constant/regionProperties'] = dict('regionProperties', 'regions (fluid (fluid) solid ());\n', 'constant');
  files['0.regions/fluid/T'] = files['0.regions/fluid/T'].replace(/^ {4}"fluid_to_\.\*".*$/m,
    `    pins { type fixedValue; value uniform ${(d.coolant.Tin + K0 + 20).toFixed(3)}; }`);
  let fvSchemes = files['system/fluid/fvSchemes'];
  if (grad !== undefined) fvSchemes = fvSchemes.replace(/(gradSchemes \{ default )[^;]+/, (_, p) => p + grad);
  if (divU !== undefined) fvSchemes = fvSchemes.replace(/(div\(phi,U\) )[^;]+/, (_, p) => p + divU);
  if (divH !== undefined) fvSchemes = fvSchemes.replace(/(div\(phi,h\) )[^;]+/, (_, p) => p + divH);
  files['system/fluid/fvSchemes'] = fvSchemes;
  if (nonOrtho !== undefined) files['system/fluid/fvSolution'] = files['system/fluid/fvSolution']
    .replace('nNonOrthogonalCorrectors 0;', `nNonOrthogonalCorrectors ${nonOrtho};`);
  files.Allrun = `#!/bin/bash
# Mesh in the default region, then give the mesh and initial fields to the single fluid region.
set -e
cd "\${0%/*}"
if [[ $# == 0 ]]; then
    timeout -k 2s ${caseSeconds}s ./Allrun bounded || {
        status=$?
        if [[ ! -s TIME_LIMIT && ( $status == 124 || $status == 137 ) ]]; then echo case > TIME_LIMIT; fi
        exit "$status"
    }
    exit
fi
. "\${WM_PROJECT_DIR:?}/bin/tools/RunFunctions"
rm -rf 0 postProcessing log.* [1-9]* SETTLED DONE TIME_LIMIT constant/polyMesh constant/fluid/polyMesh
runApplication blockMesh
${meshSteps}mkdir -p constant/fluid 0
mv constant/polyMesh constant/fluid/
runApplication checkMesh -region fluid
cp -r 0.regions/fluid 0/
timeout -k 2s ${solveSeconds}s ${app} > log.${app} 2>&1 || {
    status=$?
    if [[ $status == 124 || $status == 137 ]]; then echo solver > TIME_LIMIT; fi
    exit "$status"
}
echo done > DONE
`;
  return { files, meta: { solver: app, depth: metres(cell.depth), Tin: d.coolant.Tin } };
}

export function slabReference(d, n = PIN_MESHES.base, tune = {}) {
  const { a: na, r, rr = PIN_MESHES.base.rr } = n;
  if (![na, r].every((v) => Number.isInteger(v) && v > 0) || !(Number.isFinite(rr) && rr > 0)) {
    throw new Error('Use positive integers for a and r and positive radial grading rr.');
  }
  const cell = slabCell(d, 0.5), { a, b, L, nx, R, z0, z1 } = cell, sh = sheet();
  for (let i = 0; i < nx; i++) halfPinCell(sh, {
    xc: (i + 0.5) * 2 * a, y0: 0, a, b, R, top: d.fin.type === 'pin-staggered' && i % 2 === 1,
    n: { a: na, r, rr, c: PIN_MESHES.base.c },
  });
  const fluid = { ...sh, quads: sh.quads.filter((q) => q.zone === 'fluid') };
  const on = (u, v, at) => Math.abs(u - at) < 1e-6 && Math.abs(v - at) < 1e-6;
  const mesh = blockMeshDict(fluid, [{ z0, z1, n: 1, grading: 1, zone: () => 'fluid' }],
    ({ x0, x1, y0, y1 }) => {
      if (on(x0, x1, 0)) return 'inlet';
      if (on(x0, x1, L)) return 'outlet';
      if (on(y0, y1, 0)) return 'symFin';
      if (on(y0, y1, b)) return 'symGap';
      return 'pins';
    });
  const { zmin, zmax, ...sides } = mesh.faces, { files, meta } = slabFiles(d, cell, tune);
  files['system/blockMeshDict'] = dict('blockMeshDict', `scale ${mesh.scale};
vertices (\n    ${mesh.verts.join('\n    ')}\n);
blocks (\n    ${mesh.blocks.map((b) => b.replace(') fluid (', ') (')).join('\n    ')}\n);
edges (\n    ${mesh.edges.join('\n    ')}\n);
boundary
(
${boundary({ ...sides, symZmin: zmin, symZmax: zmax })}
);
`, 'system');
  return { files, meta: { ...meta, counts: { a: na, r, rr } } };
}

// Same layer sizes, growth and angles as the 3D pin case. The slab has symmetry on both depth faces.
function pinLayers(options) {
  if (options == null || options === false) return null;
  if (typeof options !== 'object' || Array.isArray(options)) throw new Error('Set layers to a JSON object or false.');
  const { n = 5, first = 0.05, ratio = 1.3, featureAngle = 100, nGrow = 0, slipFeatureAngle = 30,
    relative = false, shroud = false } = options;
  if (!Number.isInteger(n) || n < 1 || !Number.isFinite(first) || first <= 0
      || !Number.isFinite(ratio) || ratio < 1 || !Number.isInteger(nGrow) || nGrow < 0
      || ![featureAngle, slipFeatureAngle].every((a) => Number.isFinite(a) && a >= 0 && a <= 180)
      || typeof relative !== 'boolean' || typeof shroud !== 'boolean') {
    throw new Error('Invalid pin layer count, thickness, growth, angle or size mode.');
  }
  return { n, first, ratio, featureAngle, nGrow, slipFeatureAngle, relative, shroud };
}

export function slabGeneral(d, size, tune = {}) {
  if (!(Number.isFinite(size) && size > 0)) throw new Error('Use a positive cube size in mm.');
  const cell = slabCell(d, size), { L, a, b, R, z0, z1 } = cell, level = tune.level ?? 0;
  if (!Number.isInteger(level) || level < 0) throw new Error('Use a non-negative integer refinement level.');
  const near = tune.near ?? 2 * size / 2 ** level, layers = pinLayers(tune.layers);
  if (!Number.isFinite(near) || near < 0) throw new Error('Use a non-negative near distance in mm.');
  const n = [L, b].map((len) => Math.max(1, Math.round(len / size)));
  const bands = near ? Array.from({ length: level }, (_, i) => `(${mm(near * 4 ** i)} ${level - i})`).join(' ') : '';
  const first = layers?.relative ? layers.first : metres(layers?.first ?? 0);
  const layerControls = layers ? `relativeSizes ${layers.relative};
    layers { pins { nSurfaceLayers ${layers.n}; } }
    firstLayerThickness ${first}; expansionRatio ${layers.ratio}; minThickness ${first / 2};
    featureAngle ${layers.featureAngle}; nGrow ${layers.nGrow}; slipFeatureAngle ${layers.slipFeatureAngle};`
    : `relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1;
    featureAngle 60; nGrow 0;`;
  const { files, meta } = slabFiles(d, cell, tune, `runApplication surfaceFeatureExtract
runApplication snappyHexMesh -overwrite
`);
  files['system/blockMeshDict'] = dict('blockMeshDict', `scale 0.001;
vertices
(
    (0 0 ${z0}) (${L} 0 ${z0}) (${L} ${b} ${z0}) (0 ${b} ${z0})
    (0 0 ${z1}) (${L} 0 ${z1}) (${L} ${b} ${z1}) (0 ${b} ${z1})
);
blocks (hex (0 1 2 3 4 5 6 7) (${n.join(' ')} 1) simpleGrading (1 1 1));
boundary
(
${boundary({ inlet: ['(0 4 7 3)'], outlet: ['(1 2 6 5)'], symFin: ['(0 1 5 4)'], symGap: ['(3 7 6 2)'],
    symZmin: ['(0 3 2 1)'], symZmax: ['(4 5 6 7)'] })}
);
`, 'system');
  files['constant/triSurface/pins.stl'] = pinsStl(d);
  files['system/surfaceFeatureExtractDict'] = dict('surfaceFeatureExtractDict',
    'pins.stl { extractionMethod extractFromSurface; includedAngle 150; writeFeatureEdgeMesh yes; writeObj no; }\n',
    'system');
  files['system/snappyHexMeshDict'] = dict('snappyHexMeshDict', `castellatedMesh true;
snap true;
addLayers ${Boolean(layers)};
geometry { pins.stl { type triSurfaceMesh; name pins; } }
castellatedMeshControls
{
    maxLocalCells 8000000;
    maxGlobalCells 12000000;
    minRefinementCells 10;
    nCellsBetweenLevels 2;
    features ({ file "pins.eMesh"; level ${level}; });
    refinementSurfaces { pins { level (${level} ${level}); patchInfo { type wall; } } }
    resolveFeatureAngle 30;
    refinementRegions { ${bands ? `pins { mode distance; levels (${bands}); }` : ''} }
    locationInMesh (${mm(0.41371 * (a - R))} ${mm(0.31713 * b)} ${mm(z0 + 0.41371 * size)});
    allowFreeStandingZoneFaces false;
}
snapControls
{
    nSmoothPatch 3;
    tolerance ${tune.snapTol ?? 2};
    nSolveIter 50;
    nRelaxIter 5;
    nFeatureSnapIter ${tune.featureIter ?? 10};
    implicitFeatureSnap false;
    explicitFeatureSnap true;
    multiRegionFeatureSnap true;
}
addLayersControls
{
    ${layerControls}
    nRelaxIter 3; nSmoothSurfaceNormals 1; nSmoothNormals 3; nSmoothThickness 10;
    maxFaceThicknessRatio 0.5; maxThicknessToMedialRatio 0.3; minMedialAxisAngle 90;
    nBufferCellsNoExtrude 0; nLayerIter 50;
}
meshQualityControls
{
    #includeEtc "caseDicts/meshQualityDict"
    nSmoothScale 4;
    errorReduction 0.75;
}
mergeTolerance 1e-6;
`, 'system');
  return { files, meta: { ...meta, size, level, near, layers } };
}
