# OpenFOAM on a laptop: where the time goes, and what could go upstream

The question: is the CFD tier doing more work than it needs to, using the best solvers it could, and getting to a
steady state as fast as it could? Measured on our heat sink cases (docs/validation.md) on an Apple M5 (4 performance
and 6 efficiency cores, 10 GB to Docker): first with OpenFOAM v2506 (the measurements below), then again on OpenCFD's
`develop` branch, built here (cfd/openfoam), where our changes now live and where anything offered upstream has to
work.

## On develop (13 Nov 2026, `0d268a7ddd`, API 2609)

`node validation/develop-check.js`: each case three ways on 4 processes: stock SIMPLE to a fixed 600 iterations
(every case has converged by 250, so this is the reference), with our residual stop, and with the stop and SIMPLEC
(U 0.7, p_rgh 1.0).

| Case | Run | Iterations | Solver time | Worst difference from stock-600 | Key rise (°C) | v2506 (°C) |
|---|---|---|---|---|---|---|
| Channel (47k cells) | stock, 600 iterations | 600 | 10.6 s | (reference) | 15.195 | 15.19 |
| | residual stop | 245 | 5.9 s | 0.001% | 15.195 | |
| | stop + SIMPLEC | 208 | 5.1 s | 0.022% | 15.194 | |
| Cold plate (47k cells) | stock, 600 iterations | 600 | 15.6 s | (reference) | 4.838 | 4.838 |
| | residual stop | 333 | 8.6 s | 0.001% | 4.838 | |
| | stop + SIMPLEC | 228 | 7.6 s | 0.009% | 4.838 | |
| Half sink (299k cells) | stock, 600 iterations | 600 | 65.1 s | (reference) | 22.024 | 22.02 |
| | residual stop | 179 | 26.6 s | 0.000% | 22.024 | |
| | stop + SIMPLEC | 3000, never stopped | 380.5 s | 0.006% | 22.023 | |

- **develop gives v2506's answers** to four figures on all three cases.
- **The residual stop works on all three**: 179–333 iterations, the same answer to 0.001%, 2–2.4× faster than even a
  600-iteration stock run and 9.4× faster than the 3000-iteration runs we used to do.
- **SIMPLEC isn't ready.** On the half sink it converges everything else (streamwise velocity 7·10⁻⁸, energy
  5·10⁻⁸), but its cross-flow velocity residual levels off at 1.1·10⁻⁵, where SIMPLE takes it to 4·10⁻⁷. That
  left the 10⁻⁵ tolerance unmet here; on v2506 with 8 processes it dipped to 9.9·10⁻⁶ at iteration 109 and stopped,
  which is luck, not convergence. A correct SIMPLEC leaves no such floor (ours reaches 5·10⁻⁸ on the single channel),
  so there is still an inconsistency in the implementation that shows only on the multi-channel mesh. The app's
  CFD check uses SIMPLE with the residual stop.

## Where the time goes: profiling (13 Nov 2026, develop)

OpenFOAM's own profiling (`profiling { active true; }` in controlDict), each case as the app runs it, averaged over
the processes.

| Share of the run | Channel check (CHT, laminar, 47k cells, 4 processes, 5.9 s) | Open sink in its duct (simpleFoam, k-ω SST, 180k cells, 8 processes, 53 s) |
|---|---|---|
| Solid energy (PCG) | **41%**: 130–145 PCG iterations every outer iteration | — |
| Pressure (GAMG) | 15%, nearly all in the coarsest level's PCG | 15%, likewise |
| Velocity, fluid energy | 6% | 15% |
| k, ω | — | 7% |
| Everything else (assembly, thermo, the interface coupling, function objects, waiting) | 37% | **63%** |

What changed something, all with the same answer:

- **The solid's energy by GAMG** instead of PCG: 2.45 → 0.92 s of solid solve, the channel check 5.8 → 4.5 s (−22%);
  the half sink −15% (1 process); the copper cold plate no different (its solid is easy for either). Same answer to
  7 figures in every monitor. Now the default (`server/cfd/common.js` TUNE).
- **The open-sink case stops on its answers** (`server/cfd/run.js` settledAt, `ductFields.js` ductSettle): the means
  of the floor-tap pressure drop and the middle channel's velocity over successive 100-iteration windows within 0.05%.
  The residual stop had let identical cases run 430–720 iterations on 8 processes, and on 2 processes 13 of the
  first 19 sweep points ran to the 1200 cap. Replayed over those 19 histories the settle test uses 3.5× fewer
  iterations, the answers within 0.24% (pressure drop) and 0.15% (velocity) of the 1200-iteration ones.
- **4 processes, not 8, for the open sink**: 84–88 ms per iteration on 4, 6 or 8 (the efficiency cores add nothing).
  One process: 324 core-ms per iteration against 336 on four, so running cases serially side by side would save only
  ~4% more.

