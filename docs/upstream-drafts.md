# Drafts for OpenCFD's GitLab (not posted)

Text to post under your own account, when and if you choose. Each needs your name where marked; the patches are in
`cfd/openfoam/patches/` (their commits carry a placeholder author: `git am` them, then
`git commit --amend --reset-author`).

## Comment on issue #3555, "ENH: Convergence controls for multi-region solvers"

> We needed this for heat sink work and have a minimal working version on current develop (`0d268a7ddd`), in case it
> is useful for the design proposed here.
>
> **What it does.** `chtMultiRegionSimpleFoam` reads `residualControl` from each region's `SIMPLE` dictionary (the
> syntax `simpleFoam` reads). After every iteration it compares the first initial residual of each listed field,
> using `solutionControl::maxResidual` on that region's `solverPerformanceDict()`, the same test
> `simpleControl::criteriaSatisfied()` applies. When every listed field of every region is under its tolerance it
> calls `runTime.writeAndEnd()`. Regions without `residualControl` aren't checked; with none anywhere, behaviour is
> unchanged. One new header (`multiRegionResidualControl.H`, 96 lines with the licence) and two lines in
> `chtMultiRegionSimpleFoam.C`: patch attached.
>
> **Measured** (Apple M5, 4 ranks, laminar, develop `0d268a7ddd`; tolerances U and p_rgh 1e-5, h 1e-6 in fluid and
> solid):
>
> | Case | Cells | Fixed 600 iterations | With residualControl | Largest change in any monitored result |
> |---|---|---|---|---|
> | Plate-fin channel, air on aluminium | 47k | 10.6 s | 245 iterations, 5.9 s | 0.001% |
> | Cold plate channel, water on copper | 47k | 15.6 s | 333 iterations, 8.6 s | 0.001% |
> | Half heat sink with its source, air on aluminium | 299k | 65.1 s | 179 iterations, 26.6 s | 0.000% |
>
> Before this we were running these to 2000–3000 iterations, about 9× longer on the half sink, because there was no
> way to know when to stop.
>
> **Notes for the class-based version.**
> - Each region's `solverPerformanceDict()` already holds what's needed, so this works without changing
>   `simpleControl`; a `multiRegionSimpleControl` could wrap exactly this loop.
> - With implicit coupling (`useImplicit` on the interface) the energy is solved on the assembled matrix; we haven't
>   checked which region's dictionary records `h` then, so the solid's `h` tolerance may not be seen.
> - The check runs once per outer iteration, after the `energyCoupling` loop.
>
> Happy to rework it into `multiRegionSimpleControl` if that's the preferred direction.

Attach: `cfd/openfoam/patches/0001-ENH-chtMultiRegionSimpleFoam-residualControl-across-.patch`, with the
copyright line in `multiRegionResidualControl.H` set to your name first.

## Test reports on !910, !902 and !920

(Filled in from `node validation/implicit-repro.js mrtest`; see docs/upstream-tests.md.)
