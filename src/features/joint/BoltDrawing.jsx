// The bolted joint in section, to scale: the bolt (its shank plain, its threads lined), the plates with their
// clearance or threaded holes, the nut, the 30° pressure cone the plates' stiffness comes from (dashed),
// the grip and the thread engaged, and each bolt's loads.
import { useRef } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { plateName } from '../../lib/joint/design.js';
import { materialOf } from '../../lib/joint/materials.js';
import { useUnits } from './format.js';

const H = 340, TOP = 34, BOTTOM = 18, SIDE = 104;
const TAN = Math.tan(Math.PI / 6);

// an arrow from (x0, y0) to (x1, y1), its head at the end
function Arrow({ x0, y0, x1, y1, color }) {
  const len = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / len, uy = (y1 - y0) / len;
  return <g stroke={color} fill={color}>
    <line x1={x0} y1={y0} x2={x1 - ux * 6} y2={y1 - uy * 6} strokeWidth="1.75" />
    <path d={`M${x1} ${y1}L${x1 - ux * 8 - uy * 4} ${y1 - uy * 8 + ux * 4}L${x1 - ux * 8 + uy * 4} ${y1 - uy * 8 - ux * 4}z`} stroke="none" />
  </g>;
}

// a dimension beside the drawing: a line from y0 to y1 at x with ticks, its label to the right
function Dim({ x, y0, y1, label, color }) {
  return <g stroke={color} strokeWidth="1">
    <path d={`M${x - 4} ${y0}h8M${x} ${y0}V${y1}M${x - 4} ${y1}h8`} fill="none" />
    {label && <text className="joint-drawing__label" x={x + 8} y={(y0 + y1) / 2 + 4} stroke="none" fill={color}>{label}</text>}
  </g>;
}

