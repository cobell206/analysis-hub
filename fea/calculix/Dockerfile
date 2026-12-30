# Add the static solver and its memory meter to the STEP mesher.
FROM analysis/openfoam-gmsh
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends calculix-ccx time \
 && rm -rf /var/lib/apt/lists/*
