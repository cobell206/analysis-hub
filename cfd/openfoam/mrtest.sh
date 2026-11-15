#!/bin/bash
# A second tree (a git worktree of the same clone) for testing upstream merge requests on top of our integration
# branch, so the main build (OpenFOAM-develop, which the app runs) is never disturbed. Usage: mrtest.sh 910 902 920
# Builds /opt/OpenFOAM/OpenFOAM-mrtest at branch test/mrs = analysis/integration + each MR's head merged in.
set -e
cd /opt/OpenFOAM/OpenFOAM-develop
git config user.name "laptop-analysis"; git config user.email "noreply@localhost"
for n in "$@"; do git fetch --quiet origin "refs/merge-requests/$n/head:mr-$n"; done
[ -d /opt/OpenFOAM/OpenFOAM-mrtest ] || git worktree add --quiet -f /opt/OpenFOAM/OpenFOAM-mrtest analysis/integration
cd /opt/OpenFOAM/OpenFOAM-mrtest
git checkout --quiet -- etc/config.sh/scotch 2>/dev/null || true
git checkout --quiet -B test/mrs analysis/integration
for n in "$@"; do
  if git merge --quiet --no-edit "mr-$n" >/dev/null 2>&1; then echo "merged !$n ($(git log -1 --format=%h mr-$n))"
  elif python3 /scripts/resolve-copyright.py $(git diff --name-only --diff-filter=U); then
    git add -A && git commit --quiet --no-edit && echo "merged !$n ($(git log -1 --format=%h mr-$n)), copyright-line conflicts resolved"
  else echo "!$n does not merge cleanly onto develop + our branches:"; git diff --name-only --diff-filter=U; git merge --abort; exit 1; fi
done
sed -i 's/^SCOTCH_VERSION=.*/SCOTCH_VERSION=scotch-system/' etc/config.sh/scotch
grep -q '^export WM_MPLIB=SYSTEMOPENMPI' etc/prefs.sh 2>/dev/null || echo 'export WM_MPLIB=SYSTEMOPENMPI' >> etc/prefs.sh
set +e; . etc/bashrc; set -e
export WM_NCOMPPROCS=${JOBS:-6}
# wmake's own tools, every library, but only the programs our cases run
./wmake/src/Allmake >/dev/null
/usr/bin/time -f "libraries built in %e s" ./src/Allwmake -s -q 2>&1 | tail -10
for app in utilities/mesh/generation/blockMesh utilities/mesh/manipulation/splitMeshRegions \
           utilities/parallelProcessing/decomposePar utilities/parallelProcessing/reconstructPar; do
  wmake -s "applications/$app" 2>&1 | tail -3
done
wmake -s -all applications/solvers/heatTransfer/chtMultiRegionFoam 2>&1 | tail -3
echo "OK $(git rev-parse --short HEAD)" > /opt/OpenFOAM/BUILT-mrtest
