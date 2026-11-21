#!/usr/bin/env python3
"""Applies one of our changes to an OpenFOAM source tree (run inside the build container, in OpenFOAM-develop).
   residual-control: multiRegionResidualControl.H, included in chtMultiRegionSimpleFoam's loop before its write.
   simplec: SIMPLEC (`consistent yes`) in chtMultiRegionSimpleFoam's fluid pressure equation.
   limited-grad: cellLimitedGrad finds each cell's limiter in one pass over the cells."""
import shutil, subprocess, sys, re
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
elif which == 'limited-grad':
    # Our files replace upstream's whole, so stop if upstream has changed them since ours were written.
    d = 'src/finiteVolume/finiteVolume/gradSchemes/limitedGradSchemes/cellLimitedGrad'
    for name, written_on in (('cellLimitedGrad.C', '7c85c92b0fdbf80d5d126e7fd0f571a037e4629a'),
                             ('cellLimitedGrad.H', 'c7db353e094ef47035c8eda1a449aa98e722e112')):
        found = subprocess.check_output(['git', 'hash-object', f'{d}/{name}'], text=True).strip()
        assert found == written_on, f'{name} has changed upstream: redo the change on the new file'
        shutil.copy(f'/scripts/contrib/limited-grad/{name}', f'{d}/{name}')
else:
    sys.exit(f'unknown change {which}')
print('applied', which)
