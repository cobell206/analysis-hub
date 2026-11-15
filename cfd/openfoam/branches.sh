#!/bin/bash
# Our changes as branches on develop, built as the integration of both (what server/cfd runs), with the patches
# exported to /scripts/patches for offering upstream. Run in analysis/openfoam-build with the openfoam-develop volume.
set -e
cd /opt/OpenFOAM/OpenFOAM-develop
git config user.name "laptop-analysis"; git config user.email "noreply@localhost"
git checkout --quiet -- etc/config.sh/scotch 2>/dev/null || true   # build.sh's local edit, not part of any branch
git fetch --quiet origin develop
mk() { git checkout --quiet -B "analysis/$1" origin/develop; python3 /scripts/contrib/apply.py "$1"; git add -A applications; git commit --quiet -m "$2"; }
mk residual-control "ENH: chtMultiRegionSimpleFoam: residualControl across all regions (#3555)"
mk simplec "ENH: chtMultiRegionSimpleFoam: SIMPLEC (consistent) pressure-velocity coupling for fluid regions"
git checkout --quiet -B analysis/integration origin/develop
git merge --quiet --no-edit analysis/residual-control analysis/simplec
mkdir -p /scripts/patches && rm -f /scripts/patches/*.patch
git format-patch --quiet -o /scripts/patches origin/develop..analysis/residual-control
git format-patch --quiet -o /scripts/patches --start-number 2 origin/develop..analysis/simplec
ls /scripts/patches
