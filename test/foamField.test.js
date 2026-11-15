// The OpenFOAM field reader (server/cfd/foamField.js) the CFD check's pictures rest on: ascii and binary lists,
// the uniform forms, vectors, and the patches. `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFoam } from '../server/cfd/foamField.js';

const head = (format) => `FoamFile\n{\n    version 2.0;\n    format ${format};\n    class volScalarField;\n    object T;\n}\n// * * //\n\ndimensions [0 0 0 1 0 0 0];\n\n`;

test('ascii field: a nonuniform list, a uniform patch, an N{value} patch, a vector patch', () => {
  const d = parseFoam(Buffer.from(`${head('ascii')}internalField nonuniform List<scalar> 3(300 301.5 302);
boundaryField
{
    inlet { type fixedValue; value uniform 298.15; }
    "sym.*" { type symmetryPlane; }
    bottom { type externalWallHeatFluxTemperature; mode flux; q uniform 1200; value nonuniform List<scalar> 4{305}; }
    centres { type calculated; value nonuniform List<vector> 2((0 0.001 0.002) (1e-3 2e-3 3e-3)); }
}
`));
  assert.deepEqual([...d.internalField[1]], [300, 301.5, 302]);
  assert.deepEqual(d.boundaryField.inlet.value, ['uniform', '298.15']);
  assert.deepEqual([...d.boundaryField.bottom.value[1]], [305, 305, 305, 305]);
  assert.deepEqual([...d.boundaryField.centres.value[1]], [0, 0.001, 0.002, 0.001, 0.002, 0.003]);
  assert.equal(d.boundaryField['sym.*'].type[0], 'symmetryPlane');
});

test('binary field: raw doubles between the parentheses, read past bytes that look like syntax', () => {
  // values whose bytes include ';', '(' , ')' and '}' (0x3b, 0x28, 0x29, 0x7d), so a text scan would trip on them
  const vals = [1.5, -2.25, 0x3b28297d / 7, 4e-300], raw = Buffer.alloc(vals.length * 8);
  vals.forEach((v, i) => raw.writeDoubleLE(v, i * 8));
  const vec = Buffer.alloc(24); [0.1, 0.2, 0.3].forEach((v, i) => vec.writeDoubleLE(v, i * 8));
  const buf = Buffer.concat([
    Buffer.from(`${head('binary')}internalField nonuniform List<scalar> \n${vals.length}\n(`), raw,
    Buffer.from(`)\n;\nboundaryField\n{\n    wall { type calculated; value nonuniform List<vector> \n1\n(`), vec,
    Buffer.from(')\n;\n    }\n    empty0 { type calculated; value nonuniform List<scalar> 0(); }\n}\n'),
  ]);
  const d = parseFoam(buf);
  assert.deepEqual([...d.internalField[1]], vals);
  assert.deepEqual([...d.boundaryField.wall.value[1]], [0.1, 0.2, 0.3]);
  assert.equal(d.boundaryField.empty0.value[1].length, 0);
});
