// The main plot: the heat sink in 3D (drag to orbit, pinch or ctrl-scroll to zoom; three.js, lib/sink3d, with the 2D
// canvas over it for the marks and the pointer, or that canvas alone without WebGL), the solid or the coolant on a
// temperature scale fitted to it over the whole run, sliced at an x, y or z of choice to see inside it (the part
// between the cut and the camera taken away, the cut faced with the cells there, the coolant's too). Over the drawing:
// what it shows and the slice (top left), the legend (bottom middle), the flow lines, placing probes and the camera's
// views (bottom right); the playback dock gives the moment shown. Pointing at any part reads its temperature; clicking a fin or pin
// picks it for the axial profile, or (placing probes) pins a probe there. The hottest and coolest points of what is
// shown are marked. Show CFD instead: an open sink's CFD streamlines through and around it in 3D over its temperatures
// (the lines on the speed scale beside the temperature's), or the flat views (CfdView); a ducted sink's CFD pictures;
// before a check for this design, the button that runs it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '../../components/ui/Button.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Segmented } from '../../components/ui/Segmented.jsx';
import { RangeField } from '../../components/ui/fields.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { useCanvas, useOrbit, ZOOM_RESET } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { drawSink, patchAt, sinkPatches } from '../../lib/draw/sink3d.js';
import { useThermal } from '../../state/thermal.js';
import { useCfd } from '../../state/cfd.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { fieldAt, runRange } from '../../lib/thermal/mesh.js';
import { cellWhere, extremes } from '../../lib/thermal/probe.js';
import { cx, fmt } from '../../lib/format.js';
import { DEMO } from '../../lib/demo.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';
import { ProbeList, useProbes } from './Probes.jsx';
import { CfdView, useCfdBusy } from './CfdCheck.jsx';
import { useSinkView } from './useSinkView.js';

const D2R = Math.PI / 180;
const CAMS = {
  // from the outlet's side, so the flow runs into the sink from the left and out of it toward the viewer
  iso: { yaw: 56 * D2R, pitch: 26 * D2R },
  front: { yaw: 180 * D2R, pitch: 4 * D2R },
  side: { yaw: 90 * D2R, pitch: 4 * D2R },
  top: { yaw: 90 * D2R, pitch: 89 * D2R },
};
const VIEWS = [['iso', 'Iso view', 'viewIso'], ['front', 'Front view, into the inlet', 'viewFront'], ['side', 'Side view', 'viewSide'], ['top', 'Top view', 'viewTop']]
  .map(([value, label, icon]) => ({ value, ariaLabel: label, title: label, label: <Icon name={icon} /> }));
const SHOWS = [{ value: 'solid', label: 'Solid' }, { value: 'fluid', label: 'Coolant' }];
const SLICES = [{ value: '', label: 'No slice' }, { value: 'x', label: 'x', title: 'Slice across the flow, at a distance from the inlet' },
  { value: 'y', label: 'y', title: 'Slice along the flow, at a distance across the base' }, { value: 'z', label: 'z', title: 'Slice parallel to the base, at a height above its underside' }];
// the parts the 3D view marks the hottest and coolest of, by show (lib/thermal/probe's src letters): the solid
// includes the sources' surfaces under the base, so its hottest agrees with the hottest source
const PARTS = { solid: ['b', 'f', 'p'], cfd: ['b', 'f', 'p'], fluid: ['u'] };
// room kept clear around the drawing for the controls over it: at the bottom, up to the legend where it lies
function roomIn(cv) {
  const legend = cv.closest('.field-view')?.querySelector('.viewport__over--legend'), h = cv.clientHeight;
  const box = cv.getBoundingClientRect(), at = legend?.getBoundingClientRect(), over = at && at.top < box.bottom ? box.bottom - at.top + 14 : 0;
  return { x: 24, y: 64, bottom: Math.min(h * 0.45, Math.max(64, over)) };
}

// What the open-sink check's flow depends on (server/cfd/duct.js): the base's footprint, the fins and the coolant. The
// check solves the flow only, so the heat (power, sources, material, the load over time) doesn't change its lines.
const flowKey = (d) => JSON.stringify([d.base.L, d.base.W, d.fin, d.coolant]);
// The open-sink CFD check's 3D streamlines, when the check ran on the flow of the design whose field is drawn (the
// last solved design's while a new one is on its way: its lines go over its own mesh, not the next design's)
function useCfdFlow(design) {
  const { job, forDesign } = useCfd();
  const v = job?.status === 'done' && job.result?.kind === 'duct' ? job.result.visual : null;
  const same = useMemo(() => !!forDesign && flowKey(JSON.parse(forDesign)) === flowKey(design), [forDesign, design]);
  return v?.lines3d?.length && same ? v : null;
}
const CFD_VIEWS = [{ value: 'lines', label: 'Streamlines', title: 'The CFD\'s streamlines in 3D, over the solver\'s temperatures' }, { value: 'planes', label: 'Planes', title: 'The air\'s speed on a plane from the side and one from above' }];

