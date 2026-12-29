// The heat sink's 3D view without WebGL (lib/sink3d): every surface takes the temperatures of the cells beside it, what
// is picked is what the 2D drawing's patches say is there, the camera's px and rays agree, and the flow lines keep
// clear of the metal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveHeatSink } from '../src/engine/thermal/index.js';
import { DEFAULT_DESIGN, FIN_DEFAULTS, designErrors } from '../src/lib/thermal/design.js';
import { cellWhere, partAt } from '../src/lib/thermal/probe.js';
import { fieldRange, runRange } from '../src/lib/thermal/mesh.js';
import { sinkPatches, slicePatches } from '../src/lib/draw/sink3d.js';
import { sinkCamera, sliceCut } from '../src/lib/sink3d/camera.js';
import { rgba } from '../src/lib/sink3d/color.js';
import { coolantPart, cutParts, fillTemps, joinField, solidPart } from '../src/lib/sink3d/geometry.js';
import { fillFlow, flowPart, flowPaths } from '../src/lib/sink3d/flow.js';
import { finOutline } from '../src/lib/sink3d/outline.js';
import { pickSink } from '../src/lib/sink3d/pick.js';
import { zoomAbout } from '../src/hooks/useCanvas.js';
import { HEAT_LUT, heatRgb } from '../src/lib/heat.js';
import { heatTexture, metalMaterial } from '../src/lib/sink3d/materials.js';

