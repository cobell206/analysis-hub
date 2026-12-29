# Third-party notices

The [MIT license](LICENSE) covers the original work in this repository, except for the files below. The texts in
[LICENSES/](LICENSES/) are the GNU licenses themselves, copied verbatim, and are not covered by it. npm packages are not
included in the repository and keep their own licenses.

## OpenFOAM: GPL-3.0-or-later

- `cfd/openfoam/contrib/`, except `cfd/openfoam/contrib/apply.py`
- `cfd/openfoam/patches/`

Changes to OpenFOAM's `develop` branch (https://gitlab.com/openfoam/core/openfoam), containing or derived from its
source. Copyright the OpenFOAM Foundation, OpenCFD Ltd. and the contributors named in each file; changes copyright 2026
Colin Bell. Full text: [LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt).

`multiRegionResidualControl.H` is a new file written by Colin Bell. Its header and the first patch carry the placeholder
`CONTRIBUTOR-NAME`, to be replaced by his name when it is submitted upstream.

`cfd/openfoam/contrib/apply.py` is Colin Bell's own script that applies these changes to an OpenFOAM tree, and is under
the MIT license.

OpenFOAM itself is not included: `cfd/openfoam/build.sh` downloads and builds it.

## SU2: LGPL-2.1

- `cfd/su2/cases/chtPinArray_2d/`

The 2D pin array case with conjugate heat transfer, by T. Kattmann (Robert Bosch GmbH, 2020), copied unchanged from the
SU2 project: the configuration files from https://github.com/su2code/SU2 and the mesh from
https://github.com/su2code/TestCases. The configuration files name their author and institution; the mesh carries no
notice of its own. The SU2 project's license is the LGPL-2.1 and the TestCases repository's `COPYING` is the same. Full
text: [LICENSES/LGPL-2.1.txt](LICENSES/LGPL-2.1.txt).

These files are provided "as is", without warranty of any kind, to the extent permitted by law (the "No warranty"
sections, 15 and 16, of the license text).

SU2 itself is not included: `cfd/su2/Dockerfile` builds it from a separate download.
