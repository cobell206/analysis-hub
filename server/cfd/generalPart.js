// Imports a closed STL into an air duct for conjugate heating or incompressible drag. The duct can clip a
// floor-mounted part or surround a floating one. Mesh checks compare the region volume and wetted wall to the CAD.
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { axesProblem, placement } from '../../src/lib/cfd/placement.js';
import { DEFAULT_DESIGN } from '../../src/lib/thermal/design.js';
import { caseFiles, coolant, dict, head, K0, onPatch } from './common.js';
import { generalSettle } from './general.js';
import { readMonitors } from './run.js';

const metres = (v) => v * 1e-3;
const vector = (v) => `(${v.join(' ')})`;
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];

// Convert the duct's rotation rows to OpenFOAM's axis-angle.
function axisAngle(rows) {
  const [x, y, z] = rows;
  const trace = x[0] + y[1] + z[2];
  let rotationAxis = [z[1] - y[2], x[2] - z[0], y[0] - x[1]];
  if (trace === -1) {
    const k = rows.findIndex((r, i) => r[i] >= 0);
    rotationAxis = rows[k].map((v, i) => v + Number(i === k));
  }
  return { angle: Math.acos((trace - 1) / 2) * 180 / Math.PI, rotationAxis };
}

// Only three vertices are retained at a time. The input is copied as a file and transformed by OpenFOAM.
async function stlTriangles(file, visit) {
  const input = fs.createReadStream(file), lines = createInterface({ input, crlfDelay: Infinity });
  let tri = [], count = 0;
  try {
    for await (const line of lines) {
      const vertex = /^\s*vertex\s+(.+)$/i.exec(line);
      if (!vertex) continue;
      const point = vertex[1].trim().split(/\s+/).map(Number);
      if (point.length !== 3 || !point.every(Number.isFinite)) throw new Error(`Invalid STL vertex in ${file}.`);
      tri.push(point);
      if (tri.length === 3) { visit(tri); tri = []; count++; }
    }
  } finally {
    input.destroy();
  }
  if (!count || tri.length) throw new Error(`Expected complete triangles in ASCII STL ${file}.`);
  return count;
}

function triangleMeasure([a, b, c], k, origin) {
  const n = cross(b.map((v, i) => v - a[i]), c.map((v, i) => v - a[i]));
  // Divergence theorem with the vector field (coordinate - origin) along one axis.
  return [Math.hypot(...n) / 2, n[k] * ((a[k] - origin) + (b[k] - origin) + (c[k] - origin)) / 6];
}

async function stlBounds(file) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let area = 0, signed = 0, origin;
  const triangles = await stlTriangles(file, (tri) => {
    origin ??= tri[0][2];
    for (const p of tri) for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
    const [a, v] = triangleMeasure(tri, 2, origin);
    area += a; signed += v;
  });
  return { lo, hi, triangles, area, volume: Math.abs(signed) };
}

function clip(poly, [k, sign, plane]) {
  const dist = poly.map((p) => sign * (p[k] - plane));
  if (dist.every((v) => v <= 0)) return [];
  if (dist.every((v) => v >= 0)) return poly;
  const clipped = [];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length, a = poly[i], b = poly[j];
    if (dist[i] >= 0) clipped.push(a);
    if (dist[i] * dist[j] < 0) {
      const f = dist[i] / (dist[i] - dist[j]);
      clipped.push(a.map((v, axis) => axis === k ? plane : v + f * (b[axis] - v)));
    }
  }
  return clipped;
}

async function clippedStl(file, cuts) {
  const [k, , plane] = cuts[0];
  let area = 0, signed = 0;
  await stlTriangles(file, (tri) => {
    const clipped = cuts.reduce(clip, tri);
    for (let i = 1; i < clipped.length - 1; i++) {
      const [a, v] = triangleMeasure([clipped[0], clipped[i], clipped[i + 1]], k, plane);
      area += a; signed += v;
    }
  });
  // The floor and symmetry caps contribute no flux to this volume integral or wetted area.
  return { area, volume: Math.abs(signed) };
}