const solve = (type, edit) => {
  const d = structuredClone(DEFAULT_DESIGN);
  Object.assign(d, { fin: { type, ...FIN_DEFAULTS[type] }, solver: { ...d.solver, res: 'coarse' } });
  d.load.kind = 'steady';
  edit?.(d);
  return solveHeatSink(d);
};
const SINKS = Object.fromEntries(Object.keys(FIN_DEFAULTS).map((type) => [type, solve(type)]));
const iso = { yaw: 56 * Math.PI / 180, pitch: 26 * Math.PI / 180 };
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what ?? ''} ${a} ≠ ${b}`);
// a joined cell as the probes' { src, i }
const split = (f, c) => (c < f.base.length ? { src: 'b', i: c } : c < f.base.length + f.fin.length ? { src: 'f', i: c - f.base.length } : { src: 'u', i: c - f.base.length - f.fin.length });

for (const [type, { mesh: m, steady: f }] of Object.entries(SINKS)) {
  test(`${type}: each vertex sits on or beside the cell whose temperature it takes, facing out`, () => {
    const all = joinField(f), parts = { solid: solidPart(m), coolant: coolantPart(m) };
    for (const [name, slice, toward = [0.5, -0.7, 0.4]] of [['x', { axis: 'x', at: 50 }], ['y', { axis: 'y', at: 50 }], ['z', { axis: 'z', at: 3 }], ['fins', { axis: 'z', at: 20 }],
      ['base top, from above', { axis: 'z', at: m.tb }, [0, 0, 1]], ['base top, from below', { axis: 'z', at: m.tb }, [0, 0, -1]]]) {
      const cut = cutParts(m, sliceCut(m, slice, toward));
      parts[`${name} solid`] = cut.solid; parts[`${name} coolant`] = cut.coolant;
    }
    // half a cell each way, and a pin's radius
    const wide = (edges) => Math.max(...[...edges].slice(1).map((e, i) => e - edges[i])) / 2 + 1e-4;
    const r = type.startsWith('pin') ? m.fins[0].D / 2 : Math.max(...m.fins.map((n) => n.y1 - n.y0)) / 2;
    const reach = { b: [wide(m.xb), wide(m.yb), wide(m.zb)], f: [Math.max(wide(m.xb), r + 1e-4), Math.max(wide(m.yb), r + 1e-4), wide(m.zf)], u: [wide(m.xb), Math.max(...m.lanes.map((l) => l.y1 - l.y0)) / 2 + 1e-4, m.H / 2 + 1e-4] };
    for (const [name, p] of Object.entries(parts)) {
      assert.equal(p.position.length, 3 * p.cell.length); assert.equal(p.shade.length, p.cell.length);
      const temps = new Float32Array(p.cell.length);
      fillTemps(temps, p.cell, all);
      for (let v = 0; v < p.cell.length; v++) {
        const c = split(f, p.cell[v]), w = cellWhere(m, c).p;
        for (let a = 0; a < 3; a++) assert.ok(Math.abs(p.position[3 * v + a] - w[a]) <= reach[c.src][a], `${name}: vertex ${v} is ${a} ${p.position[3 * v + a] - w[a]} from its cell`);
        assert.equal(temps[v], { b: f.base, f: f.fin, u: f.fluid }[c.src][c.i]);
        assert.ok(p.shade[v] >= 0 && p.shade[v] <= 1);
      }
      const at = (i) => p.position.subarray(3 * i, 3 * i + 3);
      for (let t = 0; t < p.index.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => at(p.index[t + k])), e = [0, 1, 2].map((k) => b[k] - a[k]), g = [0, 1, 2].map((k) => c[k] - a[k]);
        const n = p.normal.subarray(3 * p.index[t], 3 * p.index[t] + 3);
        const out = (e[1] * g[2] - e[2] * g[1]) * n[0] + (e[2] * g[0] - e[0] * g[2]) * n[1] + (e[0] * g[1] - e[1] * g[0]) * n[2];
        assert.ok(out > 0, `${name}: triangle ${t / 3} faces in`);
      }
    }
  });

  test(`${type}: a point picked reads the cell and the place the 2D drawing gives it, whole and sliced`, () => {
    const toward = [0.5, -0.7, 0.4], patches = sinkPatches(m), pin = type.startsWith('pin');
    for (const slice of [null, { axis: 'x', at: 47 }, { axis: 'y', at: 52 }, { axis: 'z', at: 3 }, { axis: 'z', at: 22 }]) {
      const cut = sliceCut(m, slice, toward), drawn = slice ? slicePatches(patches, m, slice, toward) : { patches };
      if (cut) assert.equal(cut.at, drawn.at);
      let read = 0;
      for (const p of drawn.patches) {
        if (p.fluid) continue;
        const c = [0, 1, 2].map((a) => p.p.reduce((s, q) => s + q[a], 0) / p.p.length);
        // a pin's flat patch lies inside the round pin; the base under the outer fins' ends is open to the side
        const from = c.map((v, a) => v + p.n[a] * (pin ? 0.2 : 0.02)), hit = pickSink(m, { o: from, d: p.n.map((v) => -v) }, { cut });
        assert.ok(hit, `${p.tag.part} at ${c} is hit`);
        assert.deepEqual([hit.src, hit.i, hit.tag.part, hit.tag.fin], [p.src, p.i, p.tag.part, p.tag.fin], `${p.tag.part} at ${c}`);
        for (const k of ['x', 'z']) if (p.tag[k] !== undefined) near(hit.tag[k], p.tag[k], 1e-6, `${p.tag.part} ${k}`);
        read++;
      }
      assert.ok(read > 50);
      // the coolant shows only on the cut, or as the coolant view's own blocks
      const down = { o: [m.xb[1] / 2, (m.lanes[0].y0 + m.lanes[0].y1) / 2, 200], d: [0, 0, -1] };
      assert.equal(pickSink(m, down, { show: 'fluid' }).src, 'u');
      if (!slice) assert.notEqual(pickSink(m, down).src, 'u');
    }
  });

  test(`${type}: the flow lines run from before the inlet to past the outlet and touch no fin`, () => {
    const paths = flowPaths(m);
    assert.ok(paths.length >= 10 && paths.length <= 88, `${paths.length} lines`);
    for (const { pts } of paths) {
      assert.ok(pts[0][0] < 0 && pts.at(-1)[0] > m.L);
      for (const p of pts) if (p[0] >= 0 && p[0] <= m.L) assert.equal(partAt(m, p), 'u', `a line in the metal at ${p}`);
    }
    assert.deepEqual(flowPaths(m), paths);
    const p = flowPart(m), temps = new Float32Array(p.cell.length), lo = 25, [, hi] = fieldRange(f, 'fluid');
    fillFlow(temps, p.cell, joinField(f), lo);
    for (let v = 0; v < temps.length; v++) {
      if (p.position[3 * v] < -1) assert.equal(temps[v], lo);
      else assert.ok(temps[v] >= lo - 1e-3 && temps[v] <= hi);
    }
  });

  test(`${type}: a slice at the base's top seen from below cuts the fins' feet and the coolant, not the base`, () => {
    const cut = cutParts(m, sliceCut(m, { axis: 'z', at: m.tb }, [0, 0, -1])), nBase = f.base.length, nSolid = nBase + f.fin.length;
    assert.ok(cut.solid.cell.length > 0 && cut.coolant.cell.length > 0);
    for (const c of cut.solid.cell) assert.ok(c >= nBase && c < nSolid, `cell ${c} is not a fin's`);
    for (const c of cut.coolant.cell) assert.ok(c >= nSolid, `cell ${c} is not the coolant's`);
    const above = cutParts(m, sliceCut(m, { axis: 'z', at: m.tb }, [0, 0, 1]));
    assert.ok(above.solid.cell.length > 0 && above.coolant.cell.length === 0);
    for (const c of above.solid.cell) assert.ok(c < nBase, `cell ${c} is not the base's`);
  });

  test(`${type}: a point on the cut face, from either side, reads what is behind the cut, the coolant included`, () => {
    // x, y and z slices where a face of the coolant or of a fin lies in the plane (a lane's edge, the base's top)
    let n = 0;
    for (const [a, ats] of [[0, [50, 20]], [1, [50, 45, 30]], [2, [m.tb, 20, 3]]]) for (const at of ats) {
      const turns = a === 0 ? [0, 180].map((yaw) => ({ yaw, pitch: 0 })) : a === 1 ? [90, 270].map((yaw) => ({ yaw, pitch: 0 })) : [89, -89].map((pitch) => ({ yaw: 56, pitch }));
      for (const t of turns) {
        const cam = { yaw: t.yaw * Math.PI / 180, pitch: t.pitch * Math.PI / 180 }, view = sinkCamera(m, cam, null, 900, 600, { x: 24, y: 64 });
        const slice = { axis: 'xyz'[a], at }, cut = sliceCut(m, slice, view.toward);
        if (!cut) continue;
        for (let k = 0; k < 40; k++) {
          // a point on the plane, away from the cells' edges, and the same point just behind the cut
          const q = [(((k + 0.37) * 0.618034) % 1) * m.L, (((k + 0.21) * 0.414214 + 0.137) % 1) * m.W, m.tb + (((k + 0.53) * 0.732051 + 0.3) % 1) * m.H * 0.98];
          q[a] = cut.at;
          const behind = q.map((v, i) => (i === a ? v - cut.near * 1e-4 : v)), want = partAt(m, behind);
          const [px, py] = view.project(q), hit = pickSink(m, view.ray(px, py), { show: 'solid', cut });
          assert.ok(hit, `nothing at ${q} on the ${slice.axis} cut at ${cut.at} (${t.yaw}, ${t.pitch})`);
          assert.equal(hit.src, want, `${slice.axis} cut at ${cut.at} (${t.yaw}, ${t.pitch}): ${q} is ${want}, picked ${hit.tag.part}`);
          n++;
        }
      }
    }
    assert.ok(n > 100);
  });
}

