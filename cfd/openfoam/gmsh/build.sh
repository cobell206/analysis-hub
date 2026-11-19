#!/bin/sh
# Build the image the CFD server uses for STEP imports.
set -eu
cd "$(dirname "$0")"
docker build -t analysis/openfoam-gmsh .
