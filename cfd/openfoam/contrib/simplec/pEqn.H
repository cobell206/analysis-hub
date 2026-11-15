// chtMultiRegionSimpleFoam's fluid pressure equation with SIMPLEC (`consistent yes` in the region's SIMPLE dict), in
// the form rhoSimpleFoam and simpleFoam use: rAtU = 1/(1/rAU − H1) on the pressure gradient. Without consistent it is
// the original SIMPLE equation, term for term.
{
    const bool consistent = mesh.solutionDict().subDict("SIMPLE").getOrDefault("consistent", false);
    volScalarField rAU("rAU", 1.0/UEqn.A());
    volScalarField rAtU("rAtU", rAU);
    if (consistent)
    {
        rAtU = 1.0/(1.0/rAU - UEqn.H1());
    }
    surfaceScalarField rhorAUf("rhorAUf", fvc::interpolate(rho*rAU));
    surfaceScalarField rhorAtUf("rhorAtUf", fvc::interpolate(rho*rAtU));
    volVectorField HbyA(constrainHbyA(rAU*UEqn.H(), U, p_rgh));

    surfaceScalarField phig(-rhorAtUf*ghf*fvc::snGrad(rho)*mesh.magSf());

    surfaceScalarField phiHbyA
    (
        "phiHbyA",
        fvc::flux(rho*HbyA)
    );

    MRF.makeRelative(fvc::interpolate(rho), phiHbyA);

    bool closedVolume = adjustPhi(phiHbyA, U, p_rgh);

    if (consistent)
    {
        phiHbyA += (rhorAtUf - rhorAUf)*fvc::snGrad(p_rgh)*mesh.magSf();
        // the same face-to-cell reconstruction the velocity correction below uses, so the two cancel at convergence
        HbyA -= (rAU - rAtU)*fvc::reconstruct(fvc::snGrad(p_rgh)*mesh.magSf());
    }

    phiHbyA += phig;

    // Update the pressure BCs to ensure flux consistency
    constrainPressure(p_rgh, rho, U, phiHbyA, rhorAtUf, MRF);

    dimensionedScalar compressibility = fvc::domainIntegrate(psi);
    bool compressible = (compressibility.value() > SMALL);

    for (int nonOrth=0; nonOrth<=nNonOrthCorr; nonOrth++)
    {
        fvScalarMatrix p_rghEqn
        (
            fvm::laplacian(rhorAtUf, p_rgh) == fvc::div(phiHbyA)
        );

        p_rghEqn.setReference(pRefCell, getRefCellValue(p_rgh, pRefCell));

        p_rghEqn.solve();

        if (nonOrth == nNonOrthCorr)
        {
            phi = phiHbyA - p_rghEqn.flux();
            p_rgh.relax();
            U = HbyA + rAtU*fvc::reconstruct((phig - p_rghEqn.flux())/rhorAtUf);
            U.correctBoundaryConditions();
            fvOptions.correct(U);
        }
    }

    p = p_rgh + rho*gh;

    #include "continuityErrs.H"

    if (closedVolume)
    {
        if (!compressible)
        {
            p += dimensionedScalar
            (
                "p",
                p.dimensions(),
                pRefValue - getRefCellValue(p, pRefCell)
            );
        }
        else
        {
            p += (initialMass - fvc::domainIntegrate(psi*p))
                /compressibility;
        }
        p_rgh = p - rho*gh;
    }

    rho = thermo.rho();
    rho.clamp_range(rhoMin[i], rhoMax[i]);
    rho.relax();

    Info<< "Min/max rho:" << min(rho).value() << ' '
        << max(rho).value() << endl;
}