test('the camera keeps the sink clear of the controls at any turn, and its rays go through the px they are asked for', () => {
  const { mesh: m } = SINKS.plate, pad = { x: 24, y: 64, bottom: 88 };
  for (const [w, h] of [[330, 360], [772, 560], [1200, 680]]) for (const yaw of [0, 56, 90, 145, 180, 300]) for (const pitch of [-60, 4, 26, 89]) {
    const c = sinkCamera(m, { yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180 }, null, w, h, pad);
    for (const x of [0, m.L]) for (const y of [0, m.W]) for (const z of [0, m.tb + m.H]) {
      const [px, py] = c.project([x, y, z]);
      assert.ok(px >= pad.x - 1e-6 && px <= w - pad.x + 1e-6 && py >= pad.y - 1e-6 && py <= h - pad.bottom + 1e-6, `${[x, y, z]} at ${px}, ${py}`);
      const { o, d } = c.ray(px, py), v = [x, y, z].map((q, a) => q - o[a]), t = v[0] * d[0] + v[1] * d[1] + v[2] * d[2], s = t / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2);
      near(Math.hypot(...v.map((q, a) => q - s * d[a])), 0, 1e-6, 'the ray misses by');
    }
  }
  // zoomed about a point, that point stays put
  const w = 772, h = 560, p = [100, 0, 41], at = sinkCamera(m, iso, null, w, h, pad).project(p);
  const zoomed = sinkCamera(m, iso, zoomAbout({ z: 1, px: 0, py: 0 }, 2.5, at[0], at[1], w, h), w, h, pad).project(p);
  near(zoomed[0], at[0], 1e-6); near(zoomed[1], at[1], 1e-6);
  // the set views are to scale: a mm at the near side is a mm at the far side
  const front = sinkCamera(m, { yaw: Math.PI, pitch: 4 * Math.PI / 180 }, null, w, h, pad), wide = (x) => Math.abs(front.project([x, 0, 0])[0] - front.project([x, m.W, 0])[0]);
  near(wide(0) / wide(m.L), 1, 0.01);
});

