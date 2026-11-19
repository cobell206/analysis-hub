# Add Gmsh to the OpenFOAM build image for converting STEP parts to STL.
FROM analysis/openfoam-build
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gmsh \
 && rm -rf /var/lib/apt/lists/*
