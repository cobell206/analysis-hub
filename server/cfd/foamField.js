// Reads an OpenFOAM field file (volScalarField, volVectorField), ascii or binary, into plain numbers: the internal
// field and each patch's value. Enough of the format for the fields our cases write (server/cfd), not a general
// dictionary reader: entries are token lists, sub-dictionaries nest, and a List<scalar|vector> is read whole (binary:
// N, then '(' and N·8 or N·24 bytes of little-endian doubles, then ')'; ascii: '(' and N values, or N{value}).
//
//   readField(file) → { internal: Float64Array | number | number[], patches: { name: { type, value } } }
// A vector field's lists are flat: [x0, y0, z0, x1, …]. A uniform value is a number (scalar) or [x, y, z] (vector).
import fs from 'node:fs';

const PUNCT = new Set([...'{}();[]'].map((c) => c.charCodeAt(0)));
const ws = (c) => c === 32 || c === 9 || c === 10 || c === 13;

export function parseFoam(buf) {
  let p = 0;
  const binary = /format\s+binary/.test(buf.toString('latin1', 0, Math.min(buf.length, 4000)));
  const skip = () => {
    for (;;) {
      while (p < buf.length && ws(buf[p])) p++;
      if (buf[p] === 47 && buf[p + 1] === 47) { while (p < buf.length && buf[p] !== 10) p++; continue; }
      if (buf[p] === 47 && buf[p + 1] === 42) { const e = buf.indexOf('*/', p + 2, 'latin1'); p = e < 0 ? buf.length : e + 2; continue; }
      return;
    }
  };
  const token = () => {
    skip();
    if (p >= buf.length) return null;
    const c = buf[p];
    if (PUNCT.has(c)) { p++; return String.fromCharCode(c); }
    if (c === 34) { const e = buf.indexOf('"', p + 1, 'latin1'); const s = buf.toString('latin1', p + 1, e); p = e + 1; return s; }
    const s = p;
    while (p < buf.length && !ws(buf[p]) && !PUNCT.has(buf[p])) p++;
    return buf.toString('latin1', s, p);
  };
  const expect = (t) => { const got = token(); if (got !== t) throw new Error(`OpenFOAM field: expected '${t}', found '${got}' at byte ${p}`); };
  const vector = () => { expect('('); const v = [+token(), +token(), +token()]; expect(')'); return v; };

  // a List<kind>: N, then the values
  const list = (kind) => {
    const width = kind === 'vector' ? 3 : kind === 'scalar' ? 1 : 0;
    if (!width) throw new Error(`OpenFOAM field: List<${kind}> isn't read`);
    const n = +token(), out = new Float64Array(n * width);
    skip();
    if (buf[p] === 123) { // N{value}: uniform
      p++; const v = width === 3 ? vector() : [+token()]; expect('}');
      for (let i = 0; i < n; i++) for (let c = 0; c < width; c++) out[i * width + c] = v[c];
      return out;
    }
    expect('(');
    if (binary) {
      const bytes = n * width * 8;
      for (let i = 0; i < n * width; i++) out[i] = buf.readDoubleLE(p + i * 8);
      p += bytes;
    } else {
      for (let i = 0; i < n; i++) {
        if (width === 3) { const v = vector(); out[i * 3] = v[0]; out[i * 3 + 1] = v[1]; out[i * 3 + 2] = v[2]; } else out[i] = +token();
      }
    }
    expect(')');
    return out;
  };

  // an entry's value up to its ';': words, numbers, lists, (vectors) and [dimensions]
  const entry = () => {
    const vals = [];
    for (;;) {
      const t = token();
      if (t === ';' || t === null) return vals;
      if (t === '(') { const v = []; let u; while ((u = token()) !== ')') v.push(+u); vals.push(v); continue; }
      if (t === '[') { while (token() !== ']'); continue; }
      const m = /^List<(\w+)>$/.exec(t);
      if (m) { vals.push(list(m[1])); continue; }
      vals.push(t);
    }
  };
  const dict = () => {
    const out = {};
    for (;;) {
      const key = token();
      if (key === null || key === '}') return out;
      skip();
      if (buf[p] === 123) { p++; out[key] = dict(); continue; }
      out[key] = entry();
    }
  };
  return dict();
}

// a field entry ([uniform, v] or [nonuniform, list]) as a number, a vector or a list
const value = (e) => {
  if (!e) return undefined;
  if (e[0] === 'uniform') return Array.isArray(e[1]) ? e[1] : +e[1];
  if (e[0] === 'nonuniform') return e[1];
  return undefined;
};

export function readField(file) {
  const d = parseFoam(fs.readFileSync(file)), patches = {};
  for (const [name, b] of Object.entries(d.boundaryField || {})) patches[name] = { type: b.type?.[0], value: value(b.value) };
  return { internal: value(d.internalField), patches };
}
