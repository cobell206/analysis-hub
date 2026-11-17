// The pinned joint, to scale, in two views. Left: a section along the pin, the tongue between its ears (or two
// plates) with the load on each and the planes the pin is sheared at (dashed). Right: one part face on, with the
// section left beside the hole (the tension check) and the two planes it tears out along (the tear-out check).
import { useRef } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { partNames } from '../../lib/joint/design.js';
import { useUnits } from './format.js';

const H = 340, TOP = 40, BOTTOM = 30;

function Arrow({ x0, x1, y, color }) {
  const s = Math.sign(x1 - x0) || 1;
  return <g stroke={color} fill={color}>
    <line x1={x0} x2={x1 - s * 6} y1={y} y2={y} strokeWidth="1.75" />
    <path d={`M${x1} ${y}l${-s * 8} -4v8z`} stroke="none" />
  </g>;
}

// face: the part shown face on ('inner' | 'outer'): the one whose checks are closest to their limit
export function PinDrawing({ design, result, face = 'inner' }) {
  const ref = useRef(null), W = useElementWidth(ref), C = usePalette(), U = useUnits();
  const p = design.pin, r = result, d = p.d, hole = r.pin.hole, double = p.shear === 'double', names = partNames(p);
  const ti = p.inner.t, to = p.outer.t, gap = p.gap, F = r.load;
  // along the pin, from the top: [part, its top, its thickness]
  const stack = double ? [['outer', 0, to], ['inner', to + gap, ti], ['outer', to + gap + ti + gap, to]] : [['inner', 0, ti], ['outer', ti + gap, to]];
  const T = stack[stack.length - 1][1] + stack[stack.length - 1][2], over = 0.45 * d;
  // the planes the pin is sheared at: the middle of each gap
  const planes = stack.slice(1).map(([, top]) => top - gap / 2);
  const q = p[face], reach = Math.max(p.inner.e, p.outer.e) + 0.9 * d;
  // one scale for both views: the section is 2·reach wide and the pin's length tall, the face reach + e wide and w tall
  const colW = W / 2, scale = Math.min((colW - 90) / (2 * reach), (colW - 70) / (q.e + reach), (H - TOP - BOTTOM) / Math.max(T + 2 * over, q.w), 80 / d);
  const px = (v) => v * scale, ink = C.ink, load = C['t-peak'], tone = { inner: C['t-fluid'], outer: C['t-fin'] };
  // the section: x from the pin's axis, y along the pin
  const ax = colW / 2, ay = TOP + (H - TOP - BOTTOM - px(T)) / 2, AX = (x) => ax + px(x), AY = (y) => ay + px(y);
  // the face view: x from the hole's centre, y across the part
  const bx = colW + colW / 2 + px(q.e - reach) / 2, by = TOP + (H - TOP - BOTTOM) / 2, BX = (x) => bx + px(x), BY = (y) => by + px(y);
  // toward its end the inner part runs left and the outer right, so the loads pull them apart
  const dir = face === 'inner' ? -1 : 1, phi = 55 * d / hole * Math.PI / 180, py = hole / 2 * Math.sin(phi), pxl = hole / 2 * Math.cos(phi);
  return (
    <div className="joint-drawing" ref={ref}>
      {W > 0 && scale > 0 && <svg role="img" aria-label="The pinned joint: a section along the pin, and one part face on" viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
        <text className="joint-drawing__title" x={ax} y={16} textAnchor="middle" fill={C['ink-2']}>Along the pin</text>
        <text className="joint-drawing__title" x={colW + colW / 2} y={16} textAnchor="middle" fill={C['ink-2']}>{`${names[face]}, face on`}</text>

        {/* the section: each part from its end past the pin to where its load comes in */}
        {stack.map(([k, top, t], i) => {
          const x0 = k === 'inner' ? -p.inner.e : -reach, x1 = k === 'inner' ? reach : p.outer.e, part = k === 'inner' || !double ? F : F / 2;
          const xa = k === 'inner' ? AX(reach) + 4 : AX(-reach) - 4;
          return <g key={i}>
            <rect x={AX(x0)} y={AY(top)} width={px(x1 - x0)} height={px(t)} fill={tone[k]} fillOpacity="0.2" stroke={tone[k]} strokeWidth="1" />
            {F > 0 && <Arrow x0={xa} x1={xa + (k === 'inner' ? 30 : -30)} y={AY(top + t / 2)} color={load} />}
            {F > 0 && <text className="joint-drawing__label" x={xa + (k === 'inner' ? 2 : -2)} y={AY(top + t / 2) - 7} textAnchor={k === 'inner' ? 'start' : 'end'} fill={load}>{U.force(part)}</text>}
          </g>;
        })}
        <rect x={AX(-d / 2)} y={AY(-over)} width={px(d)} height={px(T + 2 * over)} rx="2" fill={ink} fillOpacity="0.85" />
        {planes.map((y) => <line key={y} x1={AX(-d / 2) - 26} x2={AX(d / 2) + 26} y1={AY(y)} y2={AY(y)} stroke={C.accent} strokeWidth="1.75" strokeDasharray="5 3" />)}
        <text className="joint-drawing__label" x={ax} y={AY(T + over) + 16} textAnchor="middle" fill={ink}>{r.pin.spring ? `${U.length(d)} spring pin` : `${U.length(d)} pin, ${r.pin.material.label}`}</text>

        {/* the face: the part, its hole and the pin in it */}
        <path d={`M${BX(dir * q.e)} ${BY(-q.w / 2)}H${BX(-dir * reach)}M${BX(-dir * reach)} ${BY(q.w / 2)}H${BX(dir * q.e)}V${BY(-q.w / 2)}`} fill="none" stroke={tone[face]} strokeWidth="1" />
        <rect x={BX(Math.min(dir * q.e, -dir * reach))} y={BY(-q.w / 2)} width={px(q.e + reach)} height={px(q.w)} fill={tone[face]} fillOpacity="0.2" />
        <circle cx={BX(0)} cy={BY(0)} r={px(hole / 2)} fill={C.surface} stroke={tone[face]} strokeWidth="1" />
        <circle cx={BX(0)} cy={BY(0)} r={px(d / 2)} fill={ink} fillOpacity="0.85" />
        {/* tension: the section left beside the hole */}
        {[-1, 1].map((s) => <line key={s} x1={BX(0)} x2={BX(0)} y1={BY(s * hole / 2)} y2={BY(s * q.w / 2)} stroke={C.accent} strokeWidth="2" />)}
        {/* tear-out: the two planes from the hole to the end */}
        {[-1, 1].map((s) => <line key={s} x1={BX(dir * pxl)} x2={BX(dir * q.e)} y1={BY(s * py)} y2={BY(s * py)} stroke={load} strokeWidth="2" strokeDasharray="5 3" />)}
        <text className="joint-drawing__label" x={BX(0)} y={BY(q.w / 2) + 16} textAnchor="middle" fill={C.accent}>{`${U.length(q.w - hole)} beside the hole`}</text>
        <text className="joint-drawing__label" x={BX(dir * q.e / 2)} y={BY(-q.w / 2) - 7} textAnchor="middle" fill={load}>tear-out</text>
        {F > 0 && <Arrow x0={BX(-dir * reach) - dir * 4} x1={BX(-dir * reach) - dir * 34} y={BY(0)} color={load} />}
      </svg>}
    </div>
  );
}