What didn't: the GAMG coarsest level gathered on one processor (`processorAgglomerator masterCoarsest`), solved
directly there (`directSolveCoarsest`), or to a looser tolerance: no change on either case.

Not yet known: what is inside "everything else" (a sampling profiler would tell: callgrind or perf in the container,
serially, on a few iterations).

## The v2506 measurements

Every variant below is judged against the stock `chtMultiRegionSimpleFoam` run to a fixed 2000 (channel) or 3000
(half sink) iterations: its wall time and the largest difference in any monitored result (temperature rises,
pressure drop). `node validation/foam-speed.js channel|sink` reruns it on develop.

## What we found

### 1. The stock run does 8–15 times the iterations it needs

`chtMultiRegionSimpleFoam` has no convergence test: its loop is `while (runTime.loop())`, so it always runs to
`endTime`. The single-region `simpleFoam` and `buoyantSimpleFoam` stop on `residualControl`; the multi-region solver
doesn't read it. On our cases every monitored result is within 0.1% of its final value by iteration 100–190, the
residuals are below 10⁻⁶ by 200 and at their floor by 500, and the runs went on to 2000–3000.

That waste was ours (we set `endTime`), but the solver gives no way to avoid it short of guessing the count, or
chaining `runTimeControl` function objects across regions (one region per object; we didn't try it). Still so on
develop. Upstream issue #3555 (May 2026, open, labelled for a community contribution) asks for exactly this, proposing
`regionSimpleControl` and `multiRegionSimpleControl` classes.

### 2. SIMPLEC isn't available to the conjugate solvers

ESI's `simpleFoam` and `rhoSimpleFoam` take `consistent yes` (SIMPLEC: the pressure equation uses
rAtU = 1/(1/rAU − H1), so pressure needs no under-relaxation and velocity can take 0.9). Neither
`chtMultiRegionSimpleFoam` nor `buoyantSimpleFoam` has it.

### 3. The implicit (one-matrix) energy coupling: faster, but not usable here

v2506 can solve every region's energy in one matrix (`useImplicit true` on the interface condition,
`turbulentTemperatureRadCoupledMixed`). On our channel it converged in fewer iterations (134 with SIMPLEC) but:

- it **won't run in parallel** with regions decomposed separately: "The number of faces on either side of the coupled
  patch are not the same … use decomposition preserving implicit patches on a single processor". Each region is
  decomposed on its own, so the two sides of an interface face land on different processors;
- run serially, it **converged to a solution that loses 10.7% of the heat**: the coolant carried out 10.7% less than
  the heater put in (every segregated run balances to 0.16%), and temperatures came out 10% low. We haven't isolated
  whether that is a defect in the steady solver's implicit path or a combination it doesn't support (our heater is an
  `externalWallHeatFluxTemperature` flux condition on the solid).

Both reproduce on develop (`node validation/implicit-repro.js develop`): −10.73% energy balance and 11.2% off on one
process, and the same decomposition error on four. Three open draft merge requests address this: !910 (energy across
an interface between regions of different Cp, our case: air on aluminium), !902 (a `multiRegionCoupled`
decomposition that keeps interface face pairs together) and !920 (the coupled solid assembly). Our test of them is in
docs/upstream-tests.md.

### 4. Eight processes are slower than four on this laptop

Same case, same iterations (245), channel (47k cells):

| Processes | Solver time | Per iteration |
|---|---|---|
| 1 | 19.6 s | 80 ms |
| 2 | 10.3 s | 42 ms |
| 4 | 5.8 s | 24 ms |
| 8 | 6.6 s | 27 ms |

Past the four performance cores, the efficiency cores hold the others back (scotch splits the cells evenly; the
slowest domain sets the pace).

### The measurements

**Channel (47k cells):**

| Variant | Iterations | Solver time | Worst difference from the stock run |
|---|---|---|---|
| Stock, fixed 2000 iterations (8 processes) | 2000 | 32.9 s | (reference) |
| Residual stop (SIMPLE, 8 processes) | 245 | 6.5 s | 0.001% |
| Residual stop + SIMPLEC (U 0.9, p_rgh 1.0; 8 processes) | 207 | 5.4 s | 0.04% |
| Residual stop + SIMPLEC (U 0.9), 4 processes | 205 | 4.9 s | 0.04% |
| Residual stop + SIMPLEC (U 0.7), 4 processes | 209 | 5.0 s | 0.02% |
| Residual stop, SIMPLE, 4 processes | 245 | 5.6 s | 0.001% |
| Implicit energy coupling, 1 process | 242 | 24.1 s | **11%** (energy not conserved) |
| Implicit + SIMPLEC, 1 process | 134 | 11.3 s | **11%** |
| Stock settings in parallel with implicit coupling | | fails | |

