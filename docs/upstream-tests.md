# Upstream merge requests, tested on our cases (not posted)

Our tests of OpenCFD's open draft merge requests for implicit conjugate heat transfer coupling, with the reproducer
`node validation/implicit-repro.js develop|mrtest`: the default plate-fin channel (air over aluminium, the heater's
flux on the base underside, laminar, 47k cells), `chtMultiRegionSimpleFoam` with `useImplicit true` on both sides of
the fluid–solid interface (`turbulentTemperatureRadCoupledMixed`), against the same case coupled explicitly
(segregated). Trees built by cfd/openfoam (`build.sh`, `mrtest.sh`), 13 Nov 2026.

## Without the drafts: develop `0d268a7ddd` (+ our residual stop)

| Run | Ran | Iterations | Energy balance | Worst difference from segregated |
|---|---|---|---|---|
| segregated, 4 processes | yes | 246 | −0.17% | (reference) |
| implicit, 1 process | yes | 242 | **−10.73%** | **11.2%** |
| implicit, 4 processes, regions decomposed separately | no: "The number of faces on either side of the coupled patch 4 are not the same…" | | | |

## With !910, !902 and !920 merged onto it

!910 (`675f54b729`) conflicts with today's develop only in `fvMatrix.C`'s copyright header (develop added one line,
the draft another; both kept). !902 (`f69e567fd9`) and !920 (`642df84484`) merge cleanly.

| Run | Ran | Iterations | Energy balance | Worst difference from segregated |
|---|---|---|---|---|
| segregated, 4 processes | yes | 245 | −0.17% | (reference) |
| implicit, 1 process | yes | 242 | **−0.16%** | **0.00%** |
| implicit, 4 processes, separate decomposition | no: the same error (expected: it needs !902's method) | | | |
| implicit, 4 processes, `method multiRegionCoupled` (!902) | **yes** | 242 | **−0.16%** | **0.00%** |

## With !910 and !902 only (!920 left out)

The same results as with all three: energy −0.16% and no difference from segregated on 1 and on 4 processes. So on
this case **!910 is what fixes the energy imbalance**, **!902 is what lets it run in parallel**, and !920 changes
nothing we can see (our case has no non-orthogonal correctors, which !920 is about).

## What we'd report, when ready

- **!910**: fixes the imbalance on a steady air-on-aluminium channel (−10.73% → −0.16%, identical to explicit
  coupling); a one-line copyright conflict with current develop in `fvMatrix.C`.
- **!902**: `multiRegionCoupled` decomposition makes the implicit case run on 4 ranks with results identical to the
  serial run.
- Iterations: implicit coupling converged in 242 iterations against 245 segregated on this laminar case, so it isn't
  a speed-up here; its value is robustness where the segregated coupling struggles (high conductivity ratios,
  stiff interfaces), which this case doesn't test.

Not yet tested: a case with non-orthogonal correctors (for !920), liquids, a transient (`chtMultiRegionFoam`), and
the drafts' own tutorials.
