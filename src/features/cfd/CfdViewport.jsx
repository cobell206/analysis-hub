// Connect the Three.js duct and result layers to the part store without re-rendering on pointer motion.
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePalette } from '../../hooks/useTheme.js';
import { getPartMesh } from '../../lib/cfd/api.js';
import { placement } from '../../lib/cfd/placement.js';
import { createViewport } from '../../lib/view3d/index.js';
import { FIELDS } from '../../lib/view3d/colormap.js';
import { hotspotLayer, parseStreamlines, parseSurface, sectionLayer, streamLayer, surfaceLayer } from '../../lib/view3d/layers/index.js';
import { setLayers, setProbe, setSetup, usePart } from '../../state/part.js';

const theme = () => getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light';
const geometryChanged = (a, b) => !b || a.physics !== b.physics || a.flow !== b.flow || a.up !== b.up
  || a.mount !== b.mount || a.margins !== b.margins;
const sameFocus = (a, b) => a === b || (a && b && ['lo', 'hi'].every((edge) => a[edge].every((v, i) => v === b[edge][i])));

function preview(part, setup) {
  if (!part) return null;
  try { return placement(part.bounds, setup); } catch { return null; }
}

function observeInsets(viewport, stage) {
  const status = stage.querySelector('.cfd-overlay--status'), bottom = stage.querySelector('.cfd-overlay--bottom');
  const resize = () => {
    const frame = stage.getBoundingClientRect(), upper = status.getBoundingClientRect(), lower = bottom.getBoundingClientRect();
    viewport.setInsets({ top: upper.height ? upper.bottom - frame.top : 0,
      bottom: lower.height ? frame.bottom - lower.top : 0, left: lower.left - frame.left, right: frame.right - lower.right });
  };
  const observer = new ResizeObserver(resize);
  for (const element of [stage, status, bottom]) observer.observe(element);
  resize();
  return () => observer.disconnect();
}

