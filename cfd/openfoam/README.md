# OpenFOAM: our build of develop, our changes, and upstream merge requests

The CFD tier runs on OpenCFD's `develop` branch (gitlab.com/openfoam/core/openfoam), built here for native arm64,
not on a release: our changes and our tests of others' are only useful against the code that will become the next
release.

## The pieces

| File | What |
|---|---|
| `Dockerfile` | `analysis/openfoam-build`: Ubuntu 24.04 with the toolchain, system OpenMPI and Scotch. No OpenFOAM in the image. |
| `build.sh` | Clones `develop` into the Docker volume `openfoam-develop` (`/opt/OpenFOAM/OpenFOAM-develop`) and builds it at a ref: `develop`, a commit, `analysis/integration`, or `mr/<n>`. Incremental. |
| `branches.sh` | Our changes as branches on `origin/develop`, their merge `analysis/integration` (what the app runs), and the patches exported to `patches/`. |
| `contrib/` | The changes themselves, applied by `contrib/apply.py`. |
| `resolve-copyright.py` | Resolves merge conflicts that are only copyright lines (both contributors kept). |
| `mrtest.sh` | A second tree (`OpenFOAM-mrtest`, a git worktree) with upstream merge requests merged onto `analysis/integration`, so testing them never disturbs the app's build. |
| `patches/` | `git format-patch` output against `develop`, for offering upstream. |

`server/cfd/run.js` runs every case in `analysis/openfoam-build` with the volume mounted read-only.

## Building

```sh
cd cfd/openfoam
docker build -t analysis/openfoam-build .
# once: clone and build develop (about 1–1.5 h on the M5 with 6 jobs; 10 GB to Docker)
docker run --rm -e JOBS=6 -v openfoam-develop:/opt/OpenFOAM -v "$PWD":/scripts analysis/openfoam-build /scripts/build.sh develop
# our branches on today's develop, then build the integration (only the solver recompiles)
docker run --rm -v openfoam-develop:/opt/OpenFOAM -v "$PWD":/scripts analysis/openfoam-build bash -c '/scripts/branches.sh && /scripts/build.sh analysis/integration'
# upstream merge requests on top, in their own tree
docker run --rm -v openfoam-develop:/opt/OpenFOAM -v "$PWD":/scripts analysis/openfoam-build /scripts/mrtest.sh 910 902 920
```

To move to a newer `develop`: rerun `branches.sh` (it rebuilds the branches on `origin/develop`), then
`build.sh analysis/integration`. To rebuild after changing something in `contrib/` without moving `develop`, pass
`-e NOFETCH=1` to the same command.

## Our changes

1. **`analysis/residual-control`**: `chtMultiRegionSimpleFoam` stops when every region meets the `residualControl` of
   its `SIMPLE` dictionary (same syntax and test as `simpleFoam`). For issue #3555. On our cases it ends the run
   5–9× sooner with the same answer (docs/openfoam-speed.md).
2. **`analysis/simplec`**: `consistent yes` (SIMPLEC) in a fluid region's `SIMPLE` dictionary, with the correction to
   HbyA built from the same face-to-cell reconstruction as the velocity update. **Not ready**: on the multi-channel
   half sink its cross-flow velocity residual levels off at 1.1·10⁻⁵ (SIMPLE reaches 4·10⁻⁷), so an inconsistency
   remains. Inert unless `consistent yes` is set; the app doesn't set it.

3. **`analysis/limited-grad`**: `cellLimited` gradients find each cell's limiter in one pass over the cells, where
   upstream divides once per face and component. Results are identical: forces and residuals match upstream's to
   every printed digit for the minmod (`k` 1 and 0.5), Venkatakrishnan and cubic limiters, on vector and scalar
   fields, serial and on two processes. An iteration of the 1.38M-cell drag case takes 7% less time (1.467 s to
   1.364 s). The GPU offload path (`FOAM_OFFLOAD`) keeps upstream's code.

Before submitting any: the new file's copyright line names its contributor (`CONTRIBUTOR-NAME`), and commits
here carry a placeholder author (`laptop-analysis`); re-author them (`git commit --amend --reset-author`) under the
account that submits.
