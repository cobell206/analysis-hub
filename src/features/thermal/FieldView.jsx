// The temperature field tile: the heat sink in 3D (orbit, zoom, the solid, the coolant or both), a section across the
// flow, or the base's underside, all on one temperature scale with its legend. On a wide screen the page shows the
// three at once (only: one view, no switch): the 3D one with the tools, the legend and the probes, the flat ones
// compact over the charts that share their axes, on the 3D view's scale. Pointing at any part reads its
// temperature; clicking a fin or pin picks it for the charts beside, or (placing probes) pins a probe there. The
// hottest and coolest points of what is shown are marked. During a transient it shows the field at the playback time. After an open sink's CFD check (for this design), the 3D view can show the CFD's streamlines
// through and around the sink in its temperatures, the lines on the speed scale under the temperature's.
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '../../components/ui/Button.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { RangeField } from '../../components/ui/fields.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { useCanvas, useOrbit, zoomAbout, ZOOM_MAX, ZOOM_MIN, ZOOM_RESET } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { drawSink, patchAt, sinkPatches } from '../../lib/draw/sink3d.js';
import { drawSection, drawUnderside } from '../../lib/draw/sink2d.js';
import { useThermal } from '../../state/thermal.js';
import { useCfd } from '../../state/cfd.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { fieldAt, fieldRange } from '../../lib/thermal/mesh.js';
import { cellWhere, extremes } from '../../lib/thermal/probe.js';
import { followed } from '../../lib/thermal/series.js';
import { cx, fmt } from '../../lib/format.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';
import { timeText } from './format.js';
import { ProbeList, useProbes } from './Probes.jsx';

const D2R = Math.PI / 180;
const CAMS = {
  // the inlet toward the viewer, so the flow comes out of the screen's lower left into the sink
  iso: { yaw: 145 * D2R, pitch: 30 * D2R },
  front: { yaw: 180 * D2R, pitch: 4 * D2R },
  side: { yaw: 90 * D2R, pitch: 4 * D2R },
  top: { yaw: 90 * D2R, pitch: 89 * D2R },
};
const VIEWS = [{ value: '3d', label: '3D' }, { value: 'section', label: 'Section' }, { value: 'under', label: 'Underside' }];
const SHOWS = [{ value: 'solid', label: 'Solid' }, { value: 'fluid', label: 'Coolant' }, { value: 'both', label: 'Both' }];
// the parts the 3D view marks the hottest and coolest of, by show (lib/thermal/probe's src letters): the solid
// includes the sources' surfaces under the base, so its hottest agrees with the hottest source
const PARTS = { solid: ['b', 'f', 'p'], cfd: ['b', 'f', 'p'], fluid: ['u'], both: ['b', 'f', 'p', 'u'] };
// a flat view's margins beside the 3D one, the same as the charts under it (their y labels' gutter, their right
// margin), so the underside's length lines up with the chart of temperatures along the flow
export const ALIGN = { l: 48, r: 12 };
const CFD_SHOW = { value: 'cfd', label: 'CFD flow', title: 'The CFD check\'s streamlines, colored by air speed, over the solver\'s temperatures' };

// What the open-sink check's flow depends on (server/cfd/duct.js): the base's footprint, the fins and the coolant. The
// check solves the flow only, so the heat (power, sources, material, the load over time) doesn't change its lines.
const flowKey = (d) => JSON.stringify([d.base.L, d.base.W, d.fin, d.coolant]);
// The open-sink CFD check's 3D streamlines, when the check ran on this design's flow
function useCfdFlow() {
  const design = useThermal((s) => s.design), { job, forDesign } = useCfd();
  const v = job?.status === 'done' && job.result?.kind === 'duct' ? job.result.visual : null;
  const same = useMemo(() => !!forDesign && flowKey(JSON.parse(forDesign)) === flowKey(design), [forDesign, design]);
  return v?.lines3d?.length && same ? v : null;
}