(Residual stop: initial residuals of U and p_rgh under 10⁻⁵, of h in both regions under 10⁻⁶.)

**Half sink with its real source (299k cells):**

| Variant | Iterations | Solver time | Worst difference from the stock run |
|---|---|---|---|
| Stock, fixed 3000 iterations (8 processes) | 3000 | 245 s | (reference) |
| Residual stop (SIMPLE, 8 processes) | 179 | 26.0 s | 0.000% |
| Residual stop (SIMPLE, 4 processes) | 179 | 27.3 s | 0.000% |
| Residual stop + SIMPLEC (U 0.9, p_rgh 1.0) | 3000, never converged | 400 s | residuals stall from iteration ~100 |
| Residual stop + SIMPLEC (U 0.7, p_rgh 1.0; 8 processes) | 109 | **17.4 s** | 0.007% |

**From 245 s to 17 s, the same answer: 14× on the half sink, 6.6× on the channel.** The residual stop is most of it
(9.4×); SIMPLEC, at a moderate velocity relaxation, another 1.5× on the half sink and 1.1× on the channel. At
0.9 it stalls on the half sink: the residuals drop faster than SIMPLE's for 100 iterations, then sit in a limit
cycle (cross-flow velocity 6·10⁻⁴, p_rgh 1.2·10⁻⁵). The high-aspect cells of the graded gaps and leading edges are
the likely cause. At 0.7 it converges on all three cases (channel, liquid cold plate, half sink).

The liquid cold plate (47k cells), with the settings the page uses: 228 iterations, 6.9 s in all, results identical
to the stock run's to four figures.

## What we changed

Two branches on OpenCFD's develop (cfd/openfoam: `branches.sh` builds them, `patches/` holds them):

1. **`analysis/residual-control`**: `multiRegionResidualControl.H`, included in `chtMultiRegionSimpleFoam`'s loop
   before it writes: each region's `SIMPLE { residualControl { … } }`, checked after every iteration with the same
   `solutionControl::maxResidual` the single-region solvers use; when every listed field of every region is under its
   tolerance, write and stop. 96 lines.
2. **`analysis/simplec`**: `consistent yes` in a fluid region's `SIMPLE` dict. One detail matters: the correction to
   HbyA must use the same face-to-cell reconstruction as the velocity update (`fvc::reconstruct(snGrad(p_rgh)·|S|)`,
   not `fvc::grad(p_rgh)`): with `fvc::grad`, as in `rhoSimpleFoam`'s non-buoyant form, the momentum residual
   stalls at 7·10⁻⁴ for ever. With that fixed it still leaves a floor on the multi-channel mesh (above); not ready.

`analysis/integration` merges both onto develop; the app runs it. Its CFD check uses SIMPLE with the residual stop on
4 processes (`server/cfd/compare.js` FAST): about 7 s in all, meshing included, instead of about 40.

## What could go upstream

In the order we'd offer them (OpenCFD's GitLab, against develop):

1. **The residual stop, on issue #3555.** Ready: 96 lines, tested on three cases on develop, 5–9× shorter runs with
   the same answer. The issue proposes a class-based design (`multiRegionSimpleControl`); ours is the smallest working
   version, so the useful offer is the patch and the measurements on the issue, to fold into whichever design the
   maintainers want, rather than a competing merge request. docs/upstream-drafts.md has the text.
2. **Test results for !910, !902 and !920** with our reproducer: whether they fix the energy imbalance and let the
   coupled case run in parallel, and how fast it then is. docs/upstream-tests.md.
3. **SIMPLEC for `chtMultiRegionSimpleFoam`**, once the residual floor on the multi-channel mesh is found. Not before.
4. **A validated forced-convection heat sink tutorial**: the parametric blockMesh generator for a plate-fin channel
   and a half sink, laminar, with Teertstra's data and the mesh study. The tutorials have no forced-convection heat
   sink with validation.

What we would not offer: a block-coupled pressure–velocity solver. foam-extend has one (`pUCoupledFoam`) and it
converges in far fewer outer iterations, but porting it is a large project, and at ~200 iterations our laminar cases
are already cheap; the fixed iteration count was the real cost.

## Faster still, for us

- A warm start: our solver's temperature field as the CFD's initial temperatures (`mapFields`, or setting the
  internal field per region). Untested; the temperature fields converge last.
- `frozenFlow` (in develop): once the flow has converged, iterate the energy alone. Little to gain here, as flow
  and energy converge together at ~200 iterations; more in turbulent cases.
- Weighted decomposition so efficiency cores take smaller domains, to use more than four cores on large meshes:
  `processorWeights` for the simple and hierarchical methods was merged in August (!873) and is on develop.