// Mark the union of projected triangles at pixel centres, including any holes in the silhouette.
async function frontalArea(file, y, z, stl, floorCut) {
  const ymin = stl.lo[y], zmin = floorCut?.[1] === 1 ? floorCut[2] : stl.lo[z];
  const zmax = floorCut?.[1] === -1 ? floorCut[2] : stl.hi[z];
  const pixel = Math.max(stl.hi[y] - ymin, zmax - zmin) / 2048;
  const ny = Math.ceil((stl.hi[y] - ymin) / pixel), nz = Math.ceil((zmax - zmin) / pixel);
  const mask = new Uint8Array(ny * nz);
  await stlTriangles(file, (tri) => {
    const poly = (floorCut ? clip(tri, floorCut) : tri).map((p) => [(p[y] - ymin) / pixel, (p[z] - zmin) / pixel]);
    if (poly.length < 3) return;
    const heights = poly.map((p) => p[1]);
    const first = Math.max(0, Math.ceil(Math.min(...heights) - 0.5));
    const end = Math.min(nz, Math.ceil(Math.max(...heights) - 0.5));
    for (let j = first; j < end; j++) {
      const h = j + 0.5;
      let left = Infinity, right = -Infinity;
      for (let i = 0; i < poly.length; i++) {
        const [a, b] = poly[i], [c, d] = poly[(i + 1) % poly.length];
        if ((b > h) === (d > h)) continue;
        const x = a + (h - b) * (c - a) / (d - b);
        left = Math.min(left, x); right = Math.max(right, x);
      }
      const lo = Math.max(0, Math.ceil(left - 0.5)), hi = Math.min(ny, Math.floor(right - 0.5) + 1);
      if (hi > lo) mask.fill(1, j * ny + lo, j * ny + hi);
    }
  });
  return { area: mask.reduce((sum, hit) => sum + hit, 0) * pixel ** 2, areaPixel: pixel };
}

function partLayers(options) {
  if (options === false) return null;
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Set layers to a JSON object or false.');
  }
  // The same first-layer thickness and growth as the general pin cell.
  const { n = 5, first = 0.05, ratio = 1.3, featureAngle = 100, nGrow = 0, slipFeatureAngle = 30,
    relative = false, shroud = false } = options;
  if (!Number.isInteger(n) || n < 1 || !Number.isFinite(first) || first <= 0
      || !Number.isFinite(ratio) || ratio < 1 || !Number.isInteger(nGrow) || nGrow < 0
      || ![featureAngle, slipFeatureAngle].every((a) => Number.isFinite(a) && a >= 0 && a <= 180)
      || typeof relative !== 'boolean' || typeof shroud !== 'boolean') {
    throw new Error('Use positive layers n and first, ratio ≥ 1, non-negative nGrow, angles from 0 to 180 and booleans.');
  }
  return { n, first, ratio, featureAngle, nGrow, slipFeatureAngle, relative, shroud };
}

const areaFunction = (name, region, type, patch) => `    ${name} { type surfaceFieldValue; libs (fieldFunctionObjects);
        ${region ? `region ${region}; ` : ''}regionType ${type}; name ${patch};
        operation none; fields (); writeArea true; writeFields false; log true; }`;