function connectViewport(viewport, currentTheme, onError) {
  const store = usePart.getState, canvas = viewport.renderer.domElement;
  const drawn = {};
  let partRequest, meshError, resultError, sectionDrag, hovering = false;
  const report = () => onError(resultError || meshError || null);

  const offMargins = viewport.on('margins', (margins) => setSetup({ margins }));
  const offHover = viewport.on('hover', (ray) => {
    setProbe(hovering && ray && !sectionDrag ? drawn.surface?.probe(ray) ?? drawn.section?.probe(ray) ?? null : null);
  });
  const clearProbe = () => setProbe(null);

  function down(event) {
    const pointer = drawn.section?.pointer;
    if (event.button !== 0 || sectionDrag || !pointer?.down(viewport.raycaster(event))) return;
    sectionDrag = { pointer, id: event.pointerId, orbit: viewport.controls.enabled };
    viewport.controls.enabled = false;
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopImmediatePropagation();
    clearProbe();
  }

  function move(event) {
    hovering = true;
    if (event.pointerId !== sectionDrag?.id) return;
    sectionDrag.pointer.move(viewport.raycaster(event));
    event.stopImmediatePropagation();
    viewport.invalidate();
  }

  function end(event) {
    if (!sectionDrag || (event && event.pointerId !== sectionDrag.id)) return;
    const { pointer, id, orbit } = sectionDrag;
    sectionDrag = null;
    pointer.up();
    viewport.controls.enabled = orbit;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    event?.stopImmediatePropagation();
    viewport.invalidate();
  }

  const leave = () => { hovering = false; clearProbe(); };
  const events = { pointerdown: down, pointermove: move, pointerup: end, pointercancel: end, lostpointercapture: end, pointerleave: leave };
  for (const [type, handler] of Object.entries(events)) canvas.addEventListener(type, handler, true);

  function remove(key) {
    const layer = drawn[key];
    if (!layer) return;
    if (key === 'section') end();
    viewport.remove(layer);
    delete drawn[key];
  }

  function layer(key, visible, make, options) {
    if (!visible) remove(key);
    else if (drawn[key]) drawn[key].set?.(options);
    else {
      drawn[key] = make();
      viewport.add(drawn[key]);
    }
  }

  const sectionMoved = (at) => setLayers({ sectionAt: at });
  function draw(view, layers, physics) {
    const { json } = view;
    const drag = physics === 'drag';
    const range = (field) => layers.ranges[field] ?? view.ranges[field];
    const field = drag ? 'cp' : 'T';
    const surface = { range: range(field), map: FIELDS[field].map, theme: currentTheme };
    const section = { axis: layers.sectionAxis, at: layers.sectionAt, field: layers.sectionField,
      range: range(layers.sectionField === 'T' ? 'air' : layers.sectionField), solidRange: range('T'),
      cells: layers.cells, onMove: sectionMoved, theme: currentTheme };
    const stream = { colour: layers.streamColour, range: range(layers.streamColour === 'T' ? 'air' : layers.streamColour),
      animate: true, theme: currentTheme };
    const hotspot = { theme: currentTheme };
    layer('surface', layers.surface, () => surfaceLayer(json, parseSurface(view.surface), surface), surface);
    layer('section', layers.section, () => sectionLayer(json, view.volume, section), section);
    layer('streamlines', layers.streamlines, () => streamLayer(json, parseStreamlines(view.streamlines), stream), stream);
    layer('hotspot', !drag && layers.hotspot, () => hotspotLayer(json, hotspot), hotspot);
    viewport.invalidate();
  }

  function redraw({ view, layers, setup }) {
    resultError = null;
    if (!view) return;
    try { draw(view, layers, setup.physics); } catch { resultError = 'Result layers unavailable.'; }
  }

  function sync(state, previous) {
    const { part, setup, view, job, layers, plan } = state;
    const newPart = part?.id !== previous?.part?.id;
    const newView = view !== previous?.view;
    const focus = view?.json.focus, focusChanged = newView && !sameFocus(focus, previous?.view?.json.focus);
    if (newPart) {
      partRequest?.abort();
      viewport.setPart(null);
      meshError = null;
      if (part) {
        const request = new AbortController();
        partRequest = request;
        getPartMesh(part.id, request.signal).then((buffer) => {
          if (request.signal.aborted) return;
          viewport.setPart(buffer);
          if (!store().view) viewport.fit();
        }).catch(() => {
          if (request.signal.aborted) return;
          meshError = 'Part mesh unavailable.';
          report();
        });
      }
    }
    if (focusChanged) viewport.setFocus(focus ?? null);
    if (newView || (!view && (newPart || geometryChanged(setup, previous?.setup) || plan?.place !== previous?.plan?.place))) {
      if (view) {
        const place = job.plan?.place ?? placement(job.part.bounds, job.setup);
        viewport.setPlacement({ ...place, box: view.json.box }, { mount: view.json.mount, editable: false });
      } else {
        viewport.setPlacement(plan?.place ?? preview(part, setup), { mount: setup.mount, editable: true });
      }
      viewport.setMode(view ? 'result' : 'setup');
    }
    if (newView) for (const key of Object.keys(drawn)) remove(key);
    const layerChange = view && layers !== previous?.layers;
    if (newView || layerChange) redraw(state);
    if (newView && view && (!previous?.view || focusChanged)) viewport.fit(focus);
    if (newPart || newView || layerChange) report();
  }

  const off = usePart.subscribe(sync);
  sync(store());
  return {
    setTheme(next) {
      if (next === currentTheme) return;
      currentTheme = next;
      viewport.setTheme(next);
      redraw(store());
      report();
    },
    dispose() {
      off();
      offMargins();
      offHover();
      partRequest?.abort();
      end();
      for (const [type, handler] of Object.entries(events)) canvas.removeEventListener(type, handler, true);
      viewport.dispose();
      clearProbe();
    },
  };
}

export function CfdViewport() {
  const connection = useRef(null);
  const palette = usePalette();
  const [renderError, setRenderError] = useState(null);
  const part = usePart((s) => s.part), partError = usePart((s) => s.partError), uploading = usePart((s) => s.uploading);
  const loading = usePart((s) => s.viewLoading && !s.view);
  const attach = useCallback((element) => {
    if (!element) return;
    const initialTheme = theme();
    let instance;
    try { instance = createViewport(element, { theme: initialTheme }); } catch {
      setRenderError('3D view unavailable.');
      return;
    }
    const stopObserving = observeInsets(instance, element.parentElement);
    const connected = connectViewport(instance, initialTheme, setRenderError);
    connection.current = connected;
    return () => { stopObserving(); connected.dispose(); connection.current = null; };
  }, []);
  useEffect(() => { connection.current?.setTheme(theme()); }, [palette]);

  const error = renderError || partError;
  const status = error || (uploading ? 'Loading CAD…' : loading ? 'Loading result…' : !part ? 'No CAD part' : null);
  return <>
    <div ref={attach} className="cfd-viewport" />
    {status && <div className="cfd-message glass glass--strong" role={error ? 'alert' : 'status'}>{status}</div>}
  </>;
}