export function FieldView({ result, stale, only }) {
  const C = usePalette();
  const chosenView = useThermal((s) => s.field.view), xCut = useThermal((s) => s.field.cut), view = only || chosenView;
  const { placing, ext, fit } = useThermal((s) => s.field), flat = only && only !== '3d';
  const setField = (p) => useThermal.getState().setField(p);
  const setView = (v) => setField({ view: v }), setXCut = (x) => setField({ cut: x });
  const pick = useThermal((s) => s.pick), t = useThermal((s) => s.pb.t), flow = useCfdFlow();
  const chosen = useThermal((s) => s.show), show = chosen === 'cfd' && !flow ? 'both' : chosen, cfd = view === '3d' && show === 'cfd';
  const [cam, setCam] = useState(CAMS.iso);
  const [zoom, setZoom] = useState(ZOOM_RESET);
  const [hover, setHover] = useState(null);
  const m = result.mesh;
  const xs = xCut === null ? m.L * 0.5 : Math.min(m.L, xCut);
  const patches = useMemo(() => sinkPatches(m), [m]);
  const field = useMemo(() => fieldAt(result, t), [result, t]);
  // one scale for the whole run, so the colors mean the same temperature at every moment of the playback: over the
  // solid and coolant together, or (fit) over only the part on screen, to see small differences within it
  // (the flat views beside the 3D one take its scale, so one legend serves all three)
  const scaleView = flat ? '3d' : view, cfdScale = scaleView === '3d' && show === 'cfd';
  const part = !fit ? 'all' : scaleView === 'under' ? 'under' : scaleView === '3d' && (show === 'solid' || show === 'fluid') ? show : cfdScale ? 'solid' : 'all';
  const scale = useMemo(() => {
    const nUnder = (m.xb.length - 1) * (m.yb.length - 1);
    let [lo, hi] = fieldRange(result.steady, part, nUnder);
    for (const fr of result.frames) { const [a, b] = fieldRange(fr.field, part, nUnder); lo = Math.min(lo, a); hi = Math.max(hi, b); }
    return [lo, Math.max(hi, lo + 0.5)];
  }, [result, part, m]);
  // the marks: the hottest and coolest points (ext) and the probes; placing: a click pins a probe instead of picking
  const probes = useProbes(m);
  useEffect(() => {
    if (!placing || flat) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setField({ placing: false }); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [placing, flat]);
  const marks2d = useMemo(() => ({ ext, probes: probes.map((pr) => ({ cell: pr.cell, n: pr.n, color: C[`probe-${pr.n}`] })) }), [ext, probes, C]);
  const marks3d = useMemo(() => {
    const out = [];
    if (ext) {
      const e = extremes(field, PARTS[show]);
      if (e.hi) out.push({ p: cellWhere(m, e.hi).p, kind: 'hi', T: e.hi.T }, { p: cellWhere(m, e.lo).p, kind: 'lo', T: e.lo.T });
    }
    for (const pr of probes) out.push({ p: pr.where.p, kind: 'probe', n: pr.n, color: C[`probe-${pr.n}`] });
    return out;
  }, [ext, field, show, m, probes, C]);
  const drawn = useRef([]), picker = useRef(null);
  const ref = useCanvas((cv) => {
    if (view === '3d') drawn.current = drawSink(cv, { patches, mesh: m, field, scale, show, cam, zoom, C, pick, flow, marks: marks3d });
    else if (view === 'section') picker.current = drawSection(cv, { mesh: m, field, scale, xmm: xs, C, follow: followed(m, field, pick), marks: marks2d, align: flat ? ALIGN : null });
    else picker.current = drawUnderside(cv, { mesh: m, field, scale, C, marks: marks2d, align: flat ? ALIGN : null });
  }, [view, patches, m, field, scale, show, cam, zoom, C, pick, xs, flow, marks3d, marks2d, flat]);

  const local = (e) => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const read3d = (e) => {
    const [x, y] = local(e);
    if (cfd) {
      // the nearest streamline point in sight within 8 px, else the sink under the pointer
      let best = null, bd = 64;
      for (const q of drawn.current.flow || []) { const d = (q.px - x) ** 2 + (q.py - y) ** 2; if (d < bd) { bd = d; best = q; } }
      if (best) return { part: 'Air, CFD', speed: best.s, x: best.x, z: best.z, fin: undefined };
    }
    const k = patchAt(drawn.current, x, y);
    if (k === null) return null;
    const pa = patches[k], src = { b: field.base, f: field.fin, u: field.fluid }[pa.src];
    return { ...pa.tag, T: src[pa.i], cell: { src: pa.src, i: pa.i } };
  };
  useOrbit(ref, cam, view === '3d' ? setCam : () => {}, {
    minPitch: -60,
    view: zoom,
    onZoom: view === '3d' ? setZoom : undefined,
    onHover: (e) => setHover(e ? (view === '3d' ? read3d(e) : picker.current?.(...local(e))) : null),
    onTap: (e) => {
      const r = view === '3d' ? read3d(e) : picker.current?.(...local(e)), st = useThermal.getState();
      if (placing) { if (r?.cell) st.addProbe(r.cell.src, cellWhere(m, r.cell).p); return; }
      st.setPick(r && Number.isInteger(r.fin) ? (r.fin === pick ? null : r.fin) : pick);
    },
  });

  const zoomBy = (f) => { const cv = ref.current; setZoom((z) => zoomAbout(z, f, cv.clientWidth / 2, cv.clientHeight / 2, cv.clientWidth, cv.clientHeight)); };
  const presets = view === '3d' && (
    <Segmented label="Camera" value={Object.keys(CAMS).find((k) => CAMS[k].yaw === cam.yaw && CAMS[k].pitch === cam.pitch) || ''}
      onChange={(k) => { setCam(CAMS[k]); setZoom(ZOOM_RESET); }}
      options={[{ value: 'iso', label: 'Iso' }, { value: 'front', label: 'Front' }, { value: 'side', label: 'Side' }, { value: 'top', label: 'Top' }]} />
  );
  const readout = <>
    {hover && Number.isFinite(hover.speed) && <div className="viewport__read glass" aria-live="polite">
      <b>{fmt(hover.speed, 2)} m/s</b>
      <span>{hover.part} · {hover.x < 0 ? `${fmt(-hover.x, 0)} mm before the sink` : hover.x > m.L ? `${fmt(hover.x - m.L, 0)} mm past it` : `${fmt(hover.x, 0)} mm along`} · {fmt(hover.z, 0)} mm up</span>
    </div>}
    {hover && Number.isFinite(hover.T) && <div className="viewport__read glass" aria-live="polite">
      <b>{fmt(hover.T, 1)} °C</b>
      <span>{hover.part}{Number.isFinite(hover.x) ? ` · ${fmt(hover.x, 0)} mm along` : ''}{Number.isFinite(hover.z) ? ` · ${fmt(hover.z, 1)} mm up` : ''}</span>
    </div>}
  </>;
  const label = cfd ? 'Heat sink temperature with the CFD\'s streamlines through and around it in its duct, 3D view' : `Heat sink temperature, ${VIEWS.find((v) => v.value === view).label} view`;
  // a flat view beside the 3D one: compact, its drawing as tall as its width needs, the section's cut under it
  if (flat) return (
    <Tile className="field-tile field-tile--flat" title={view === 'under' ? 'Base underside temperature' : `Cross-section at x = ${fmt(xs, 0)} mm`}>
      <div className={stale ? 'field-view is-stale' : 'field-view'}>
        <div className="viewport viewport--auto">
          <canvas ref={ref} className={cx('viewport__canvas', placing && 'is-placing')} aria-label={label} role="img" />
          {readout}
        </div>
        {view === 'section' && <RangeField label="Cut at" min={0} max={m.L} step={0.5} value={xs} onChange={setXCut} output={`${fmt(xs, 0)} mm`} color="var(--accent)" />}
      </div>
    </Tile>
  );
  return (
    <Tile span={only ? 6 : 8} className="field-tile"
      actions={<>
        {!only && <Segmented label="View" value={view} onChange={(v) => { setView(v); setHover(null); }} options={VIEWS} />}
        {view === '3d' && <Segmented label="Show" value={show} onChange={(v) => { useThermal.getState().setShow(v); setHover(null); }} options={flow ? [...SHOWS, CFD_SHOW] : SHOWS} />}
      </>}>
      <div className={stale ? 'field-view is-stale' : 'field-view'}>
        <div className="viewport">
          <canvas ref={ref} className={cx('viewport__canvas', placing && 'is-placing')} aria-label={label} role="img" />
          <div className="viewport__chip glass" aria-live="polite">{t === null || !result.frames.length ? 'Steady' : timeText(t)}</div>
          {readout}
          <div className="viewport__tools glass">
            <IconButton size="sm" icon="probe" label="Place probes" aria-pressed={placing} onClick={() => setField({ placing: !placing })} />
            <IconButton size="sm" icon="extremes" label="Mark the hottest and coolest points" aria-pressed={ext} onClick={() => setField({ ext: !ext })} />
            {view === '3d' && <>
              <i className="viewport__sep" />
              <IconButton size="sm" icon="plus" label="Zoom in" disabled={zoom.z >= ZOOM_MAX} onClick={() => zoomBy(1.25)} />
              <IconButton size="sm" icon="minus" label="Zoom out" disabled={zoom.z <= ZOOM_MIN} onClick={() => zoomBy(0.8)} />
              <IconButton size="sm" icon="fit" label="Reset view" onClick={() => setZoom(ZOOM_RESET)} />
            </>}
          </div>
        </div>
        <div className="field-view__foot">
          <HeatLegend lo={scale[0]} hi={scale[1]} mark={hover?.T} label={cfd ? 'Sink temperature, °C' : undefined} />
          {cfd && <HeatLegend lo={0} hi={flow.uMax} mark={hover?.speed} label="Air speed (CFD), m/s" gradient={SPEED_GRADIENT} />}
          {view === 'section' && <div className="field-view__cut">
            <RangeField label="Cut at" min={0} max={m.L} step={0.5} value={xs} onChange={setXCut} output={`${fmt(xs, 0)} mm`} color="var(--accent)" />
          </div>}
          <div className="field-view__controls">
            <Segmented label="Color scale" value={fit} onChange={(v) => setField({ fit: v })} options={[{ value: false, label: 'Whole range', title: 'One scale over the solid and the coolant' }, { value: true, label: 'Fit to view', title: 'The scale spans only what this view shows' }]} />
            {presets}
          </div>
        </div>
        <ProbeList mesh={m} field={field} probes={probes} placing={placing} />
      </div>
    </Tile>
  );
}
