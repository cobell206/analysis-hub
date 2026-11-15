#!/bin/bash
# Runs SU2 on a case directory in the analysis/su2 image, capped at N cores (default 2: don't load the machine).
#   cfd/su2/run.sh <case dir> <config> [N]
# e.g. cfd/su2/run.sh cfd/su2/cases/chtPinArray_2d configMaster.cfg 2
set -e
dir=$(cd "$1" && pwd); cfg=$2; n=${3:-2}
exec docker run --rm --cpus="$n" -e OMPI_MCA_osc=^ucx -v "$dir":/case -w /case analysis/su2 \
  bash -c "mpirun --oversubscribe -np $n SU2_CFD $cfg > log.SU2_CFD 2>&1; echo exit \$?"