test('a slice takes the side toward the viewer, and the picked fin is outlined on what is left', () => {
  const { mesh: m } = SINKS.plate, c = sinkCamera(m, iso, null, 772, 560);
  const cut = sliceCut(m, { axis: 'x', at: 50 }, c.toward);
  assert.equal(cut.near, 1);
  assert.equal(sliceCut(m, { axis: null, at: null }, c.toward), null);
  const far = (lines) => Math.max(...lines.flatMap(([ax, , bx]) => [ax, bx]));
  const whole = finOutline(m, 0, null, c), half = finOutline(m, 0, cut, c);
  assert.equal(whole.length, 9);
  assert.ok(far(half) < far(whole));
  near(far(whole), c.project([m.L, m.fins[0].y1, m.tb + m.H])[0], 1e-6);
  assert.deepEqual(finOutline(m, 999, null, c), []);
});

test('a run\'s scale goes from its settled low to its hottest moment', () => {
  const f = (v) => ({ base: [v, v + 1], fin: [v], fluid: [v - 5], peak: [v] });
  assert.deepEqual(runRange({ steady: f(40), frames: [{ t: 0, field: f(20) }, { t: 1, field: f(50) }] }, 'solid'), [40, 51]);
  assert.deepEqual(runRange({ steady: f(40), frames: [] }, 'fluid'), [35, 35]);
});

test('the color tokens are read as written and as the build shortens them', () => {
  assert.deepEqual(rgba('rgba(51, 102, 255, .5)'), [0.2, 0.4, 1, 0.5]);
  assert.deepEqual(rgba('#3366ff80').map((v) => +v.toFixed(2)), [0.2, 0.4, 1, 0.5]);
  assert.deepEqual(rgba(' #36f'), [0.2, 0.4, 1, 1]);
  assert.deepEqual(rgba(undefined), [0, 0, 0, 0]);
});

// the lines go along the gaps: where a gap is thin they narrow, where there is none (offset strips thicker than half a
// pitch) they are left out
const EXTREME = {
  plate: [{ N: 40, t: 2.2 }, { N: 50, t: 1.75 }, { N: 30, t: 2.9, layout: 'edge' }, { N: 2, t: 30 }, { N: 12, t: 0.3, H: 100 }, { N: 3, t: 0.5, H: 5 }],
  strip: [{ t: 2 }, { t: 2.4 }, { t: 3 }, { t: 4.7 }, { N: 40, t: 1.2 }, { N: 8, t: 11, Ls: 40 }, { Ls: 2 }, { N: 30, t: 3.1, layout: 'edge' }],
  'pin-inline': [{ D: 9.7 }, { D: 3, nx: 30, ny: 30 }, { D: 2, nx: 40, ny: 4 }, { D: 15, nx: 5, ny: 5 }, { D: 4.7, nx: 20, ny: 10 }],
  'pin-staggered': [{ D: 9.7 }, { D: 3, nx: 30, ny: 30 }, { D: 4.7, nx: 6, ny: 20 }, { D: 15, nx: 5, ny: 5 }, { D: 1, nx: 50, ny: 50 }],
};
for (const [type, edits] of Object.entries(EXTREME)) {
  test(`${type}: the flow lines keep their whole width clear of the metal at the extremes of a valid design`, () => {
    let kept = 0;
    for (const e of edits) {
      const design = structuredClone(DEFAULT_DESIGN);
      Object.assign(design, { fin: { type, ...FIN_DEFAULTS[type], ...e }, solver: { ...design.solver, res: 'coarse' } });
      design.load.kind = 'steady';
      assert.deepEqual(designErrors(design), [], `${JSON.stringify(e)} is a valid design`);
      const { mesh: m } = solveHeatSink(design), paths = flowPaths(m);
      for (const { pts, r1 } of paths) {
        assert.ok(r1 > 0.04, `${JSON.stringify(e)}: a line ${r1} mm wide`);
        for (const p of pts) if (p[0] >= 0 && p[0] <= m.L) for (const d of [[0, 0], [r1, 0], [-r1, 0], [0, r1], [0, -r1]]) {
          assert.equal(partAt(m, [p[0], p[1] + d[0], p[2] + d[1]]), 'u', `${JSON.stringify(e)}: a line in the metal at ${p} (${d})`);
        }
      }
      // what is drawn is what is left: no lines is an empty part, not an error
      assert.equal(flowPart(m).index.length > 0, paths.length > 0);
      kept += paths.length;
    }
    assert.ok(kept > 0, 'some line is drawn');
  });
}