// motorBike's SIMPLEC setup, with Spalding's wall function for meshes at any y+.
function flowFiles(U, pr, slip, monitors, endTime, rans) {
  const field = (name, cls, dim, value, wall, inlet, outlet) => head(cls, name, '0') + `dimensions ${dim};
internalField uniform ${value};
boundaryField
{
    ".*" { ${wall} }
    inlet { ${inlet} }
    outlet { ${outlet} }
    "sym.*" { type symmetryPlane; }${slip.map((patch) => `\n    ${patch} { type symmetry; }`).join('')}
}
`;
  const scalar = (name, dim, value, wall, inlet, outlet) =>
    field(name, 'volScalarField', dim, value, wall, inlet, outlet);
  const fixed = (value) => `type fixedValue; value uniform ${value};`;
  const out = (value, backflow = value) => `type inletOutlet; inletValue uniform ${backflow}; value uniform ${value};`;
  const files = {
    'system/controlDict': dict('controlDict', `application simpleFoam;
startFrom latestTime;
startTime 0;
stopAt endTime;
endTime ${endTime};
deltaT 1;
writeControl timeStep;
writeInterval 500;
purgeWrite 1;
writeFormat binary;
writePrecision 8;
timeFormat general;
runTimeModifiable true;

functions
{
${monitors.join('\n')}
}
`, 'system'),
    'system/fvSchemes': dict('fvSchemes', `ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; grad(U) cellLimited Gauss linear 1; }
divSchemes
{
    default none;
    div(phi,U) bounded Gauss linearUpwindV grad(U);
    div((nuEff*dev2(T(grad(U))))) Gauss linear;${rans ? `
    div(phi,k) bounded Gauss upwind;
    div(phi,omega) bounded Gauss upwind;` : ''}
}
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }${rans ? '\nwallDist { method meshWave; }' : ''}
`, 'system'),
    'system/fvSolution': dict('fvSolution', `solvers
{
    p { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.01; }
    Phi { $p; }
    // Each convergence check costs more than a sweep, so check every third sweep (8% of the run, the same answer).
    ${rans ? '"(U|k|omega)"' : 'U'} { solver smoothSolver; smoother GaussSeidel; tolerance 1e-8; relTol 0.1; nSweeps 3; }
}
SIMPLE { nNonOrthogonalCorrectors 0; consistent yes; }
potentialFlow { nNonOrthogonalCorrectors 10; }
relaxationFactors { equations { U 0.9;${rans ? ' k 0.7; omega 0.7;' : ''} } }
cache { grad(U); grad(p); }
`, 'system'),
    'constant/transportProperties': dict('transportProperties', `transportModel Newtonian;\nnu ${pr.mu / pr.rho};\n`,
      'constant'),
    'constant/turbulenceProperties': dict('turbulenceProperties', rans
      ? 'simulationType RAS;\nRAS { RASModel kOmegaSST; turbulence on; printCoeffs off; }\n'
      : 'simulationType laminar;\n', 'constant'),
    '0.orig/U': field('U', 'volVectorField', '[0 1 -1 0 0 0 0]', `(${U} 0 0)`, 'type noSlip;',
      fixed(`(${U} 0 0)`), out(`(${U} 0 0)`, '(0 0 0)')),
    '0.orig/p': scalar('p', '[0 2 -2 0 0 0 0]', 0, 'type zeroGradient;', 'type zeroGradient;', fixed(0)),
  };
  if (rans) {
    const { length: len = 1, intensity = 0.05 } = rans;
    if (!(Number.isFinite(intensity) && intensity > 0 && intensity <= 1 && Number.isFinite(len) && len > 0)) {
      throw new Error('Use positive RANS length in mm and intensity as a fraction up to 1.');
    }
    const k = 1.5 * (intensity * U) ** 2, omega = Math.sqrt(k) / (0.09 ** 0.25 * metres(len));
    const sst = (name, dim, v, wall) => {
      const value = v.toExponential(4);
      return scalar(name, dim, value, `type ${wall}; value uniform ${value};`, fixed(value), out(value));
    };
    const calculated = 'type calculated; value uniform 0;';
    files['0.orig/k'] = sst('k', '[0 2 -2 0 0 0 0]', k, 'kqRWallFunction');
    files['0.orig/omega'] = sst('omega', '[0 0 -1 0 0 0 0]', omega, 'omegaWallFunction');
    files['0.orig/nut'] = scalar('nut', '[0 2 -1 0 0 0 0]', 0, 'type nutUSpaldingWallFunction; value uniform 0;',
      calculated, calculated);
  }
  return files;
}

