// The fasteners view's React side: mounts lib/joint3d/viewport.js once, then hands it the joint's model whenever the
// design, its result or the theme changes, the labels in the page's units, and the check picked in the Checks table.
import { useEffect, useMemo, useRef } from 'react';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { partNames, plateName } from '../../lib/joint/design.js';
import { jointModel } from '../../lib/joint3d/model.js';
import { createJointViewport } from '../../lib/joint3d/viewport.js';
import { useUnits } from './format.js';

// The model's colours from the palette (hooks/useTheme): the series colours for the parts, the loads as the beam page
// draws them, the joint tokens for the rest.
export function jointColors(C) {
  return {
    steel: C['joint-steel'], body: C['joint-body'], edge: C['joint-edge'], hatch: C['joint-hatch'], cone: C['joint-cone'],
    cut: parseFloat(C['joint-cut']) || 0, ink: C.ink, surface: C.surface, load: C['t-peak'], reaction: C['t-fluid'],
    tones: [C['t-fluid'], C['t-fin']], tapped: C['t-base'],
  };
}

const dark = () => getComputedStyle(document.documentElement).colorScheme === 'dark';

// What each anchor and dimension says: the fastener, each load on it, each part's name with its colour.
export function jointLabels(design, r, U, colors) {
  if (design.kind === 'pin') {
    const p = design.pin, names = partNames(p), F = U.force(r.load);
    return {
      pin: r.pin.spring ? `${U.length(p.d)} spring pin` : `${U.length(p.d)} pin, ${r.pin.material.label}`,
      pullRight: F, pullLeft: F,
      inner: { text: names.inner, swatch: colors.tones[0] }, outer: { text: names.outer, swatch: colors.tones[1] },
    };
  }
  const b = design.bolt, tapped = b.fastening === 'tapped', P = U.force(r.load.axial), V = U.force(r.load.shear);
  const out = {
    head: `${r.thread.name} × ${U.length(b.length)}, ${r.grade.label.replace(/^Class /, 'class ')}`,
    axialUp: P, axialDown: P, shearLeft: V, shearRight: V, grip: `grip ${U.length(r.geometry.grip)}`,
  };
  if (tapped) out.engagement = `engaged ${U.length(r.geometry.engagement)}`;
  b.members.forEach((m, i) => {
    out[`plate${i}`] = { text: plateName(b, i), swatch: tapped && i === b.members.length - 1 ? colors.tapped : colors.tones[i % 2] };
  });
  return out;
}

export function JointView({ design, result, picked = null, title, hint }) {
  const ref = useRef(null), view = useRef(null), C = usePalette(), U = useUnits();
  const colors = useMemo(() => jointColors(C), [C]);
  useEffect(() => {
    const viewport = createJointViewport(ref.current);
    view.current = viewport;
    return () => { viewport.dispose(); view.current = null; };
  }, []);
  useEffect(() => {
    const viewport = view.current;
    if (!viewport) return;
    viewport.setTheme({ dark: dark(), surface: colors.surface });
    viewport.setModel(result ? jointModel(design, result, colors) : null);
  }, [design, result, colors]);
  useEffect(() => { view.current?.setLabels(result ? jointLabels(design, result, U, colors) : {}); }, [design, result, U, colors]);
  useEffect(() => { view.current?.setPicked(picked); }, [picked, design, result, colors]);
  useEffect(() => { view.current?.describe(`${title} in 3D, to scale; drag to turn it`); }, [title]);
  return (
    <div className="joint-view">
      <div className="joint-view__canvas" ref={ref} />
      <div className="joint-view__head tile__title"><h3>{title}</h3>{hint && <InfoTip label={title}>{hint}</InfoTip>}</div>
    </div>
  );
}
