// Connects the 3D viewport to the Stress page's store without rendering React on pointer motion: the part by its
// faces while the study is set up, or by its stress over a result; the load arrows; the peaks, ringed and labelled;
// and clicks and hovers as faces.
import { useCallback, useEffect, useRef } from 'react';
import { usePalette } from '../../hooks/useTheme.js';
import { loadArrows } from '../../lib/fea/faces.js';
import { forceVector, withDefaults } from '../../lib/fea/setup.js';
import { createViewport } from '../../lib/view3d/index.js';
import { arrowsLayer, hotspotLayer, partLayer } from '../../lib/view3d/layers/index.js';
import { pickFace, resultOf, setHover, setProbe, useFea } from '../../state/fea.js';
import { deflectionOf, surfaceRange } from './FeaPanel.jsx';
import { governing, stressText } from './format.js';

const theme = () => getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light';
const colours = () => { const style = getComputedStyle(document.documentElement), of = (name) => style.getPropertyValue(name).trim(); return { picked: of('--accent'), held: of('--t-fluid'), loaded: of('--t-peak') }; };
// a click, not the start of a turn: the pointer has moved less than this, in CSS px
const STILL = 5;
const caseOf = (setup, index) => setup.cases[Math.min(index, setup.cases.length - 1)];

function connect(viewport, container) {
  const store = useFea.getState, canvas = viewport.renderer.domElement;
  const labels = document.createElement('div');
  labels.className = 'joint3d__labels';
  container.append(labels);
  let palette = colours(), shown = null, body = null, arrows = null, marks = [], pressed = null, gone = false;

  const replace = (old, next) => { if (old) viewport.remove(old); if (next) viewport.add(next); return next; };
  const ends = ({ bounds: [lo, hi] }) => ({ lo, hi });

  // The faces' states, the later over the earlier: held, loaded in the case on show, picked.
  function faceColours({ setup, caseIndex, selection }) {
    const out = {};
    for (const s of setup.supports) for (const id of s.faces) out[id] = palette.held;
    for (const l of caseOf(setup, caseIndex).loads) for (const id of l.faces) out[id] = palette.loaded;
    for (const id of selection) out[id] = palette.picked;
    return out;
  }

  function drawArrows({ part, setup, job, view, caseIndex, layers }) {
    const result = view === 'result', study = result ? withDefaults(job.setup) : setup;
    const visible = part && (!result || layers.loads), list = visible ? loadArrows(part, caseOf(study, caseIndex).loads, forceVector) : [];
    const size = part && 0.22 * Math.hypot(...part.size);
    if (result && body) for (const arrow of list) arrow.at = body.drawn(arrow.at);
    arrows = replace(arrows, list.length ? arrowsLayer(list, { size, colour: palette.loaded }) : null);
  }

  // The highest stress, and the settled one the factor is on when that is another.
  function drawMarks(state) {
    for (const { ring, label } of marks) { viewport.remove(ring); label.remove(); }
    marks = [];
    const { part, view, layers, field } = state, { step } = resultOf(state);
    if (view !== 'result' || !layers.peak || !field || !step) return;
    const used = governing(step), peaks = [[step.peak, 'Peak']];
    if (used && step.governing > 0) peaks.push([used, 'Settled']);
    marks = peaks.map(([peak, name]) => {
      const at = body.drawn(peak.at), ring = hotspotLayer({ surface: { hottest: { at } }, focus: ends(part) }, { theme: theme() }), label = document.createElement('div');
      label.className = 'joint3d__label';
      label.textContent = `${name} ${stressText(peak.stress)}`;
      labels.append(label);
      viewport.add(ring);
      return { ring, label, at };
    });
  }
  function placeLabels() {
    if (!marks.length) return;
    const { clientWidth: w, clientHeight: h } = container, placed = [];
    for (const { label, at } of marks) {
      const p = body.world(at).project(viewport.camera), x = (p.x + 1) * w / 2, y = (1 - p.y) * h / 2;
      label.style.visibility = Math.abs(p.x) < 1 && Math.abs(p.y) < 1 ? 'visible' : 'hidden';
      const width = label.offsetWidth, height = label.offsetHeight, left = Math.max(4, Math.min(w - width - 4, x + 14));
      let top = Math.max(4, y - height - 10);
      for (const other of placed) if (Math.abs(other.left - left) < Math.max(width, other.width) + 4 && Math.abs(other.top - top) < height + 2) top = other.top + height + 2;
      placed.push({ left, top, width });
      label.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }
  }

  function sync(state, before) {
    const { part, surface, view, field, setup, selection, caseIndex, hover, layers } = state, result = view === 'result' && field;
    const next = result ? field.surface : surface, changed = next !== shown;
    // (a result's surface is on its way: the part stays until it is here)
    if (changed) {
      shown = next;
      body = replace(body, next ? partLayer(next, { theme: theme(), hoverColour: palette.picked, field: !!result, ...(result && { range: surfaceRange(next), limit: state.job.setup.material.yield }) }) : null);
      if (part && part !== before?.part) {
        viewport.setFocus(ends(part));
        // (once the panel over the view's foot is there to keep clear of)
        requestAnimationFrame(() => { if (!gone) viewport.fit(ends(part)); });
      }
    }
    if (!body) { arrows = replace(arrows, null); drawMarks(state); return; }
    const bent = changed || layers.deflection !== before?.layers.deflection;
    if (result && bent) body.set({ deform: layers.deflection ? deflectionOf({ part, step: resultOf(state).step }) : 0 });
    if (!result && (changed || setup !== before?.setup || selection !== before?.selection || caseIndex !== before?.caseIndex)) body.set({ faces: faceColours(state) });
    if (changed || hover !== before?.hover) body.set({ hover });
    if (bent || setup !== before?.setup || caseIndex !== before?.caseIndex || layers !== before?.layers || view !== before?.view) { drawArrows(state); drawMarks(state); }
    viewport.invalidate();
  }

  const offHover = viewport.on('hover', (ray) => {
    if (!body || pressed) return;
    const hit = body.probe(ray);
    if (store().view === 'result' && store().field) setProbe(hit); else setHover(hit?.faceId ?? null);
    canvas.style.cursor = hit && store().view === 'setup' ? 'pointer' : '';
  });
  const offFrame = viewport.on('frame', placeLabels);
  const events = {
    pointerdown: (e) => { pressed = { id: e.pointerId, x: e.clientX, y: e.clientY, button: e.button }; },
    pointerup: (e) => {
      const from = pressed;
      pressed = null;
      if (!body || from?.id !== e.pointerId || from.button !== 0 || Math.hypot(e.clientX - from.x, e.clientY - from.y) > STILL) return;
      viewport.scene.updateMatrixWorld();
      if (store().view === 'setup') pickFace(body.probe(viewport.raycaster(e))?.faceId ?? null);
    },
    pointercancel: () => { pressed = null; },
    pointerleave: () => { setHover(null); setProbe(null); },
  };
  for (const [type, handler] of Object.entries(events)) canvas.addEventListener(type, handler);

  viewport.setPart(null);
  viewport.setMode('result');
  const off = useFea.subscribe(sync);
  sync(store());
  return {
    recolour() {
      palette = colours();
      viewport.setTheme(theme());
      body?.set({ theme: theme(), hoverColour: palette.picked, ...(store().view === 'setup' && { faces: faceColours(store()) }) });
      drawArrows(store());
      drawMarks(store());
      viewport.invalidate();
    },
    dispose() {
      gone = true;
      off(); offHover(); offFrame();
      for (const [type, handler] of Object.entries(events)) canvas.removeEventListener(type, handler);
      viewport.dispose();
      labels.remove();
      setHover(null); setProbe(null);
    },
  };
}

export function FeaViewport({ onError }) {
  const connection = useRef(null), palette = usePalette();
  const attach = useCallback((element) => {
    if (!element) return undefined;
    let viewport;
    try { viewport = createViewport(element, { theme: theme(), foot: () => element.parentElement.querySelector('.fea-panel')?.offsetHeight ?? 0 }); } catch { onError('3D view unavailable'); return undefined; }
    const connected = connect(viewport, element);
    connection.current = connected;
    return () => { connected.dispose(); connection.current = null; };
  }, [onError]);
  useEffect(() => { connection.current?.recolour(); }, [palette]);
  return <div ref={attach} className="cfd-viewport" />;
}
