# Third-party notices

The [MIT license](LICENSE) covers this repository except for the files below. npm packages are not included in the
repository and keep their own licenses.

## OpenFOAM: GPL-3.0-or-later

- `cfd/openfoam/contrib/`
- `cfd/openfoam/patches/`

Changes to OpenFOAM's `develop` branch (https://gitlab.com/openfoam/core/openfoam), containing or derived from its
source. Copyright the OpenFOAM Foundation, OpenCFD Ltd. and the contributors named in each file; changes copyright 2026
Colin Bell. Full text: [LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt).

OpenFOAM itself is not included: `cfd/openfoam/build.sh` downloads and builds it.

## SU2: LGPL-2.1

- `cfd/su2/cases/chtPinArray_2d/`

The 2D pin array case with conjugate heat transfer, by T. Kattmann (Robert Bosch GmbH), copied unchanged from the SU2
project: the configuration files from https://github.com/su2code/SU2 and the mesh from
https://github.com/su2code/TestCases. Full text: [LICENSES/LGPL-2.1.txt](LICENSES/LGPL-2.1.txt).

SU2 itself is not included: `cfd/su2/Dockerfile` builds it from a separate download.
