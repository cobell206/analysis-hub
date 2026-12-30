#!/bin/sh
# Build the solver image from the local Gmsh image.
set -eu
cd "$(dirname "$0")"
docker build -t analysis/fea .
