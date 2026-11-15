# analysis/su2: SU2 (su2code/SU2, a release tag cloned into ./src) built natively for arm64 Linux, for the pin-fin work:
# its streamwise-periodic incompressible solver with conjugate heat transfer (TestCases/incomp_navierstokes/
# streamwise_periodic). MPI on; the adjoint (AD) builds, TecIO and CGNS off (we write .su2 meshes and read CSV/VTK).
# Built with two compile jobs so it doesn't load the machine. gmsh (Ubuntu's) meshes our own pin geometries: it writes
# SU2's mesh format directly.
#
#   git clone --depth 1 --branch v8.6.0 https://github.com/su2code/SU2.git src
#   docker build -t analysis/su2 .
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential g++ python3 python3-dev git ca-certificates pkg-config \
      openmpi-bin libopenmpi-dev gmsh \
    && rm -rf /var/lib/apt/lists/*
COPY src /src
WORKDIR /src
# meson.py fetches its own meson and ninja (the externals/ submodules) on first use
RUN ./meson.py setup build -Dwith-mpi=enabled -Denable-tecio=false -Denable-cgns=false \
      -Denable-autodiff=false -Denable-directdiff=false --prefix=/opt/su2 --buildtype=release \
    && ./ninja -C build -j 2 install \
    && rm -rf build
# OMPI_MCA_osc=^ucx: Ubuntu's OpenMPI otherwise picks UCX for one-sided windows, which fails in a container
# (MPI_Win_create: invalid window) on one process
ENV PATH=/opt/su2/bin:$PATH PYTHONPATH=/opt/su2/bin SU2_RUN=/opt/su2/bin OMPI_ALLOW_RUN_AS_ROOT=1 OMPI_ALLOW_RUN_AS_ROOT_CONFIRM=1 OMPI_MCA_osc=^ucx
WORKDIR /case
