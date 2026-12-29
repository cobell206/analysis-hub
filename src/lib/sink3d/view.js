// The heat sink in 3D with three.js: the metal or the coolant colored by temperature on the legend's ramp, the slice's
// cut faces, a soft shadow under it and the flow lines, on a transparent ground so the page shows through. It draws
// only when asked (features/thermal/useSinkView, from FieldView), geometry once per mesh and only the temperatures per
// frame. What must stay readable (the marks, the picked fin's outline, "Flow") goes on the 2D canvas over it, which
// also takes the pointer; the camera is the 2D drawing's own (hooks/useCanvas), worked out in camera.js.
import {
  BufferAttribute, BufferGeometry, ConeGeometry, CylinderGeometry, DynamicDrawUsage, Group, Matrix4, Mesh, MeshBasicMaterial,
  PerspectiveCamera, PlaneGeometry, Scene, SRGBColorSpace, Vector2, WebGLRenderer,
} from 'three';
import { fitCanvas, font } from '../draw/canvas.js';
import { drawMarks } from '../draw/marks.js';
import { sinkCamera, sliceCut, ARROW } from './camera.js';
import { rgba } from './color.js';
import { fillFlow, flowPart } from './flow.js';
import { coolantPart, cutParts, fillTemps, joinField, solidPart } from './geometry.js';
import { flowMaterial, ghostMaterials, heatTexture, metalMaterial, NO_CUT, shadowMaterial } from './materials.js';
import { finOutline } from './outline.js';
import { pickSink } from './pick.js';


function toGeometry(part, names) {
  const g = new BufferGeometry();
  for (const [name, array, size] of names) g.setAttribute(name, new BufferAttribute(array, size));
  g.setAttribute('temp', new BufferAttribute(new Float32Array(part.cell.length), 1).setUsage(DynamicDrawUsage));
  g.setIndex(new BufferAttribute(part.index, 1));
  g.userData.cell = part.cell;
  return g;
}
const surface = (part) => toGeometry(part, [['position', part.position, 3], ['normal', part.normal, 3], ['shade', part.shade, 1]]);
const lines = (part) => toGeometry(part, [['position', part.position, 3], ['normal', part.normal, 3], ['along', part.along, 1], ['fade', part.alpha, 1], ['way', part.way, 2]]);

// Three arrows before the inlet, pointing along the flow, for when the flow lines are off: level with the fin tips, so
// the sink never stands in front of them from above.
function arrows(m, material) {
  const group = new Group(), size = (m.L + m.W) / 2, z = m.tb + m.H, x0 = -ARROW * m.L, x1 = -0.03 * m.L, head = 0.035 * size;
  const shaft = new CylinderGeometry(0.0028 * size, 0.0028 * size, x1 - x0 - head, 10).rotateZ(-Math.PI / 2), tip = new ConeGeometry(0.0125 * size, head, 18).rotateZ(-Math.PI / 2);
  for (const y of [0.2, 0.5, 0.8]) for (const [geometry, x] of [[shaft, (x0 + x1 - head) / 2], [tip, x1 - head / 2]]) {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y * m.W, z);
    group.add(mesh);
  }
  group.userData.geometries = [shaft, tip];
  return group;
}

