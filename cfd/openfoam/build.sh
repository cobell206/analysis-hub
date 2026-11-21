#!/bin/bash
# Clone (once) and build OpenFOAM at a ref: a branch (develop), a commit, or a merge request (mr/910 fetches
# refs/merge-requests/910/head). Incremental: wmake rebuilds what the checkout changed. System OpenMPI and Scotch.
# Run in the analysis/openfoam-build image with the openfoam-develop volume at /opt/OpenFOAM. NOFETCH=1 skips the fetch.
set -e
REF=${1:-develop}
cd /opt/OpenFOAM
if [ ! -d OpenFOAM-develop/.git ]; then
  git clone --filter=blob:none --branch develop https://gitlab.com/openfoam/core/openfoam.git OpenFOAM-develop
fi
cd OpenFOAM-develop
[ -n "$NOFETCH" ] || git fetch --quiet origin develop
case "$REF" in
  mr/*) n=${REF#mr/}; git fetch --quiet origin "refs/merge-requests/$n/head:mr-$n" && git checkout --quiet "mr-$n" ;;
  *) git checkout --quiet "$REF" && { git symbolic-ref -q HEAD >/dev/null && git merge --quiet --ff-only "origin/$REF" 2>/dev/null || true; } ;;
esac
echo "building $(git log -1 --format='%h %cd %s' --date=short)"
# system Scotch and OpenMPI; nothing from ThirdParty
sed -i 's/^SCOTCH_VERSION=.*/SCOTCH_VERSION=scotch-system/' etc/config.sh/scotch
grep -q '^export WM_MPLIB=SYSTEMOPENMPI' etc/prefs.sh 2>/dev/null || echo 'export WM_MPLIB=SYSTEMOPENMPI' >> etc/prefs.sh
set +e; . etc/bashrc; set -e
export WM_NCOMPPROCS=${JOBS:-6}
/usr/bin/time -f "built in %e s, peak %M kB" ./Allwmake -s -l -q 2>&1 | tail -25
echo "OK $(git rev-parse --short HEAD)" > /opt/OpenFOAM/BUILT
