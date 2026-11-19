// The conjugate pin cell (channel.js), meshed from the part's STL in a plain box of hex cells. The box clips the part at
// its boundaries, with optional thin cells along the pins and base. The reference's fields and heater go on the
// two regions cut out by snappyHexMesh.
import { isPin, totalPower } from '../../src/lib/thermal/design.js';
import { pinProbes } from './channel.js';
import { caseFiles, coolant, dict, onPatch, TUNE } from './common.js';

const metres = (v) => v * 1e-3;

// The first-layer thickness is in mm, or relative to the undistorted background mesh with relative sizes.
function pinLayers(options) {
  if (options == null || options === false) return null;
  if (typeof options !== 'object' || Array.isArray(options)) throw new Error('Set layers to a JSON object or false.');
  const { n = 5, first = 0.05, ratio = 1.3, featureAngle = 100, nGrow = 0, slipFeatureAngle = 30,
    relative = false, shroud = false } = options;
  if (!Number.isInteger(n) || n < 1 || !Number.isFinite(first) || first <= 0
      || !Number.isFinite(ratio) || ratio < 1 || !Number.isInteger(nGrow) || nGrow < 0
      || ![featureAngle, slipFeatureAngle].every((a) => Number.isFinite(a) && a >= 0 && a <= 180)) {
    throw new Error('Use positive layers n and first, ratio ≥ 1, non-negative nGrow and layer angles from 0 to 180.');
  }
  if (typeof relative !== 'boolean' || typeof shroud !== 'boolean') {
    throw new Error('Set relative and shroud to true or false.');
  }
  return { n, first, ratio, featureAngle, nGrow, slipFeatureAngle, relative, shroud };
}

function pinCell(d) {
  const { L, W, t: tb } = d.base, { D, H, nx, ny, type } = d.fin, b = W / ny / 2, R = D / 2;
  if (!isPin(type)) throw new Error('The general pin case is for pin fins.');
  if (R > Math.min(L / nx / 2, b) - 0.1) throw new Error('The pins are too close for the CFD cell.');
  const pins = Array.from({ length: nx }, (_, i) => [(i + 0.5) * (L / nx), type === 'pin-staggered' && i % 2 ? b : 0]);
  return { L, W, tb, D, H, b, R, pins };
}

