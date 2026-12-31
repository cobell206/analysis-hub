// A small L bracket with a rounded inside corner, two wall holes and one arm hole, built as STEP in the solver image.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runContainer } from '../../server/fea/solve.js';

export const IMAGE = process.env.FEA_IMAGE || 'analysis/fea';

// Why the Docker tests can't run here, or false.
export function dockerSkip() {
  for (const image of [IMAGE, 'analysis/openfoam-gmsh']) {
    const probe = spawnSync('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], { encoding: 'utf8' });
    if (probe.error) return 'Docker unavailable';
    if (probe.status) return /no such image|no such object/i.test(probe.stderr) ? `Missing image ${image}` : 'Docker unavailable';
  }
  return false;
}

const script = `SetFactory("OpenCASCADE");
Box(1) = {0,0,0,55,30,5};
Box(2) = {0,0,0,5,30,40};
Box(3) = {4,0,4,7,30,7};
Cylinder(4) = {11,-1,11,0,32,0,6};
fillet() = BooleanDifference{ Volume{3}; Delete; }{ Volume{4}; Delete; };
whole() = BooleanUnion{ Volume{1}; Delete; }{ Volume{2,fillet()}; Delete; };
Cylinder(10) = {-1,8,30,7,0,0,2.5};
Cylinder(11) = {-1,22,30,7,0,0,2.5};
Cylinder(12) = {45,15,-1,0,0,7,4};
BooleanDifference{ Volume{whole()}; Delete; }{ Volume{10,11,12}; Delete; }
Save "source.step";
`;

export async function bracketStep(t) {
  const dir = fs.mkdtempSync('fea-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'build.geo'), script);
  const { code, log } = await runContainer(dir, ['gmsh', '-nopopup', '-parse_and_exit', 'build.geo'], { image: IMAGE });
  if (code) throw new Error(log);
  return fs.readFileSync(path.join(dir, 'source.step'));
}
