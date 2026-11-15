/*---------------------------------------------------------------------------*\
  =========                 |
  \\      /  F ield         | OpenFOAM: The Open Source CFD Toolbox
   \\    /   O peration     |
    \\  /    A nd           | www.openfoam.com
     \\/     M anipulation  |
-------------------------------------------------------------------------------
    Copyright (C) 2026 CONTRIBUTOR-NAME (set before submitting)
-------------------------------------------------------------------------------
License
    This file is part of OpenFOAM.

    OpenFOAM is free software: you can redistribute it and/or modify it
    under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    OpenFOAM is distributed in the hope that it will be useful, but WITHOUT
    ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
    FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License
    for more details.

    You should have received a copy of the GNU General Public License
    along with OpenFOAM.  If not, see <http://www.gnu.org/licenses/>.

Description
    Residual control across all regions of chtMultiRegionSimpleFoam.

    Each region may give a residualControl sub-dictionary in its SIMPLE
    dictionary, with the same syntax simpleFoam reads, e.g. in
    system/<region>/fvSolution:

        SIMPLE
        {
            residualControl
            {
                p_rgh   1e-5;
                U       1e-5;
                h       1e-6;
            }
        }

    After every iteration, the first initial residual of each listed field
    is compared with its tolerance (solutionControl::maxResidual, as
    simpleControl does). When every listed field of every region is below
    its tolerance, the case is written and the run ends. Regions without
    residualControl are not checked; with none anywhere, the run continues
    to endTime as before.

\*---------------------------------------------------------------------------*/

{
    bool checked = false;
    bool achieved = true;

    auto checkRegion = [&](const fvMesh& regionMesh)
    {
        const dictionary* controlsPtr =
            regionMesh.solutionDict().subDict("SIMPLE")
           .findDict("residualControl");

        if (!controlsPtr)
        {
            return;
        }

        const dictionary& solverDict =
            regionMesh.data().solverPerformanceDict();

        for (const entry& solverPerfDictEntry : solverDict)
        {
            scalar tolerance;
            if
            (
                controlsPtr->readIfPresent
                (
                    solverPerfDictEntry.keyword(),
                    tolerance
                )
            )
            {
                checked = true;

                const scalar residual = solutionControl::maxResidual
                (
                    regionMesh,
                    solverPerfDictEntry
                ).first();

                achieved = achieved && (residual < tolerance);
            }
        }
    };

    forAll(fluidRegions, i)
    {
        checkRegion(fluidRegions[i]);
    }
    forAll(solidRegions, i)
    {
        checkRegion(solidRegions[i]);
    }

    if (checked && achieved)
    {
        Info<< nl << "SIMPLE solution converged in all regions in "
            << runTime.timeName() << " iterations" << nl << endl;

        runTime.writeAndEnd();
    }
}


// ************************************************************************* //