// One closed surface for the union of the padded base and full pins. Overlapping shells leave stray fluid pockets
// in the base when snappy zones them. The holes in the base top make the pin roots real edges on the union.
export function pinsStl(d, { segments = 48, pad = 5 } = {}) {
  if (!Number.isInteger(segments) || segments < 3 || !Number.isFinite(pad) || pad <= 0) {
    throw new Error('The STL needs at least three segments per pin and positive padding.');
  }
  const { L, tb, H, b, R, pins } = pinCell(d);
  // Keep the whole rings on the padded base even if a pin's radius exceeds the requested padding.
  const yPad = Math.max(pad, R + 0.01), yl = -yPad, yh = b + yPad, zb = -pad, zt = tb + H + pad;
  const tris = [], tri = (a, b, c) => tris.push([a, b, c]);
  const quad = (a, b, c, e) => { tri(a, b, c); tri(a, c, e); };
  const p = (x, y) => [x, y, tb], bottom = ([x, y]) => [x, y, zb], tip = ([x, y]) => [x, y, zt];
  const underside = bottom([L / 2, b / 2]);
  // Follow each outside edge of the base counter-clockwise, also tessellating the underside along that edge.
  const baseEdge = (a, b) => { quad(bottom(a), bottom(b), b, a); tri(underside, bottom(b), bottom(a)); };
  const start = -pad, end = L + pad;
  baseEdge(p(start, yh), p(start, yl));
  baseEdge(p(end, yl), p(end, yh));

  // Across each gap the two end edges meet the adjoining strips at the pins' extreme x vertices.
  const gap = (xa, xb, a, b) => {
    const lo = p(xa, yl), ro = p(xb, yl), hi = p(xb, yh), li = p(xa, yh), mid = p((xa + xb) / 2, (yl + yh) / 2);
    const edge = [lo, ro, ...(b ? [b] : []), hi, li, ...(a ? [a] : [])];
    for (let i = 0; i < edge.length; i++) tri(mid, edge[i], edge[(i + 1) % edge.length]);
    baseEdge(lo, ro); baseEdge(hi, li);
  };

  let previous;
  for (const [x, y] of pins) {
    // An even polygon is symmetric about the clipping plane. With an odd count, put a vertex at each x extreme
    // by avoiding ties in x, so the two sides can still be tessellated as monotone strips.
    const ring = Array.from({ length: segments }, (_, i) => {
      const angle = (i + (segments % 2 ? 0.25 : 0)) * 2 * Math.PI / segments;
      return p(x + R * Math.cos(angle), y + R * Math.sin(angle));
    });
    const lo = ring.reduce((i, v, j) => v[0] < ring[i][0] ? j : i, 0);
    const hi = ring.reduce((i, v, j) => v[0] > ring[i][0] ? j : i, 0);
    gap(previous?.[0] ?? start, ring[lo][0], previous, ring[lo]);
    previous = ring[hi];
    for (let i = 0; i < segments; i++) {
      const a = ring[i], b = ring[(i + 1) % segments], upper = a[0] > b[0], yEdge = upper ? yh : yl;
      const u = p(a[0], yEdge), v = p(b[0], yEdge);
      quad(b, a, u, v); baseEdge(u, v);
      quad(a, b, tip(b), tip(a)); tri(tip([x, y]), tip(a), tip(b));
    }
  }
  gap(previous[0], end, previous, null);
  const m = (v) => v.map((c) => metres(c).toExponential(9)).join(' ');
  const normal = ([a, b, c]) => {
    const u = b.map((q, i) => q - a[i]), v = c.map((q, i) => q - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const s = Math.hypot(...n);
    return n.map((q) => (q / s).toFixed(6)).join(' ');
  };
  const facets = tris.map((f) => {
    const vertices = f.map((v) => `   vertex ${m(v)}`).join('\n');
    return ` facet normal ${normal(f)}\n  outer loop\n${vertices}\n  endloop\n endfacet`;
  });
  return `solid pins\n${facets.join('\n')}\nendsolid pins\n`;
}

// size gives one nominal cell edge or dx x dy x dz in mm. Rounding the counts keeps the box dimensions exact.
export function generalPinCase(d, size = 1, tune = {}) {
  const { L, W, tb, D, H, b, R, pins } = pinCell(d), Z = tb + H, level = tune.level ?? 0;
  const layers = pinLayers(tune.layers);
  const edge = typeof size === 'string' ? Number(size) : size;
  const edges = typeof size === 'string' && Number.isNaN(edge) ? size.split('x').map(Number) : [edge, edge, edge];
  if (edges.length !== 3 || !edges.every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error('Use a positive cell size in mm, as one number or dx x dy x dz (e.g. 0.25x0.25x1).');
  }
  if (!Number.isInteger(level) || level < 0) throw new Error('Use a non-negative integer refinement level.');
  const inPlaneSize = Math.min(edges[0], edges[1]), near = tune.near ?? 2 * inPlaneSize / 2 ** level;
  if (!Number.isFinite(near) || near < 0) throw new Error('Use a non-negative near distance in mm.');
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') {
    throw new Error('Set the flow by velocity or volume.');
  }
  const n = [L, b, Z].map((len, i) => Math.max(1, Math.round(len / edges[i]))), mm = (v) => metres(v).toFixed(9);
  const block = dict('blockMeshDict', `scale 0.001;
vertices ((0 0 0) (${L} 0 0) (${L} ${b} 0) (0 ${b} 0) (0 0 ${Z}) (${L} 0 ${Z}) (${L} ${b} ${Z}) (0 ${b} ${Z}));
blocks (hex (0 1 2 3 4 5 6 7) (${n.join(' ')}) simpleGrading (1 1 1));
boundary
(
    inlet { type patch; faces ((0 4 7 3)); }
    outlet { type patch; faces ((1 2 6 5)); }
    bottom { type wall; faces ((0 3 2 1)); }
    top { type wall; faces ((4 5 6 7)); }
    symFin { type symmetryPlane; faces ((0 1 5 4)); }
    symGap { type symmetryPlane; faces ((3 7 6 2)); }
);
`, 'system');

  const inBase = `(${mm(L * 0.50137)} ${mm(b * 0.31713)} ${mm(tb * 0.41371)})`;
  const bands = near ? Array.from({ length: level }, (_, i) => `(${mm(near * 4 ** i)} ${level - i})`).join(' ') : '';
  // The solid owns the master patch of the internal zone. Snappy opens the zone for one-sided extrusion and
  // restores the internal faces afterwards so splitMeshRegions can make the same coupled patches as before.
  const shroudLayers = layers?.shroud
    ? ` top { nSurfaceLayers ${layers.n}; } solidTop { nSurfaceLayers 0; }` : '';
  const firstLayer = layers?.relative ? layers.first : metres(layers?.first ?? 0);
  const layerControls = layers ? `relativeSizes ${layers.relative};
    layers { pins_slave { nSurfaceLayers ${layers.n}; }${shroudLayers} }
    firstLayerThickness ${firstLayer}; expansionRatio ${layers.ratio}; minThickness ${firstLayer / 2};
    featureAngle ${layers.featureAngle}; nGrow ${layers.nGrow}; slipFeatureAngle ${layers.slipFeatureAngle};`
    : `relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1;
    featureAngle 60; nGrow 0;`;
  const snappy = (name, snap, add) => dict(name, `castellatedMesh ${snap};
snap ${snap};
addLayers ${add};
geometry { pins.stl { type triSurfaceMesh; name pins; } }
castellatedMeshControls
{
    maxLocalCells 8000000;
    maxGlobalCells 12000000;
    minRefinementCells 10;
    nCellsBetweenLevels 2;
    features ({ file "pins.eMesh"; level ${level}; });
    refinementSurfaces { pins { level (${level} ${level}); faceZone pinSkin; cellZone solid; cellZoneInside inside; } }
    resolveFeatureAngle 30;
    refinementRegions { ${bands ? `pins { mode distance; levels (${bands}); }` : ''} }
    locationInMesh ${inBase};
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

  // The original top patch covers air and pin tips. Move the tips to their own wall before asking snappy to
  // extrude from the shroud, leaving the pin tips insulated and the solid mesh free of layers.
  const shroud = layers?.shroud ? {
    'system/snappyLayerDict': snappy('snappyLayerDict', false, true),
    'system/shroudTopoSetDict': dict('shroudTopoSetDict', `actions
(
    { name solidCells; type cellSet; action new; source zoneToCell; zones (solid); }
    { name solidTop; type faceSet; action new; source cellToFace; set solidCells; option all; }
    { name solidTop; type faceSet; action subset; source patchToFace; patch top; }
);
`, 'system'),
    'system/createPatchDict': dict('createPatchDict', `pointSync false;
patches ({ name solidTop; patchInfo { type wall; } constructFrom set; set solidTop; });
`, 'system'),
  } : {};

  const { Q, pr } = coolant(d), Uch = Q / (metres(W) * metres(H)), q = totalPower(d) / (metres(L) * metres(W));
  const probes = pinProbes(d), probeLocations = probes.map((p) => `(${p.map(metres).join(' ')})`).join(' ');
  const monitors = [
    onPatch('heaterMean', 'solid', 'bottom', 'areaAverage', 'T'),
    onPatch('heaterMax', 'solid', 'bottom', 'max', 'T'),
    onPatch('outletT', 'fluid', 'outlet', 'weightedAverage', 'T', ' weightField phi;'),
    onPatch('outletFlow', 'fluid', 'outlet', 'sum', 'phi'),
    onPatch('inletP', 'fluid', 'inlet', 'areaAverage', 'p'),
    onPatch('outletP', 'fluid', 'outlet', 'areaAverage', 'p'),
    `    finProbes { type probes; libs (sampling); region solid; fields (T); writeControl timeStep; writeInterval 10;
        log false; probeLocations ( ${probeLocations} ); }`,
    '    settled { type abort; libs (utilityFunctionObjects); file "<case>/SETTLED"; action writeNow; }',
  ];
  const procs = tune.procs ?? TUNE.procs, app = 'chtMultiRegionSimpleFoam';
  const files = {
    ...caseFiles({ d, Uch, heater: { patch: 'bottom', mode: 'flux', value: q }, monitors, endTime: tune.endTime ?? 2000,
      tune: { rans: { length: D }, ...tune } }),
    'system/blockMeshDict': block,
    'system/snappyHexMeshDict': snappy('snappyHexMeshDict', true, Boolean(layers && !layers.shroud)),
    ...shroud,
    'constant/triSurface/pins.stl': pinsStl(d),
    // A 150° included angle keeps the 90° roots and excludes the 172.5° edges between cylinder facets.
    'system/surfaceFeatureExtractDict': dict('surfaceFeatureExtractDict',
      'pins.stl { extractionMethod extractFromSurface; includedAngle 150; writeFeatureEdgeMesh yes; writeObj no; }\n',
      'system'),
    'system/topoSetDict': dict('topoSetDict', `actions
(
    { name fluidCells; type cellSet; action new; source zoneToCell; zones (solid); }
    { name fluidCells; type cellSet; action invert; }
    { name fluid; type cellZoneSet; action new; source setToCellZone; set fluidCells; }
);
`, 'system'),
    Allrun: `#!/bin/bash
# The box and the pin surface give the solid zone. Split off the fluid, check both regions, then solve.
set -e
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 processor* postProcessing log.* [1-9]* SETTLED DONE MESH_SECONDS
rm -rf constant/polyMesh constant/fluid/polyMesh constant/solid/polyMesh
runApplication blockMesh
runApplication surfaceCheck constant/triSurface/pins.stl
runApplication surfaceFeatureExtract
SECONDS=0
runApplication snappyHexMesh -overwrite${layers?.shroud ? `
runApplication -s shroud topoSet -dict system/shroudTopoSetDict
runApplication createPatch -overwrite
runApplication -s layers snappyHexMesh -overwrite -dict system/snappyLayerDict` : ''}
echo "$SECONDS" > MESH_SECONDS
runApplication checkMesh
runApplication topoSet
runApplication splitMeshRegions -cellZonesOnly -overwrite
runApplication -s fluid checkMesh -region fluid
runApplication -s solid checkMesh -region solid
mkdir -p 0 && cp -r 0.regions/* 0/
${procs > 1 ? `runApplication decomposePar -allRegions
mpirun -np ${procs} ${app} -parallel > log.${app} 2>&1
runApplication reconstructPar -allRegions -latestTime` : `${app} > log.${app} 2>&1`}
echo done > DONE
`,
  };
  const pinFootprint = pins.length * Math.PI * metres(R) ** 2 / 2, baseArea = metres(L) * metres(b);
  return { files, meta: { size, inPlaneSize, level, layers, b, tb, H, cells: n[0] * n[1] * n[2],
    Uch, q, heatIn: q * baseArea, Tin: d.coolant.Tin,
    props: { cp: pr.cp }, probeLocations, baseTopArea: baseArea - pinFootprint,
    exactPinArea: pins.length * Math.PI * metres(D) * metres(H) / 2,
    exactSolidVolume: baseArea * metres(tb) + pinFootprint * metres(H) } };
}
