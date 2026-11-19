// Reads the boundary of the binary polyMesh that the CAD cases write. Compact faces store the offsets
// first and the flat list of point labels second. Only boundary faces are decoded.
import fs from 'node:fs';
import path from 'node:path';
import { parseFoam } from './foamField.js';

function meshFile(dir, name, cls) {
  const buf = fs.readFileSync(path.join(dir, name));
  const head = /FoamFile\s*\{([^}]+)\}/.exec(buf.toString('latin1', 0, 4096));
  if (!head || !new RegExp(`\\bclass\\s+${cls};`).test(head[1])
      || !/\barch\s+"LSB;label=32;scalar=64";/.test(head[1])) {
    throw new Error(`Unsupported OpenFOAM polyMesh ${name} in ${dir}.`);
  }
  return { buf, start: head.index + head[0].length, binary: /\bformat\s+binary;/.test(head[1]) };
}

function listHeader(buf, at) {
  const prefix = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(\d+)\s*\(/.exec(buf.toString('latin1', at, at + 4096));
  if (!prefix) throw new Error(`Expected an OpenFOAM mesh list at byte ${at}.`);
  return { count: +prefix[1], start: at + prefix[0].length };
}

function binaryList(file, width, at = file.start) {
  const { buf, binary } = file, { count, start } = listHeader(buf, at);
  const end = start + count * width;
  if (!binary || buf[end] !== 41) throw new Error(`Invalid binary OpenFOAM mesh list at byte ${start}.`);
  return { count, start, next: end + 1 };
}

export function readMeshPoints(dir) {
  const file = meshFile(dir, 'points', '(?:vectorField|pointField)');
  const { count, start } = binaryList(file, 24), points = new Float64Array(3 * count);
  for (let i = 0; i < points.length; i++) points[i] = file.buf.readDoubleLE(start + 8 * i);
  return points;
}

export function readMeshPatches(dir) {
  const { buf, start } = meshFile(dir, 'boundary', 'polyBoundaryMesh');
  const list = listHeader(buf, start), end = buf.lastIndexOf('\n)');
  if (end < list.start) throw new Error(`Invalid OpenFOAM boundary patches in ${dir}.`);
  const entries = parseFoam(Buffer.from(`patches {${buf.toString('latin1', list.start, end)}}`)).patches;
  const patches = Object.entries(entries).map(([name, patch]) => ({
    name, count: +patch.nFaces?.[0], start: +patch.startFace?.[0],
  }));
  if (patches.length !== list.count || patches.some((p) =>
    !Number.isInteger(p.count) || p.count < 0 || !Number.isInteger(p.start) || p.start < 0)) {
    throw new Error(`Invalid OpenFOAM boundary patches in ${dir}.`);
  }
  return patches;
}

export function readBoundaryMesh(dir, points = readMeshPoints(dir), patches = readMeshPatches(dir)) {
  const faces = meshFile(dir, 'faces', 'faceCompactList'), owner = meshFile(dir, 'owner', 'labelList');
  const offsets = binaryList(faces, 4), labels = binaryList(faces, 4, offsets.next), owners = binaryList(owner, 4);
  const faceOffset = (i) => faces.buf.readInt32LE(offsets.start + 4 * i);
  const facePoint = (i) => faces.buf.readInt32LE(labels.start + 4 * i);
  const faceOwner = (i) => owner.buf.readInt32LE(owners.start + 4 * i);
  if (offsets.count !== owners.count + 1 || faceOffset(owners.count) !== labels.count
      || patches.some((p) => p.start + p.count > owners.count)) {
    throw new Error(`Inconsistent OpenFOAM mesh topology in ${dir}.`);
  }
  return { points, patches, faceOffset, facePoint, faceOwner };
}
