// What every conjugate heat transfer case here shares (OpenFOAM develop, chtMultiRegionSimpleFoam): the two regions
// (fluid, solid) and their physics, numerics and fields, the run script, and the monitors' syntax. A case adds its
// own blockMeshDict, heater patch and monitors (server/cfd/channel.js, halfsink.js).
import { MATERIALS } from '../../src/lib/thermal/design.js';
import { props } from '../../src/engine/thermal/properties.js';

export const K0 = 273.15;
export const head = (cls, obj, loc = '') => `FoamFile\n{\n    version 2.0;\n    format ascii;\n    class ${cls};\n${loc ? `    location "${loc}";\n` : ''}    object ${obj};\n}\n\n`;
export const dict = (obj, body, loc) => head('dictionary', obj, loc) + body;

// A monitor on a patch: an area average (or another operation) of a field in one region.
export const onPatch = (name, region, patch, op, field, extra = '') =>
  `    ${name} { type surfaceFieldValue; libs (fieldFunctionObjects); region ${region}; regionType patch; name ${patch}; operation ${op}; fields (${field}); writeFields false; writeControl timeStep; writeInterval 10; log false;${extra} }`;

// The coolant's properties (constant, near its mean temperature) and the flow through the fins: { liquid, pr, Q }.
export function coolant(d) {
  const liquid = d.coolant.fluid !== 'air', W = d.base.W * 1e-3, H = d.fin.H * 1e-3;
  const Q = d.coolant.spec === 'velocity' ? d.coolant.U * W * H : d.coolant.Q * (liquid ? 1 / 60000 : 4.719474e-4);
  return { liquid, Q, pr: props(d.coolant.fluid, d.coolant.Tin + (liquid ? 1 : 2.5)) };
}

// The solver settings a run may change (validation/foam-speed.js measures them); the defaults are the spec's:
//   residual: tolerances on the initial residuals, { U, p_rgh, h, hSolid }: the run stops when every region meets
//     them (residualControl; our branch analysis/residual-control, cfd/openfoam; plain develop ignores it and runs
//     to endTime); consistent: SIMPLEC (our branch analysis/simplec; ignored without it); relax: { U, p_rgh, h };
//   implicit: the fluid–solid energy coupled in one matrix (useImplicit on the interface); procs: MPI processes;
//   decompose: 'scotch' (each region on its own) | 'multiRegionCoupled' (draft MR !902: the cells either side of every
//   interface face on one processor, which implicit coupling needs in parallel); solidSolver: 'PCG' | 'GAMG'.
//   The solid's energy by GAMG: thin aluminium fins make it stiff (PCG took 130–145 iterations every outer iteration,
//   41% of the channel check); GAMG gives the same answer to 7 figures, 22% faster on the channel, 15% on the half
//   sink, no different on the copper cold plate (docs/openfoam-speed.md, profiling).
//   rans: the coolant by k-ω SST (Spalding's ν_t and Jayatilleke's α_t at walls, valid at any y+; the inlet at 5%
//   intensity, a length scale of rans.length mm) rather than laminar: pin banks, whose wakes are turbulent at a heat
//   sink's Reynolds numbers (docs/pins.md).
export const TUNE = { residual: null, consistent: false, relax: { U: 0.5, p_rgh: 0.7, h: 0.95 }, implicit: false, procs: 8, decompose: 'scotch', solidSolver: 'GAMG', rans: null };

