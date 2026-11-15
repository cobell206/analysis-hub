# The toolchain for OpenFOAM's develop branch (OpenCFD, gitlab.com/openfoam/core/openfoam), native arm64. The source
# and its build live in the named volume openfoam-develop (/opt/OpenFOAM), so switching branches rebuilds only what
# changed. build.sh clones and builds it; server/cfd/run.js runs cases against it.
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential flex libfl-dev bison zlib1g-dev libreadline-dev libncurses-dev \
      libopenmpi-dev openmpi-bin libscotch-dev libptscotch-dev libfftw3-dev \
      git ca-certificates cmake time python3 \
 && rm -rf /var/lib/apt/lists/*
ENV OMPI_ALLOW_RUN_AS_ROOT=1 OMPI_ALLOW_RUN_AS_ROOT_CONFIRM=1
WORKDIR /opt/OpenFOAM