// host: the element the WebGL canvas goes in. changed(ready): the graphics context was lost (false) or is back (true).
// Throws where the browser gives no WebGL.
export function createSinkView(host, changed = () => {}) {
  const doc = host.ownerDocument, win = doc.defaultView, listeners = new win.AbortController(), { signal } = listeners;
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); changed(false); }, { signal });
  // a shader that does not compile draws nothing: draw() then throws, and the caller falls back to the 2D drawing
  let broken = false;
  renderer.debug.onShaderError = () => { broken = true; };
  canvas.addEventListener('webglcontextrestored', () => changed(true), { signal });

  const scene = new Scene(), camera = new PerspectiveCamera(), ramp = heatTexture(), basis = new Matrix4();
  const shared = { ramp: { value: ramp }, range: { value: new Vector2(0, 1) } };
  const metal = metalMaterial(shared), face = metalMaterial(shared), coolFace = metalMaterial(shared), ghost = ghostMaterials(), faceGhost = ghostMaterials(), flow = flowMaterial(), shade = shadowMaterial(), ink = new MeshBasicMaterial({ toneMapped: false });
  // where the coolant's cut lies in the same plane as the metal's, the metal shows
  Object.assign(coolFace, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  const mesh = (material, order) => { const o = new Mesh(new BufferGeometry(), material); o.frustumCulled = false; o.renderOrder = order; o.visible = false; scene.add(o); return o; };
  const parts = {
    shadow: mesh(shade, 0), solid: mesh(metal, 1), coolant: mesh(metal, 1), cutSolid: mesh(face, 1), cutCoolant: mesh(coolFace, 1),
    flow: mesh(flow, 2), ghostDepth: mesh(ghost.depth, 3), cutGhostDepth: mesh(faceGhost.depth, 3), ghost: mesh(ghost.color, 4), cutGhost: mesh(faceGhost.color, 4),
  };
  parts.shadow.geometry = new PlaneGeometry(1, 1);
  let flags = null, sink = null, cutKey = '', all = null, field = null, warm = null, size = [0, 0, 0], drift = 0, last = 0, shown = null;

  const swap = (o, geometry) => { o.geometry.dispose(); o.geometry = geometry; };
  function setMesh(m) {
    if (sink === m) return;
    sink = m; field = null; cutKey = '';
    swap(parts.solid, surface(solidPart(m)));
    swap(parts.coolant, surface(coolantPart(m)));
    swap(parts.flow, lines(flowPart(m)));
    parts.ghost.geometry = parts.ghostDepth.geometry = parts.solid.geometry;
    if (flags) { scene.remove(flags); flags.userData.geometries.forEach((g) => g.dispose()); }
    flags = arrows(m, ink);
    scene.add(flags);
    const s = parts.shadow, reach = Math.hypot(m.L, m.W);
    swap(s, new PlaneGeometry(6 * reach, 6 * reach).translate(m.L / 2, m.W / 2, -0.09 * reach));
    shade.uniforms.blur.value.set(0.035 * reach, 0.1 * reach);
  }
  function setCut(m, cut) {
    const key = cut ? `${cut.a} ${cut.at} ${cut.near}` : 'none';
    if (key === cutKey) return;
    cutKey = key; field = null;
    const { solid, coolant } = cut ? cutParts(m, cut) : {};
    swap(parts.cutSolid, solid ? surface(solid) : new BufferGeometry());
    swap(parts.cutCoolant, coolant ? surface(coolant) : new BufferGeometry());
    parts.cutGhost.geometry = parts.cutGhostDepth.geometry = parts.cutSolid.geometry;
    const plane = NO_CUT.clone();
    if (cut) { plane.set(0, 0, 0, cut.near * cut.at); plane.setComponent(cut.a, cut.near); }
    for (const { uniforms } of [metal, ghost, flow]) uniforms.cut.value.copy(plane);
    // the lines stop just short of the cut, so none pokes through it
    if (cut) flow.uniforms.cut.value.w -= 0.01 * m.L;
    // the shadow of what is left
    const box = [0, 0, m.L, m.W];
    if (cut && cut.a < 2) box[cut.a + (cut.near > 0 ? 2 : 0)] = cut.at;
    shade.uniforms.box.value.set(...box);
  }
  function setField(next, inlet) {
    if (field === next && warm === inlet) return;
    field = next; warm = inlet;
    all = joinField(next);
    for (const o of [parts.solid, parts.coolant, parts.cutSolid, parts.cutCoolant, parts.flow]) {
      const { temp } = o.geometry.attributes, { cell } = o.geometry.userData;
      if (!temp) continue;
      if (o === parts.flow) fillFlow(temp.array, cell, all, inlet); else fillTemps(temp.array, cell, all);
      temp.needsUpdate = true;
    }
  }
  function setCamera(view, w, h) {
    const ratio = Math.min(win.devicePixelRatio || 1, 2);
    if (size[0] !== w || size[1] !== h || size[2] !== ratio) { size = [w, h, ratio]; renderer.setPixelRatio(ratio); renderer.setSize(w, h, false); }
    for (const { uniforms } of [flow, shade]) uniforms.view.value.set(w, h, ratio);
    camera.position.set(...view.eye);
    camera.quaternion.setFromRotationMatrix(basis.set(...[0, 1, 2].flatMap((i) => [view.right[i], view.up[i], view.toward[i], 0]), 0, 0, 0, 1));
    const { focal: f, ox, oy, distance, reach } = view, near = Math.max(distance * 0.05, distance - 6 * reach), far = distance + 6 * reach;
    camera.projectionMatrix.set(2 * f / w, 0, 1 - 2 * ox / w, 0, 0, 2 * f / h, 2 * oy / h - 1, 0, 0, 0, -(far + near) / (far - near), -2 * far * near / (far - near), 0, 0, -1, 0);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
  function setColors(C) {
    flow.uniforms.cool.value.set(...rgba(C['flow-cool'])); flow.uniforms.warm.value.set(...rgba(C['flow-warm']));
    for (const { uniforms } of [ghost, faceGhost]) uniforms.color.value.set(...rgba(C.frame));
    ink.color.set(C['ink-2']);
    const [r, g, b, a] = rgba(C['sink-shadow']);
    shade.uniforms.color.value.set(r, g, b); shade.uniforms.opacity.value = a;
  }

  return {
    canvas,
    // overlay: the 2D canvas over this one. mesh, field, scale [lo, hi], show 'solid' | 'fluid', cam, zoom, C, pick,
    // marks, slice, pad: as lib/draw/sink3d drawSink. flowLines: draw them, colored over coolant [inlet, hottest];
    // playing: a run is playing, so they drift. Returns nothing; hit() then answers for this frame.
    draw(overlay, { mesh: m, field: temps, scale, show, cam, zoom, C, pick, marks, slice, pad, flowLines, coolant, playing }) {
      const { ctx, w, h } = fitCanvas(overlay, 0.62, 0.9);
      ctx.clearRect(0, 0, w, h);
      const view = sinkCamera(m, cam, zoom, w, h, pad), cut = sliceCut(m, slice, view.toward), solid = show !== 'fluid';
      setMesh(m); setCut(m, cut); setField(temps, coolant[0]); setCamera(view, w, h); setColors(C);
      shared.range.value.set(...scale);
      flow.uniforms.range.value.set(coolant[0], Math.max(coolant[1], coolant[0] + 0.5));
      flow.uniforms.period.value = 0.42 * m.L;
      const now = win.performance.now(), still = !playing || win.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!still && now - last < 200) drift = (drift + (0.5 * m.L * (now - last)) / 1000) % (0.42 * m.L);
      last = now;
      flow.uniforms.drift.value = drift;
      // seen end on (the front view), the lines would pile up over the channels: they fade out on the way there
      const endOn = Math.min(1, Math.max(0, (Math.abs(view.toward[0]) - 0.82) / 0.13));
      flow.uniforms.opacity.value = 1 - endOn;
      // the shadow falls away from the light, which is over the viewer's left shoulder
      shade.uniforms.throwBy.value.set(-0.1 * view.reach * view.right[0], -0.1 * view.reach * view.right[1]);
      // the lines, or where they are off, faded out (seen end on) or none runs clear of the metal, the arrows and "Flow"
      const lines = !!flowLines && endOn < 1 && parts.flow.geometry.index?.count > 0;
      const on = { shadow: true, solid, coolant: !solid, cutSolid: solid && !!cut, cutCoolant: !!cut, flow: lines, ghost: !solid, ghostDepth: !solid, cutGhost: !solid && !!cut, cutGhostDepth: !solid && !!cut };
      for (const [name, o] of Object.entries(parts)) o.visible = on[name];
      flags.visible = !lines;
      renderer.render(scene, camera);
      if (broken) throw new Error('The 3D view\'s shaders did not compile.');
      shown = { m, view, cut, show };

      if (!lines) {
        // the word beside the first arrow's tail, on the side away from the sink
        const [x, y] = view.project([-ARROW * m.L, m.W * 0.2, m.tb + m.H]), left = x <= view.ox;
        ctx.font = font(C, 'small', 500); ctx.fillStyle = C['ink-2']; ctx.textAlign = left ? 'right' : 'left'; ctx.textBaseline = 'middle';
        ctx.fillText('Flow', x + (left ? -8 : 8), y);
      }
      if (pick !== null && pick !== undefined) {
        ctx.beginPath();
        for (const [ax, ay, bx, by] of finOutline(m, pick, cut, view)) { ctx.moveTo(ax, ay); ctx.lineTo(bx, by); }
        ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; ctx.lineCap = 'round'; ctx.stroke();
      }
      if (marks?.length) drawMarks(ctx, C, w, h, marks.map((mk) => { const q = view.project(mk.p); return { ...mk, x: q[0], y: q[1] }; }));
    },
    // what is under canvas point (x, y) (pick.js), or null
    hit(x, y) { return shown && pickSink(shown.m, shown.view.ray(x, y), shown); },
    clear() { shown = null; for (const o of Object.values(parts)) o.visible = false; if (flags) flags.visible = false; if (size[0]) renderer.render(scene, camera); },
    dispose() {
      listeners.abort();
      for (const o of Object.values(parts)) { o.geometry.dispose(); o.material.dispose(); }
      flags?.userData.geometries.forEach((g) => g.dispose());
      ink.dispose(); ramp.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