// Every file but the mesh: opts { d, Uch, heater: { patch, mode: 'flux' | 'power', value }, monitors (lines),
// endTime, tune }.
export function caseFiles({ d, Uch, heater, monitors, endTime, tune: tuneIn = {} }) {
  const tune = { ...TUNE, ...tuneIn, relax: { ...TUNE.relax, ...tuneIn.relax } }, procs = tune.procs, rans = tune.rans;
  const { liquid, pr } = coolant(d), mat = MATERIALS[d.material], TK = (d.coolant.Tin + K0).toFixed(3);
  const rc = (fields) => (tune.residual ? `\n    residualControl { ${fields.map(([k, v]) => `${k} ${v};`).join(' ')} }` : '');
  const coupledT = (side) => (tune.implicit
    ? `compressible::turbulentTemperatureRadCoupledMixed; Tnbr T; qrNbr none; qr none; useImplicit true; kappaMethod ${side}Thermo;`
    : `compressible::turbulentTemperatureCoupledBaffleMixed; Tnbr T; kappaMethod ${side}Thermo;`);
  const app = 'chtMultiRegionSimpleFoam';
  const heat = `${heater.patch} { type externalWallHeatFluxTemperature; mode ${heater.mode}; ${heater.mode === 'power' ? `Q ${heater.value.toFixed(5)};` : `q uniform ${heater.value.toFixed(4)};`} kappaMethod solidThermo; value uniform ${TK}; }`;
  const coupledDecomp = tune.decompose === 'multiRegionCoupled';
  const decompose = (loc) => dict('decomposeParDict', coupledDecomp
    ? `numberOfSubdomains ${procs};\nmethod multiRegionCoupled;\nmultiRegionCoupledCoeffs\n{\n    method scotch;\n}\n`
    : `numberOfSubdomains ${procs};\nmethod scotch;\n`, loc);
  return {
    'system/controlDict': dict('controlDict', `application chtMultiRegionSimpleFoam;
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
    'system/fvSchemes': dict('fvSchemes', 'ddtSchemes {}\ngradSchemes {}\ndivSchemes {}\nlaplacianSchemes {}\ninterpolationSchemes {}\nsnGradSchemes {}\n', 'system'),
    'system/fvSolution': dict('fvSolution', '', 'system'),
    'system/decomposeParDict': decompose('system'),
    // decomposePar -allRegions reads one per region (the same method; multiRegionCoupled decomposes them together)
    'system/fluid/decomposeParDict': decompose('system/fluid'),
    'system/solid/decomposeParDict': decompose('system/solid'),
    'system/fluid/fvSchemes': dict('fvSchemes', `ddtSchemes { default steadyState; }
gradSchemes { default cellLimited Gauss linear 1; }
divSchemes
{
    default none;
    div(phi,U) bounded Gauss linearUpwind grad(U);
    div(phi,h) bounded Gauss linearUpwind grad(h);
    div(phi,K) bounded Gauss linear;
    div(((rho*nuEff)*dev2(T(grad(U))))) Gauss linear;${rans ? '\n    div(phi,k) bounded Gauss upwind;\n    div(phi,omega) bounded Gauss upwind;' : ''}
}
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }${rans ? '\nwallDist { method meshWave; }' : ''}
`, 'system/fluid'),
    'system/fluid/fvSolution': dict('fvSolution', `solvers
{
    rho { solver PCG; preconditioner DIC; tolerance 1e-7; relTol 0; }
    p_rgh { solver GAMG; smoother GaussSeidel; tolerance 1e-8; relTol 0.01; }
    "(U|h${rans ? '|k|omega' : ''})" { solver PBiCGStab; preconditioner DILU; tolerance 1e-8; relTol 0.1; }
}
SIMPLE
{
    momentumPredictor yes; nNonOrthogonalCorrectors 0; pRefCell 0; pRefValue 1e5; rhoMin ${liquid ? 500 : 0.5}; rhoMax ${liquid ? 2000 : 2};${tune.consistent ? '\n    consistent yes;' : ''}${rc([['U', tune.residual?.U], ['p_rgh', tune.residual?.p_rgh], ['h', tune.residual?.h]])}
}
relaxationFactors
{
    fields { rho 1; p_rgh ${tune.relax.p_rgh}; }
    equations { U ${tune.relax.U}; h ${tune.relax.h};${rans ? ' k 0.7; omega 0.7;' : ''} }
}
`, 'system/fluid'),
    'system/solid/fvSchemes': dict('fvSchemes', `ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; }
divSchemes { default none; }
laplacianSchemes { default none; laplacian(alpha,h) Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
`, 'system/solid'),
    'system/solid/fvSolution': dict('fvSolution', `solvers { h { ${tune.solidSolver === 'GAMG' ? 'solver GAMG; smoother DICGaussSeidel;' : 'solver PCG; preconditioner DIC;'} tolerance 1e-9; relTol 0.01; } }
SIMPLE { nNonOrthogonalCorrectors 0;${rc([['h', tune.residual?.hSolid]])} }
relaxationFactors { equations { h 1; } }
`, 'system/solid'),
    'constant/regionProperties': dict('regionProperties', 'regions\n(\n    fluid (fluid)\n    solid (solid)\n);\n', 'constant'),
    'constant/g': head('uniformDimensionedVectorField', 'g', 'constant') + 'dimensions [0 1 -2 0 0 0 0];\nvalue (0 0 0);\n',
    'constant/fluid/turbulenceProperties': dict('turbulenceProperties', rans ? 'simulationType RAS;\nRAS { RASModel kOmegaSST; turbulence on; printCoeffs off; }\n' : 'simulationType laminar;\n', 'constant/fluid'),
    ...(rans ? turbulenceFields(Uch, rans.length ?? 1) : {}),
    'constant/fluid/thermophysicalProperties': dict('thermophysicalProperties', `thermoType
{
    type heRhoThermo; mixture pureMixture; transport const; thermo hConst;
    equationOfState ${liquid ? 'rhoConst' : 'perfectGas'}; specie specie; energy sensibleEnthalpy;
}
mixture
{
    specie { molWeight ${liquid ? 18 : 28.96}; }
${liquid ? `    equationOfState { rho ${pr.rho.toFixed(3)}; }\n` : ''}    thermodynamics { Cp ${pr.cp.toFixed(2)}; Hf 0; }
    transport { mu ${pr.mu.toExponential(5)}; Pr ${pr.Pr.toFixed(4)}; }
}
`, 'constant/fluid'),
    'constant/solid/thermophysicalProperties': dict('thermophysicalProperties', `thermoType
{
    type heSolidThermo; mixture pureMixture; transport constIso; thermo hConst;
    equationOfState rhoConst; specie specie; energy sensibleEnthalpy;
}
mixture
{
    specie { molWeight 27; }
    transport { kappa ${mat.k}; }
    thermodynamics { Hf 0; Cp ${mat.cp}; }
    equationOfState { rho ${mat.rho}; }
}
`, 'constant/solid'),
    // fields, written after the split (Allrun copies 0.regions over 0); unnamed walls are no-slip and adiabatic
    '0.regions/fluid/U': head('volVectorField', 'U', '0/fluid') + `dimensions [0 1 -1 0 0 0 0];
internalField uniform (${Uch.toFixed(5)} 0 0);
boundaryField
{
    ".*" { type noSlip; }
    inlet { type fixedValue; value uniform (${Uch.toFixed(5)} 0 0); }
    outlet { type inletOutlet; inletValue uniform (0 0 0); value uniform (${Uch.toFixed(5)} 0 0); }
    "sym.*" { type symmetryPlane; }
}
`,
    '0.regions/fluid/T': head('volScalarField', 'T', '0/fluid') + `dimensions [0 0 0 1 0 0 0];
internalField uniform ${TK};
boundaryField
{
    ".*" { type zeroGradient; }
    inlet { type fixedValue; value uniform ${TK}; }
    outlet { type inletOutlet; inletValue uniform ${TK}; value uniform ${TK}; }
    "sym.*" { type symmetryPlane; }
    "fluid_to_.*" { type ${coupledT('fluid')} value uniform ${TK}; }
}
`,
    '0.regions/fluid/p': head('volScalarField', 'p', '0/fluid') + `dimensions [1 -1 -2 0 0 0 0];
internalField uniform 1e5;
boundaryField
{
    ".*" { type calculated; value uniform 1e5; }
    "sym.*" { type symmetryPlane; }
}
`,
    '0.regions/fluid/p_rgh': head('volScalarField', 'p_rgh', '0/fluid') + `dimensions [1 -1 -2 0 0 0 0];
internalField uniform 1e5;
boundaryField
{
    ".*" { type fixedFluxPressure; value uniform 1e5; }
    outlet { type fixedValue; value uniform 1e5; }
    "sym.*" { type symmetryPlane; }
}
`,
    '0.regions/solid/T': head('volScalarField', 'T', '0/solid') + `dimensions [0 0 0 1 0 0 0];
internalField uniform ${TK};
boundaryField
{
    ".*" { type zeroGradient; }
    ${heat}
    "sym.*" { type symmetryPlane; }
    "solid_to_.*" { type ${coupledT('solid')} value uniform ${TK}; }
}
`,
    '0.regions/solid/p': head('volScalarField', 'p', '0/solid') + `dimensions [1 -1 -2 0 0 0 0];
internalField uniform 1e5;
boundaryField { ".*" { type calculated; value uniform 1e5; } "sym.*" { type symmetryPlane; } }
`,
    Allrun: `#!/bin/bash
# blockMesh → split into fluid and solid by cell zone → fields → decompose → solve in parallel → reconstruct →
# cell centres
set -e
cd "\${0%/*}"
. \${WM_PROJECT_DIR:?}/bin/tools/RunFunctions
rm -rf 0 processor* postProcessing log.*
runApplication blockMesh
runApplication splitMeshRegions -cellZonesOnly -overwrite
mkdir -p 0 && cp -r 0.regions/* 0/
${procs > 1 ? `runApplication decomposePar -allRegions
mpirun -np ${procs} ${app} -parallel > log.chtMultiRegionSimpleFoam 2>&1
runApplication reconstructPar -allRegions -latestTime` : `${app} > log.chtMultiRegionSimpleFoam 2>&1`}
# the cell centres, for the page's pictures of the fields (server/cfd/channelFields.js); not needed for the numbers
runApplication -s fluid postProcess -region fluid -latestTime -func writeCellCentres || true
runApplication -s solid postProcess -region solid -latestTime -func writeCellCentres || true
echo done > DONE
`,
  };
}

// k-ω SST's fields in the coolant (tune.rans): the inlet at 5% intensity and a length scale of len mm; walls by wall
// functions that hold at any y+ (the meshes here put y+ near 1).
function turbulenceFields(U, len) {
  const k = 1.5 * (0.05 * U) ** 2, w = Math.sqrt(k) / (0.09 ** 0.25 * len * 1e-3);
  const field = (name, cls, dim, value, wall, inlet) => head(cls, name, '0/fluid') + `dimensions ${dim};
internalField uniform ${value};
boundaryField
{
    ".*" { ${wall} }
    inlet { ${inlet} }
    outlet { type inletOutlet; inletValue uniform ${value}; value uniform ${value}; }
    "sym.*" { type symmetryPlane; }
}
`;
  return {
    '0.regions/fluid/k': field('k', 'volScalarField', '[0 2 -2 0 0 0 0]', k.toExponential(4), `type kqRWallFunction; value uniform ${k.toExponential(4)};`, `type fixedValue; value uniform ${k.toExponential(4)};`),
    '0.regions/fluid/omega': field('omega', 'volScalarField', '[0 0 -1 0 0 0 0]', w.toExponential(4), `type omegaWallFunction; value uniform ${w.toExponential(4)};`, `type fixedValue; value uniform ${w.toExponential(4)};`),
    '0.regions/fluid/nut': field('nut', 'volScalarField', '[0 2 -1 0 0 0 0]', '0', 'type nutUSpaldingWallFunction; value uniform 0;', 'type calculated; value uniform 0;'),
    '0.regions/fluid/alphat': field('alphat', 'volScalarField', '[1 -1 -1 0 0 0 0]', '0', 'type compressible::alphatJayatillekeWallFunction; Prt 0.85; value uniform 0;', 'type calculated; value uniform 0;'),
  };
}
