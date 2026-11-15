#!/usr/bin/env python3
"""Applies one of our changes to an OpenFOAM source tree (run inside the build container, in OpenFOAM-develop).
   residual-control: multiRegionResidualControl.H, included in chtMultiRegionSimpleFoam's loop before its write.
   simplec: SIMPLEC (`consistent yes`) in chtMultiRegionSimpleFoam's fluid pressure equation."""
import shutil, sys, re
which = sys.argv[1]
base = 'applications/solvers/heatTransfer/chtMultiRegionFoam/chtMultiRegionSimpleFoam'
if which == 'residual-control':
    shutil.copy('/scripts/contrib/residual-control/multiRegionResidualControl.H', f'{base}/multiRegionResidualControl.H')
    p = f'{base}/chtMultiRegionSimpleFoam.C'; s = open(p).read()
    if '#include "solutionControl.H"' not in s:
        s = s.replace('#include "fvCFD.H"\n', '#include "fvCFD.H"\n#include "solutionControl.H"\n', 1)
    if 'multiRegionResidualControl.H' not in s:
        s, n = re.subn(r'(\n        runTime\.write\(\);)', r'\n        #include "multiRegionResidualControl.H"\n\1', s, count=1)
        assert n == 1, 'write() not found'
    s = s.replace('    Steady-state solver for buoyant, turbulent fluid flow and solid heat\n    conduction with conjugate heat transfer between solid and fluid regions.',
                  '    Steady-state solver for buoyant, turbulent fluid flow and solid heat\n    conduction with conjugate heat transfer between solid and fluid regions.\n\n    Stops when every region meets the residualControl of its SIMPLE\n    dictionary, if any region gives one (multiRegionResidualControl.H).')
    open(p, 'w').write(s)
elif which == 'simplec':
    # the header comment of our pEqn.H is ours, not OpenFOAM style: keep the code, drop the comment lines
    src = open('/scripts/contrib/simplec/pEqn.H').read().split('\n')
    body = '\n'.join(l for l in src if not l.startswith('//')).lstrip('\n')
    open(f'{base}/fluid/pEqn.H', 'w').write(body)
else:
    sys.exit(f'unknown change {which}')
print('applied', which)