test('thick offset strips leave no clear gap, so no flow line is drawn through them', () => {
  const { mesh: m } = solve('strip', (d) => { d.fin.t = 3; });
  assert.equal(flowPaths(m).length, 0);
  assert.equal(flowPart(m).index.length, 0);
});

test('the shader looks a temperature up in the same table as lib/heat, clamped the same way', () => {
  const texture = heatTexture(), { data, width } = texture.image;
  assert.equal(width, HEAT_LUT.length);
  HEAT_LUT.forEach(([r, g, b], i) => assert.deepEqual([...data.subarray(4 * i, 4 * i + 4)], [r, g, b, 255]));
  // the sampling the shader does, so a change to either side shows here
  const { fragmentShader } = metalMaterial({ ramp: { value: texture }, range: { value: [0, 1] } });
  assert.ok(fragmentShader.includes('clamp((vTemp - range.x) / (range.y - range.x), 0.0, 1.0)'));
  assert.ok(fragmentShader.includes(`texture2D(ramp, vec2((u * ${width - 1}.0 + 0.5) / ${width}.0, 0.5))`));
  const sample = (T, lo, hi) => {
    const u = Math.min(1, Math.max(0, (T - lo) / (hi - lo))), at = u * (width - 1), i = Math.floor(at), j = Math.min(width - 1, i + 1), f = at - i;
    return [0, 1, 2].map((c) => data[4 * i + c] * (1 - f) + data[4 * j + c] * f);
  };
  for (const [lo, hi] of [[25, 47], [36, 36.5], [-5, 120]]) {
    assert.deepEqual(sample(lo - 10, lo, hi), HEAT_LUT[0]);
    assert.deepEqual(sample(hi + 10, lo, hi), HEAT_LUT.at(-1));
    assert.deepEqual(sample(lo, lo, hi), heatRgb(lo, lo, hi));
    assert.deepEqual(sample(hi, lo, hi), heatRgb(hi, lo, hi));
    for (let k = 0; k <= 200; k++) {
      const T = lo + ((hi - lo) * k) / 200, want = heatRgb(T, lo, hi), got = sample(T, lo, hi);
      // the shader blends the two table entries around the point where lib/heat takes the nearest
      got.forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 3, `${T}: channel ${c} ${v} vs ${want[c]}`));
    }
  }
});

test('the flow lines switch is kept on this device, on unless it was turned off', async (t) => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) } });
  t.after(() => { if (saved) Object.defineProperty(globalThis, 'localStorage', saved); else delete globalThis.localStorage; });
  const fresh = (tag) => import(`../src/state/thermal.js?${tag}`).then((m) => m.useThermal);
  const first = await fresh('flow-first');
  assert.equal(first.getState().field.flowLines, true);
  first.getState().setFlowLines(false);
  assert.equal(first.getState().field.flowLines, false);
  assert.equal(storage.get('analysis-flow-lines'), 'false');
  assert.equal((await fresh('flow-second')).getState().field.flowLines, false);
  first.getState().setFlowLines(true);
  assert.equal((await fresh('flow-third')).getState().field.flowLines, true);
});