export function BoltDrawing({ design, result }) {
  const ref = useRef(null), W = useElementWidth(ref), C = usePalette(), U = useUnits();
  const b = design.bolt, r = result, g = r.geometry, d = r.thread.d, tapped = b.fastening === 'tapped';
  const L = b.length, head = 0.65 * d, nut = 0.8 * d, last = b.members.at(-1), P = r.load.axial, V = r.load.shear;
  // the model, mm: z down from under the head, x from the bolt's axis
  const cone = g.dw / 2 + TAN * g.grip / 2, half = Math.max(cone + 0.6 * d, g.dw / 2 + 2.6 * d);
  const stack = g.clamped + (tapped ? last.t : 0), bottom = Math.max(L, stack + (tapped ? 0 : nut));
  const scale = Math.min((W - 2 * SIDE) / (2 * half), (H - TOP - (P > 0 ? 42 : BOTTOM)) / (head + bottom), 64 / d);
  const X = (x) => W / 2 + x * scale, Y = (z) => TOP + (head + z) * scale, px = (v) => v * scale;
  const ink = C.ink, load = C['t-peak'], dim = C['ink-2'], tones = [C['t-fluid'], C['t-fin']];
  const layers = [];
  let top = 0;
  for (const [i, m] of b.members.entries()) {
    const threaded = tapped && i === b.members.length - 1, name = plateName(b, i), hole = threaded ? d : g.dh;
    const title = `${name} · ${materialOf(m)?.label} · ${U.length(m.t)}`, available = px(half - hole / 2) - 6;
    const label = px(m.t) < 15 ? '' : [title, name].find((s) => 6.5 * s.length < available);
    layers.push({ top, t: m.t, hole, title, label, color: threaded ? C['t-base'] : tones[i % 2] });
    top += m.t;
  }
  // the thread's lines: a pitch apart, but no closer than 3 px
  const step = Math.max(px(r.thread.P), 3), y0t = Y(Math.min(g.shank, L)), yEnd = Y(L), lines = [];
  for (let y = y0t + step / 2; y < yEnd - 1; y += step) lines.push(y);
  const edge = X(half), yOther = Y(stack - last.t / 2), yLower = Y(stack) + 4, yEngaged = Y(g.clamped + g.engagement);
  return (
    <div className="joint-drawing" ref={ref}>
      {W > 0 && scale > 0 && <svg role="img" aria-label="Bolted joint section with plates and loads" viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
        {/* plates on both sides of the clearance or threaded hole */}
        {layers.map((m, i) => (
          <g key={i} fill={m.color} fillOpacity="0.2" stroke={m.color} strokeWidth="1">
            <title>{m.title}</title>
            <rect x={X(-half)} y={Y(m.top)} width={px(half - m.hole / 2)} height={px(m.t)} />
            <rect x={X(m.hole / 2)} y={Y(m.top)} width={px(half - m.hole / 2)} height={px(m.t)} />
            {m.label && <text className="joint-drawing__label" x={X(-half) + 6} y={Y(m.top) + px(m.t) / 2 + 4} stroke="none" fill={ink} fillOpacity="1">{m.label}</text>}
          </g>
        ))}
        {/* the pressure cone: from the head out to the middle of the grip and back */}
        {[-1, 1].map((s) => <path key={s} d={`M${X(s * g.dw / 2)} ${Y(0)}L${X(s * cone)} ${Y(g.grip / 2)}L${X(s * g.dw / 2)} ${Y(g.grip)}`} fill="none" stroke={C.accent} strokeWidth="1.25" strokeDasharray="4 3" />)}
        {/* the bolt: head, shank, threads */}
        <rect x={X(-g.dw / 2)} y={Y(-head)} width={px(g.dw)} height={px(head)} rx="2" fill={ink} fillOpacity="0.85" />
        <rect x={X(-d / 2)} y={Y(0)} width={px(d)} height={px(Math.min(g.shank, L))} fill={ink} fillOpacity="0.85" />
        <rect x={X(-d / 2)} y={y0t} width={px(d)} height={yEnd - y0t} fill={ink} fillOpacity="0.55" />
        {lines.map((y) => <line key={y} x1={X(-d / 2)} x2={X(d / 2)} y1={y + px(d) * 0.06} y2={y - px(d) * 0.06} stroke={C.surface} strokeWidth="1" strokeOpacity="0.7" />)}
        {!tapped && <g fill={ink} fillOpacity="0.85">
          <rect x={X(-g.dw / 2)} y={Y(g.clamped)} width={px(g.dw / 2 - d / 2)} height={px(nut)} rx="2" />
          <rect x={X(d / 2)} y={Y(g.clamped)} width={px(g.dw / 2 - d / 2)} height={px(nut)} rx="2" />
        </g>}
        <text className="joint-drawing__label" x={W / 2} y={Y(-head) - 8} textAnchor="middle" fill={ink}>{`${r.thread.name} × ${U.length(L)}, ${r.grade.label.replace(/^Class /, 'class ')}`}</text>
        {/* the grip and, in a tapped hole, the thread engaged */}
        <Dim x={edge + 14} y0={Y(0)} y1={Y(g.grip)} label={`grip ${U.length(g.grip)}`} color={dim} />
        {tapped && <>
          <Dim x={edge + 30} y0={Y(g.clamped)} y1={yEngaged} label="" color={dim} />
          <text className="joint-drawing__label" x={edge + 38} y={Math.max(yEngaged, Y(g.grip / 2) + 15) + 4} fill={dim}>{`Lₑ ${U.length(g.engagement)}`}</text>
        </>}
        {/* each bolt's axial and transverse loads */}
        {P > 0 && <>
          <Arrow x0={X(-half) + 14} y0={Y(0) - 4} x1={X(-half) + 14} y1={Y(0) - 34} color={load} />
          <Arrow x0={X(-half) + 14} y0={yLower} x1={X(-half) + 14} y1={yLower + 30} color={load} />
          <text className="joint-drawing__label" x={X(-half) + 24} y={Y(0) - 20} fill={load}>{U.force(P)}</text>
        </>}
        {V > 0 && layers.length > 0 && <>
          <Arrow x0={X(-half) - 4} y0={Y(layers[0].t / 2)} x1={X(-half) - 34} y1={Y(layers[0].t / 2)} color={load} />
          <Arrow x0={X(-half) - 34} y0={yOther} x1={X(-half) - 4} y1={yOther} color={load} />
          <text className="joint-drawing__label" x={X(-half) - 38} y={Y(layers[0].t / 2) - 8} textAnchor="start" fill={load}>{U.force(V)}</text>
        </>}
      </svg>}
    </div>
  );
}