// fieldDesign: the design the result is for; transient: the current load runs over time, so playback picks the moment
export function FieldView({ result, design, fieldDesign = design, transient, state }) {
  const C = usePalette();
  const { placing, slice, cfdView, flowLines } = useThermal((s) => s.field);
  const setField = (p) => useThermal.getState().setField(p);
  const pick = useThermal((s) => s.pick), played = useThermal((s) => s.pb.t), playing = useThermal((s) => s.pb.playing) && transient, cfdBusy = useCfdBusy(), flow = useCfdFlow(fieldDesign);
  // with a steady load there is no playback dock, so a run kept from before shows where it settled
  const t = transient ? played : null;
  // cfd: the CFD view; lines: an open sink's streamlines in the 3D drawing; otherwise the CFD's pictures in place of the
  // drawing (kept mounted, hidden, so its handlers stay)
  const chosen = useThermal((s) => s.show), cfd = !DEMO && chosen === 'cfd', lines = cfd && !!flow && cfdView !== 'planes';
  const show = lines ? 'cfd' : cfd ? 'solid' : chosen;
  const [cam, setCam] = useState(CAMS.iso);
  const [zoom, setZoom] = useState(ZOOM_RESET);
  const [hover, setHover] = useState(null);
  const m = result?.mesh;
  // the slice's range along its axis, and where it is (the middle until moved)
  const span = slice.axis === 'x' ? m?.L ?? design.base.L : slice.axis === 'y' ? m?.W ?? design.base.W : (m?.tb ?? design.base.t) + (m?.H ?? design.fin.H);
  const at = slice.at === null ? span / 2 : Math.min(span, slice.at);
  // the three.js view, or without it (and for the CFD's streamlines) the sink drawn on the 2D canvas
  const { host, view, status, fail } = useSinkView(), flat = lines || status === 'none';
  const patches = useMemo(() => m && flat && sinkPatches(m), [m, flat]);
  const field = useMemo(() => result && fieldAt(result, t), [result, t]);
  // one scale for the whole run, so the colors mean the same temperature at every moment of the playback, fitted to
  // the part on screen (the coolant, or the solid, and the coolant too where a slice shows its face): from its coolest
  // once settled (a warm-up's cold start below it reads as the scale's cold end) to its hottest at any moment
  const part = show === 'fluid' ? 'fluid' : slice.axis && !lines ? 'all' : 'solid';
  const scale = useMemo(() => {
    if (!result) return null;
    const [lo, hi] = runRange(result, part);
    return [lo, Math.max(hi, lo + 0.5)];
  }, [result, part]);
  // the flow lines' own two colors: the inlet's temperature and the coolant's hottest
  const coolant = useMemo(() => result && [result.summary.Tin, runRange(result, 'fluid')[1]], [result]);
  // the marks: the hottest and coolest points (ext) and the probes; placing: a click pins a probe instead of picking
  const probes = useProbes(m);
  useEffect(() => {
    if (!placing) return undefined;
    const esc = (e) => { if (e.key === 'Escape') useThermal.getState().setField({ placing: false }); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [placing]);
  const marks = useMemo(() => {
    const out = [], e = field && extremes(field, PARTS[show]);
    if (e?.hi) out.push({ p: cellWhere(m, e.hi).p, kind: 'hi', T: e.hi.T }, { p: cellWhere(m, e.lo).p, kind: 'lo', T: e.lo.T });
    for (const pr of probes) out.push({ p: pr.where.p, kind: 'probe', n: pr.n, color: C[`probe-${pr.n}`] });
    return out;
  }, [field, show, m, probes, C]);
  const cut = useMemo(() => (slice.axis && !lines ? { axis: slice.axis, at } : null), [slice.axis, at, lines]);
  // what the last drawing has under a point: hit(x, y) → { src, i, tag }; its streamlines' points in sight (flow)
  const drawn = useRef(null);
  const ref = useCanvas((cv) => {
    const drawing = { mesh: m, field, scale, show, cam, zoom, C, pick, marks, slice: cut, pad: roomIn(cv) };
    if (field && flat) {
      const d = drawSink(cv, { ...drawing, patches, flow: lines ? flow : null });
      drawn.current = { flow: d.flow, hit: (x, y) => d.patches[patchAt(d, x, y)] };
    } else if (field && status === 'ready') {
      try { view.current.draw(cv, { ...drawing, flowLines, coolant, playing }); } catch { fail(); return; }
      drawn.current = view.current;
    } else {
      cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
      view.current?.clear();
      drawn.current = null;
    }
  }, [patches, m, field, scale, show, cam, zoom, C, pick, flow, lines, marks, cut, flat, status, flowLines, coolant, playing, fail]);

  const local = (e) => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const read = (e) => {
    if (!field) return null;
    const [x, y] = local(e);
    if (lines) {
      // the nearest streamline point in sight within 8 px, else the sink under the pointer
      let best = null, bd = 64;
      for (const q of drawn.current?.flow || []) { const d = (q.px - x) ** 2 + (q.py - y) ** 2; if (d < bd) { bd = d; best = q; } }
      if (best) return { part: 'Air, CFD', speed: best.s, x: best.x, z: best.z, fin: undefined };
    }
    const pa = drawn.current?.hit(x, y);
    if (!pa) return null;
    const src = { b: field.base, f: field.fin, u: field.fluid }[pa.src];
    return { ...pa.tag, T: src[pa.i], cell: { src: pa.src, i: pa.i } };
  };
  useOrbit(ref, cam, setCam, {
    minPitch: -60,
    view: zoom,
    onZoom: setZoom,
    onHover: (e) => setHover(e ? read(e) : null),
    onTap: (e) => {
      const r = read(e), st = useThermal.getState();
      if (placing) { if (r?.cell) st.addProbe(r.cell.src, cellWhere(m, r.cell).p); return; }
      st.setPick(r && Number.isInteger(r.fin) ? (r.fin === pick ? null : r.fin) : pick);
    },
  });

  const label = lines ? 'Heat sink temperature with the CFD\'s streamlines through and around it in its duct, 3D view' : `Heat sink temperature, 3D view${slice.axis ? `, sliced at ${slice.axis} = ${fmt(at, 0)} mm` : ''}`;
  const shows = SHOWS.map((option) => ({ ...option, disabled: !field }));
  if (!DEMO) shows.push({ value: 'cfd', label: <>CFD{cfdBusy && <Icon name="spinner" className="icon-spin" />}</>, title: 'The CFD check on this design' });
  const showSeg = <Segmented label="Show" className={lines || !cfd ? 'glass' : undefined} value={chosen} onChange={(v) => { useThermal.getState().setShow(v); setHover(null); }} options={shows} />;
  const viewSeg = cfd && flow && <Segmented label="CFD view" className={lines ? 'glass' : undefined} value={lines ? 'lines' : 'planes'} onChange={(v) => { setField({ cfdView: v }); setHover(null); }} options={CFD_VIEWS} />;
  return (
    <Tile className="field-tile" span={8} rows={2} state={state}>
      {cfd && !lines && <div className="cfd-view"><div className="cfd-view__bar">{showSeg}{viewSeg}</div><CfdView result={result} design={design} /></div>}
      <div className="field-view" hidden={cfd && !lines}>
        <div className="viewport">
          <div ref={host} className="viewport__gl" hidden={flat} />
          <canvas ref={ref} className={cx('viewport__canvas', placing && 'is-placing')} aria-label={label} role="img" />
          <div className="viewport__over viewport__over--tl">
            {showSeg}
            {lines ? viewSeg : <Segmented label="Slice" className="glass" value={slice.axis || ''} onChange={(v) => setField({ slice: { axis: v || null, at: null } })} options={SLICES} />}
            {slice.axis && !lines && <div className="viewport__slider glass">
              <RangeField label={`${slice.axis} =`} min={0} max={span} step={0.5} value={at} onChange={(v) => setField({ slice: { axis: slice.axis, at: v } })} output={`${fmt(at, 0)} mm`} color="var(--accent)" />
            </div>}
          </div>
          {field && hover && Number.isFinite(hover.speed) && <div className="viewport__read glass" aria-live="polite">
            <b>{fmt(hover.speed, 2)} m/s</b>
            <span>{hover.part} · {hover.x < 0 ? `${fmt(-hover.x, 0)} mm before the sink` : hover.x > m.L ? `${fmt(hover.x - m.L, 0)} mm past it` : `x ${fmt(hover.x, 0)} mm`} · z {fmt(hover.z, 0)} mm</span>
          </div>}
          {field && hover && Number.isFinite(hover.T) && <div className="viewport__read glass" aria-live="polite">
            <b>{fmt(hover.T, 1)} °C</b>
            <span>{hover.part}{Number.isFinite(hover.x) ? ` · x ${fmt(hover.x, 0)} mm` : ''}{Number.isFinite(hover.z) ? ` · z ${fmt(hover.z, 1)} mm` : ''}</span>
          </div>}
          <div className="viewport__over viewport__over--br">
            {!flat && <IconButton icon="flow" label="Flow lines" aria-pressed={flowLines} className="viewport__probe glass" onClick={() => useThermal.getState().setFlowLines(!flowLines)} />}
            <IconButton icon="probe" label={placing ? 'Stop placing probes (Esc)' : 'Place probes: click the sink to pin one'} aria-pressed={placing} className="viewport__probe glass" disabled={!field && !placing} onClick={() => setField({ placing: !placing })} />
            <Segmented label="Camera" className="seg--icons glass" value={Object.keys(CAMS).find((k) => CAMS[k].yaw === cam.yaw && CAMS[k].pitch === cam.pitch) || ''}
              onChange={(k) => { setCam(CAMS[k]); setZoom(ZOOM_RESET); }} options={VIEWS} />
          </div>
        </div>
        <div className="viewport__over viewport__over--legend glass">
          <HeatLegend lo={scale?.[0]} hi={scale?.[1]} mark={hover?.T} label={lines ? 'Sink temperature, °C' : undefined} />
          {lines && <HeatLegend lo={0} hi={flow.uMax} mark={hover?.speed} label="Air speed (CFD), m/s" gradient={SPEED_GRADIENT} />}
        </div>
        <ProbeList mesh={m} field={field} probes={probes} placing={placing && !!field} />
      </div>
    </Tile>
  );
}