// The caller writes files and copies stl.from to stl.to in the case directory before running Allrun.
export async function generalPartCase(stlPath, opts = {}, tune = {}) {
  const { flow = 'x', up = 'z', mount = 'floor', U = 3, W = 10, size = 1, level = 1, meshOnly = false,
    solid = true, walls = 'wall', floor: floorWall = 'wall', half = false, wake, area: areaOverride } = opts;
  const { procs = 1, endTime = 2000, solveSeconds, featureIter = 10 } = tune;
  if (procs !== 1) throw new Error('The CAD case runs in one process.');
  if (!Number.isInteger(endTime) || endTime < 1 || !Number.isInteger(featureIter) || featureIter < 0
      || (solveSeconds !== undefined && (!Number.isInteger(solveSeconds) || solveSeconds < 1))) {
    throw new Error('Use positive integer endTime and solveSeconds, and non-negative integer featureIter.');
  }
  if (!['floor', 'float'].includes(mount)) throw new Error('Use floor or float for mount.');
  if (![walls, floorWall].every((type) => ['wall', 'slip'].includes(type))) {
    throw new Error('Use wall or slip for the sides, top and floor.');
  }
  if (typeof solid !== 'boolean' || typeof half !== 'boolean') throw new Error('Use booleans for solid and half.');
  if (areaOverride !== undefined && !(Number.isFinite(areaOverride) && areaOverride > 0)) {
    throw new Error('Use a positive frontal area in mm².');
  }
  if (!Number.isFinite(U) || U <= 0 || !Number.isFinite(W) || W < 0) {
    throw new Error('Use positive inlet speed U and non-negative heater power W.');
  }
  const edge = typeof size === 'string' ? Number(size) : size;
  const edges = typeof size === 'string' && Number.isNaN(edge) ? size.split('x').map(Number) : [edge, edge, edge];
  if (edges.length !== 3 || !edges.every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error('Use a positive cell size in mm, as one number or dx x dy x dz (e.g. 0.25x0.25x1).');
  }
  if (!Number.isInteger(level) || level < 0) throw new Error('Use a non-negative integer refinement level.');
  const near = opts.near ?? 2 * Math.min(edges[0], edges[1]) / 2 ** level, layers = partLayers(opts.layers ?? {});
  if (!Number.isFinite(near) || near < 0) throw new Error('Use a non-negative near distance in mm.');

  const problem = axesProblem(flow, up);
  if (problem) throw new Error(problem);
  const stl = await stlBounds(stlPath);
  if (!(stl.volume > 0)) throw new Error('The STL must enclose a nonzero volume.');
  const { rows, centre, dimensions, margins, sink, box } = placement(stl,
    { flow, up, mount, margins: opts.margins, sink: opts.sink ?? edges[2] / 2, half, solid });
  const { angle, rotationAxis } = axisAngle(rows), { lo, hi } = box;
  const axes = rows.map((r) => r.findIndex(Boolean));
  const floor = mount === 'floor', height = dimensions[2];
  const n = hi.map((v, i) => Math.max(1, Math.round((v - lo[i]) / edges[i])));
  const [, yAxis, zAxis] = axes, zSign = rows[2][zAxis];
  const floorCut = floor ? [zAxis, zSign, centre[zAxis] + zSign * lo[2]] : null;
  const cuts = [...(floorCut ? [floorCut] : []), ...(half ? [[yAxis, rows[1][yAxis], centre[yAxis]]] : [])];
  const clipped = cuts.length ? await clippedStl(stlPath, cuts) : stl;
  if (!(clipped.volume > 0 && clipped.area > 0)) throw new Error('The floor cut must leave solid inside the duct.');
  const exactSolidVolume = clipped.volume * 1e-9, exactWettedArea = clipped.area * 1e-6;
  const exactFluidVolume = hi.reduce((v, b, i) => v * metres(b - lo[i]), 1) - exactSolidVolume;
  const projection = solid || areaOverride !== undefined ? { area: areaOverride, areaPixel: null }
    : await frontalArea(stlPath, yAxis, zAxis, stl, floorCut);
  if (!solid && !(projection.area > 0)) throw new Error('The STL projection has zero frontal area. Set area in mm².');
  let wakeGeometry = '', wakeRefine = '';
  if (wake !== undefined) {
    if (!wake || typeof wake !== 'object' || Array.isArray(wake)) throw new Error('Set wake to an object.');
    const { length: downstream, level: wakeLevel = Math.max(0, level - 1), grow = height / 4 } = wake;
    if (!Number.isFinite(downstream) || downstream <= 0 || !Number.isInteger(wakeLevel) || wakeLevel < 0
        || !Number.isFinite(grow) || grow < 0) {
      throw new Error('Use a positive wake length, a non-negative integer level and non-negative growth.');
    }
    const min = dimensions.map((d, i) => metres(Math.max(lo[i], -d / 2 - grow)));
    const max = dimensions.map((d, i) => metres(Math.min(hi[i], d / 2 + (i === 0 ? downstream : grow))));
    wakeGeometry = ` wake { type searchableBox; min ${vector(min)}; max ${vector(max)}; }`;
    wakeRefine = `wake { mode inside; levels ((1e15 ${wakeLevel})); } `;
  }
  const bands = near ? Array.from({ length: level }, (_, i) => `(${metres(near * 4 ** i)} ${level - i})`).join(' ') : '';
  // A point in the upstream space, clear of both the part and the background cell faces.
  const inside = [lo[0] + 0.41371 * margins.up, lo[1] + 0.31713 * (hi[1] - lo[1]), lo[2] + 0.51337 * (hi[2] - lo[2])];
  const [xa, ya, za] = lo, [xb, yb, zb] = hi;
  const partPatch = solid ? 'part_slave' : 'part';
  const sideType = walls === 'slip' ? 'symmetry' : 'wall', floorType = floorWall === 'slip' ? 'symmetry' : 'wall';
  const first = layers?.relative ? layers.first : metres(layers?.first ?? 0);
  const controls = layers ? `relativeSizes ${layers.relative};
    layers { ${partPatch} { nSurfaceLayers ${layers.n}; }${layers.shroud && walls === 'wall'
    ? ` top { nSurfaceLayers ${layers.n}; }` : ''} }
    firstLayerThickness ${first}; expansionRatio ${layers.ratio}; minThickness ${first / 2};
    featureAngle ${layers.featureAngle}; nGrow ${layers.nGrow}; slipFeatureAngle ${layers.slipFeatureAngle};`
    : `relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1;
    featureAngle 60; nGrow 0;`;

  const d = { ...DEFAULT_DESIGN, base: { W: yb - ya }, fin: { H: zb - za }, coolant: { ...DEFAULT_DESIGN.coolant, U } };
  const { pr } = coolant(d), solver = solid ? 'chtMultiRegionSimpleFoam' : 'simpleFoam';
  const caseTune = { rans: { length: Math.min(...dimensions) }, ...tune, procs };
  const slip = [walls === 'slip' ? ['top', 'side'] : [], floorWall === 'slip' ? ['floor'] : []].flat();
  const region = solid ? 'fluid' : 'region0';
  const solidMonitor = (name, operation) => `    ${name} { type volFieldValue; libs (fieldFunctionObjects);
        region solid; regionType all; operation ${operation}; fields (T); writeFields false;
        writeControl timeStep; writeInterval 10; log false; }`;
  const monitors = [
    onPatch('inletP', region, 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', region, 'outlet', 'areaAverage', 'p'),
    ...(solid ? [onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
      onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
      solidMonitor('partMax', 'max'), solidMonitor('partMean', 'volAverage'),
      ...(floor ? [onPatch('heaterMean', 'solid', 'floor', 'areaAverage', 'T'),
        onPatch('heaterMax', 'solid', 'floor', 'max', 'T')] : [])] : [
      onPatch('outletFlow', region, 'outlet', 'sum', 'phi'),
      `    partForces { type forces; libs (forces); patches (${partPatch}); rho rhoInf; rhoInf ${pr.rho}; CofR (0 0 0);
        executeControl timeStep; executeInterval 1; writeControl timeStep; writeInterval 1;
        writePrecision 11; log false; }`,
    ]),
    '    settled { type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow; }',
  ];
  const files = {
    ...(solid ? caseFiles({ d, Uch: U, heater: { patch: 'floor', mode: 'power', value: W }, monitors, endTime,
      tune: caseTune }) : flowFiles(U, pr, slip, monitors, endTime, caseTune.rans)),
    'system/blockMeshDict': dict('blockMeshDict', `scale 0.001;
vertices ((${xa} ${ya} ${za}) (${xb} ${ya} ${za}) (${xb} ${yb} ${za}) (${xa} ${yb} ${za})
          (${xa} ${ya} ${zb}) (${xb} ${ya} ${zb}) (${xb} ${yb} ${zb}) (${xa} ${yb} ${zb}));
blocks (hex (0 1 2 3 4 5 6 7) ${vector(n)} simpleGrading (1 1 1));
boundary
(
    inlet { type patch; faces ((0 4 7 3)); }
    outlet { type patch; faces ((1 2 6 5)); }
    floor { type ${floorType}; faces ((0 3 2 1)); }
    top { type ${sideType}; faces ((4 5 6 7)); }
    side { type ${sideType}; faces (${half ? '' : '(0 1 5 4) '}(3 7 6 2)); }${half
    ? '\n    symMid { type symmetryPlane; faces ((0 1 5 4)); }' : ''}
);
`, 'system'),
    'system/surfaceFeatureExtractDict': dict('surfaceFeatureExtractDict',
      'part.stlb { extractionMethod extractFromSurface; includedAngle 150; writeFeatureEdgeMesh yes; writeObj no; }\n',
      'system'),
    'system/snappyHexMeshDict': dict('snappyHexMeshDict', `castellatedMesh true;
snap true;
addLayers ${Boolean(layers)};
geometry { part.stlb { type triSurfaceMesh; name part; }${wakeGeometry} }
castellatedMeshControls
{
    maxLocalCells 8000000; maxGlobalCells 12000000; minRefinementCells 10; nCellsBetweenLevels 2;
    features ({ file "part.eMesh"; level ${level}; });
    refinementSurfaces { part { level (${level} ${level}); ${solid
    ? 'faceZone partSkin; cellZone solid; cellZoneInside inside;' : 'patchInfo { type wall; }'} } }
    resolveFeatureAngle 30;
    refinementRegions { ${wakeRefine}${bands ? `part { mode distance; levels (${bands}); }` : ''} }
    locationInMesh ${vector(inside.map(metres))};
    allowFreeStandingZoneFaces false;
}
snapControls
{
    nSmoothPatch 3;
    tolerance 2;
    nSolveIter 50; nRelaxIter 5; nFeatureSnapIter ${featureIter};
    implicitFeatureSnap false; explicitFeatureSnap true; multiRegionFeatureSnap true;
}
addLayersControls
{
    ${controls}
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
${layers ? 'writeFlags (layerSets);' : ''}
`, 'system'),
    ...(solid ? { 'system/topoSetDict': dict('topoSetDict', `actions
(
    { name fluidCells; type cellSet; action new; source zoneToCell; zones (solid); }
    { name fluidCells; type cellSet; action invert; }
    { name fluid; type cellZoneSet; action new; source setToCellZone; set fluidCells; }
);
`, 'system') } : {}),
    'system/meshAreas': dict('meshAreas', `functions
{
${areaFunction('wetted', solid ? 'fluid' : '', 'patch', solid ? 'fluid_to_solid' : partPatch)}
}
`, 'system'),
  };
  if (solid && slip.length) for (const name of Object.keys(files).filter((key) => key.startsWith('0.regions/fluid/'))) {
    files[name] = files[name].replace('boundaryField\n{', `boundaryField\n{\n${slip.map((patch) =>
      `    ${patch} { type symmetry; }`).join('\n')}`);
  }
  // Rescale the shared SST fields when the inlet intensity differs from the usual 5%.
  if (solid && tune.rans?.intensity !== undefined) {
    const { length: len = 1, intensity } = tune.rans;
    if (!(Number.isFinite(intensity) && intensity > 0 && intensity <= 1 && Number.isFinite(len) && len > 0)) {
      throw new Error('Use positive RANS length in mm and intensity as a fraction up to 1.');
    }
    const k = 1.5 * (intensity * U) ** 2, omega = Math.sqrt(k) / (0.09 ** 0.25 * metres(len));
    for (const [name, value] of Object.entries({ k, omega })) {
      const key = `0.regions/fluid/${name}`;
      files[key] = files[key].replace(/uniform [^;]+;/g, `uniform ${value.toExponential(4)};`);
    }
  }
  const scale = half ? 2 : 1, heat = W / scale;
  if (solid) {
    // As in jouleHeatingSolid, keep solid diffusion uncorrected on the cut cells.
    files['system/solid/fvSchemes'] = files['system/solid/fvSchemes'].replace(/\bcorrected;/g, 'uncorrected;');
  }
  if (solid && floor) {
    files['0.regions/solid/T'] = files['0.regions/solid/T'].replace(/\bQ [^;]+;/, `Q ${heat};`);
    files['system/footprintArea'] = dict('footprintArea', `functions
{
${areaFunction('footprint', 'solid', 'patch', 'floor')}
}
`, 'system');
  } else if (solid) {
    files['0.regions/solid/T'] = files['0.regions/solid/T'].replace(/^ {4}floor \{[^\n]*\}\n/m, '');
    // cpuCabinet uses an absolute source in h. With all cells selected it distributes W over the meshed solid.
    files['system/solid/fvOptions'] = dict('fvOptions', `partHeat
{
    type scalarSemiImplicitSource;
    selectionMode all;
    volumeMode absolute;
    sources { h ( ${heat} 0 ); }
}
`, 'system/solid');
  }

  if (layers) {
    files['system/layerCoverage'] = dict('layerCoverage', `actions
(
    { name covered; type faceSet; action new; ${solid ? 'source zoneToFace; zones (partSkin);'
    : `source patchToFace; patch ${partPatch};`} }
    { name covered; type faceSet; action subset; source cellToFace; set addedCells; option all; }
    { name covered; type faceZoneSet; action new; source setToFaceZone; faceSet covered; }
);
`, 'system');
    files['system/layerArea'] = dict('layerArea', `functions
{
${areaFunction('coveredArea', '', 'faceZone', 'covered')}
}
`, 'system');
  }

  const orient = angle ? ` -rotate-angle '(${vector(rotationAxis)} ${angle})'` : '';
  // Snappy leaves neighbouring cells far apart in memory. Renumbering them took 9% off a 1.4M-cell drag solve.
  const start = solid ? '' : 'runApplication renumberMesh -overwrite\nrunApplication potentialFoam -writephi -noFunctionObjects\n';
  const limit = solveSeconds === undefined ? '' : `timeout -k 5s ${solveSeconds}s `;
  files.Allrun = `#!/bin/bash
# Transform the staged CAD, try snapping from a fresh block mesh, and check ${solid ? 'the two regions' : 'the duct'} before solving.
set -eo pipefail
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 postProcessing log.* [1-9]* SETTLED DONE MESH_SECONDS SNAP_TOLERANCE MESH_REPORT
rm -rf constant/polyMesh constant/fluid/polyMesh constant/solid/polyMesh
fail() { echo "ERROR: $*" >&2; exit 1; }
area() { awk '$1 == "total" && $2 == "area" { a=$NF } END { print a }' "$1"; }
record() { echo "$@" | tee -a MESH_REPORT; }

mkdir -p constant/triSurface
runApplication surfaceTransformPoints -recentre${orient} -write-scale 0.001 -write-format stlb \\
    input.stl constant/triSurface/part.stlb
runApplication surfaceCheck constant/triSurface/part.stlb
grep -q 'Surface is closed' log.surfaceCheck || fail 'The STL surface is open.'
runApplication surfaceFeatureExtract
SECONDS=0
for tol in 2 1 4; do
    rm -rf constant/polyMesh 0
    runApplication -s "$tol" blockMesh
    sed "s/^    tolerance [^;]*;/    tolerance $tol;/" system/snappyHexMeshDict > system/snappyAttempt
    if runApplication -s "$tol" snappyHexMesh -overwrite -dict system/snappyAttempt; then
        snappyLog="log.snappyHexMesh.$tol"
        echo "$tol" > SNAP_TOLERANCE
        break
    fi
    echo "WARNING: snappyHexMesh failed at snap tolerance $tol. See log.snappyHexMesh.$tol." >&2
    tail -8 "log.snappyHexMesh.$tol" >&2
done
[ -f SNAP_TOLERANCE ] || fail 'Snappy failed at all three snap tolerances (2, 1, 4).'
echo "$SECONDS" > MESH_SECONDS

covered=0
coveredArea=0
${layers ? `# The final table averages layers across all part faces. Measure coverage using the actual added cells.
read -r faces achieved < <(awk '$1 == "${partPatch}" && NF == 6 {f=$2; n=$4} END {print f+0, n+0}' "$snappyLog")
if grep -q 'Writing [1-9][0-9]* added cells to cellSet addedCells' "$snappyLog"; then
    runApplication -s coverage topoSet -dict system/layerCoverage
    covered=$(awk '$1 == "faceSet" && $2 == "covered" && $3 == "now" { n=$NF } END { print n+0 }' log.topoSet.coverage)
    if [ "$covered" -gt 0 ]; then
        runApplication -s layerArea postProcess -time 0 -dict system/layerArea
        coveredArea=$(area log.postProcess.layerArea)
        [ -n "$coveredArea" ] || fail 'Missing covered wall area.'
    fi
fi
record layers ${layers.n} "$achieved" "$faces" "$covered" "$coveredArea"
if [ "$covered" -eq 0 ]; then
    echo 'WARNING: ZERO WALL LAYERS ADDED ON THE PART.' >&2
fi` : 'record layers 0 0 0 0 0'}

${solid ? `runApplication topoSet
# Walk cells within each zone so disconnected pieces are counted as separate regions.
runApplication splitMeshRegions -cellZones -overwrite
regions=$(awk -F: '/^Number of regions:/ {print $2+0}' log.splitMeshRegions)
record regions "\${regions:-0}"
[ "$regions" = 2 ] && [ -f constant/fluid/polyMesh/boundary ] && [ -f constant/solid/polyMesh/boundary ] ||
    fail "Expected one connected fluid and one connected solid (found \${regions:-0}). See log.splitMeshRegions."
runApplication -s fluid checkMesh -region fluid
runApplication -s solid checkMesh -region solid` : `runApplication -s fluid checkMesh
regions=$(awk '/Number of regions:/ { print $4+0 }' log.checkMesh.fluid)
record regions "\${regions:-0}"
[ "$regions" = 1 ] || fail "Expected one connected fluid region (found \${regions:-0}). See log.checkMesh.fluid."`}
mkdir -p 0 && cp -r ${solid ? '0.regions' : '0.orig'}/* 0/
runApplication -s meshAreas postProcess${solid ? ' -region fluid' : ''} -time 0 -dict system/meshAreas
volume=$(awk '/Total volume/ {
    sub(/^.*Total volume *= */, "")
    sub(/[.]$/, "", $1)
    print $1
    exit
}' log.checkMesh.${solid ? 'solid' : 'fluid'})
wetted=$(area log.postProcess.meshAreas)
awk -v v="$volume" -v a="$wetted" 'BEGIN { exit !(v+0>0 && a+0>0) }' || fail 'Missing ${solid ? 'solid' : 'fluid'} volume or wetted wall area.'
awk -v v="$volume" -v r=${solid ? exactSolidVolume : exactFluidVolume} -v a="$wetted" -v s=${exactWettedArea} -v c="$coveredArea" \\
    'BEGIN {printf "geometry %.12g %.12g %.6g %.12g %.12g %.6g %.6g\\n", v,r,100*(v/r-1),a,s,100*(a/s-1),100*c/a}' |
    tee -a MESH_REPORT
${solid && floor ? `runApplication -s footprintArea postProcess -region solid -time 0 -dict system/footprintArea
footprint=$(area log.postProcess.footprintArea)
awk -v a="$footprint" 'BEGIN { exit !(a+0>0) }' || fail 'The solid has no floor heater footprint.'
record footprint "$footprint"` : ''}
${meshOnly ? '' : `${start}${limit}${solver} \\
    > log.${solver} 2>&1`}
echo done > DONE
`;
  const meta = { size, level, near, layers, flow, up, mount, sink, margins, dimensions, cells: n.reduce((a, b) => a * b),
    box, rows, centre,
    triangles: stl.triangles, stlVolume: stl.volume * 1e-9, stlArea: stl.area * 1e-6, exactSolidVolume, exactWettedArea,
    Tin: d.coolant.Tin, heatIn: solid ? W : 0, cp: pr.cp, solid, scale, U: solid ? +U.toFixed(5) : U,
    solver, ...(!solid ? { rho: pr.rho } : {}),
    exactFluidVolume, ...projection };
  return { files, meta, stl: { from: stlPath, to: 'input.stl' } };
}

export const partMonitor = (m, name) => Object.entries(m).find(([key]) => key.split('/').includes(name))?.[1] ?? [];

export const dragWindow = 200;

export function partDragRows(monitors, scale) {
  const forces = Object.entries(monitors).find(([key]) => key.endsWith('partForces/force.dat'))?.[1] ?? [];
  // force.dat contains time followed by the total, pressure and viscous vectors in duct coordinates.
  return forces.map(([i, total, , , pressure, , , viscous]) => [i, total * scale, pressure * scale, viscous * scale])
    .filter((row) => row.every(Number.isFinite));
}

// Whether drag has settled, from rows [[iteration, drag]] for every iteration; the iteration it settled at, or null.
// A smooth run has nothing to average: until iteration 400 it has settled once 200 iterations have run and the last
// 100 values lie within 0.2% of each other (so it may still be moving by up to 0.2% per 100 iterations).
// A wobbling wake is averaged, from iteration 400: two 200-iteration means within 0.5%, and a line fitted to the last
// 200 that changes by less than 2%, which rules out the slow drift two means can hide (one stored run read 3.5% high
// without it).
const flatWindow = 100, flatRange = 0.002, meanTol = 0.005, trendTol = 0.02;
export function dragSettledAt(rows) {
  const n = rows.length;
  if (n < 2 * flatWindow) return null;
  const mean = (from, to) => { let sum = 0; for (let k = from; k < to; k++) sum += rows[k][1]; return sum / (to - from); };
  if (n < 2 * dragWindow) {
    let lo = Infinity, hi = -Infinity;
    for (let k = n - flatWindow; k < n; k++) { lo = Math.min(lo, rows[k][1]); hi = Math.max(hi, rows[k][1]); }
    return hi - lo <= flatRange * Math.abs(mean(n - flatWindow, n)) ? rows[n - 1][0] : null;
  }
  const a = mean(n - dragWindow, n), b = mean(n - 2 * dragWindow, n - dragWindow);
  if (!(Math.abs(a - b) <= meanTol * Math.abs(a))) return null;
  const centre = (dragWindow - 1) / 2;
  let sxy = 0, sxx = 0;
  for (let k = 0; k < dragWindow; k++) { sxy += (k - centre) * (rows[n - dragWindow + k][1] - a); sxx += (k - centre) ** 2; }
  return Math.abs(sxy / sxx) * dragWindow <= trendTol * Math.abs(a) ? rows[n - 1][0] : null;
}

// How many of the last iterations the reported drag averages, given the iteration the run settled at (if it did):
// the window its settling was judged over, so the mean never reaches back into what was not checked.
export const dragAveraged = (settled) => Number.isFinite(settled) && settled < 2 * dragWindow ? flatWindow : dragWindow;

export function partSettle(meta) {
  // (at decides the stop; window and tol are only for the progress forecast)
  if (meta.solid === false) return { at: dragSettledAt, window: dragWindow, tol: meanTol, read(dir) {
    return partDragRows(readMonitors(dir), meta.scale).map(([i, total]) => [i, total]);
  } };
  return { ...generalSettle, read(dir) {
    const m = readMonitors(dir);
    const values = (name) => new Map(partMonitor(m, name).map(([i, value]) => [i, value]));
    const inlet = values('inletP'), outlet = values('outletP'), mean = values('partMean'), exitT = values('outletT');
    const Tk = meta.Tin + K0;
    return partMonitor(m, 'partMax').map(([i, T]) => [i, T - Tk, mean.get(i) - Tk, exitT.get(i) - Tk,
      inlet.get(i) - outlet.get(i)]).filter((row) => row.every(Number.isFinite));
  } };
}
