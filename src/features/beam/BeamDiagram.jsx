// The beam as a free-body diagram: the beam, its supports, each load with its size above it (a couple's below) and
// each reaction below. The beam and its supports can be drawn before there is a result.
// Drawn on the plots' own x scale (left and right: the plots' margins), so a load sits over its mark in the shear and
// moment diagrams under it. Moving the pointer along it moves the crosshair the plots share.
import { useRef } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { supportsOf } from '../../lib/beam/design.js';
import { useUnits } from './format.js';

// heights, px: the loads' band, the beam, the supports and reactions under it
const TOP = 68, BAR = 10, BELOW = 62, H = TOP + BAR + BELOW;
// a point load's arrow stands taller than a distributed load's shape (28 px at most), so their sizes read on two rows
const ARROW = 46;

// an arrow from (x, y0) to (x, y1), its head at y1
function Arrow({ x, y0, y1, color }) {
  const s = Math.sign(y1 - y0) || 1;
  return <g stroke={color} fill={color}>
    <line x1={x} x2={x} y1={y0} y2={y1 - s * 6} strokeWidth="1.75" />
    <path d={`M${x} ${y1}l-4 ${-s * 8}h8z`} stroke="none" />
  </g>;
}

// a couple: three quarters of a circle about (x, y) with a head; clockwise when cw
function Couple({ x, y, cw, color }) {
  const r = 13, a0 = cw ? -200 : 20, a1 = cw ? 20 : -200, rad = (a) => a * Math.PI / 180;
  const p = (a) => [x + r * Math.cos(rad(a)), y + r * Math.sin(rad(a))];
  const [sx, sy] = p(a0), [ex, ey] = p(a1);
  // the head points along the arc's direction at its end
  const t = rad(a1) + (cw ? Math.PI / 2 : -Math.PI / 2), hx = Math.cos(t), hy = Math.sin(t);
  return <g stroke={color} fill="none">
    <path d={`M${sx} ${sy}A${r} ${r} 0 1 ${cw ? 1 : 0} ${ex} ${ey}`} strokeWidth="1.75" />
    <path d={`M${ex + hx * 7} ${ey + hy * 7}L${ex - hy * 4} ${ey + hx * 4}L${ex + hy * 4} ${ey - hx * 4}z`} fill={color} stroke="none" />
  </g>;
}

export function BeamDiagram({ design, result, left, right, hoverX, onHoverX }) {
  const ref = useRef(null), W = useElementWidth(ref), C = usePalette(), U = useUnits();
  const L = design.L, pw = Math.max(1, W - left - right), X = (x) => left + x / L * pw;
  const y0 = TOP, y1 = TOP + BAR, load = C['t-peak'], hold = C['ink-2'], react = C['t-fluid'];
  const loads = result ? design.loads : [];
  const dist = loads.filter((l) => l.kind === 'dist' && (l.w0 || l.w1)), wMax = Math.max(1e-12, ...dist.flatMap((l) => [Math.abs(l.w0), Math.abs(l.w1)]));
  const move = (e) => { const r = ref.current.getBoundingClientRect(); onHoverX(Math.max(0, Math.min(L, (e.clientX - r.left - left) / pw * L))); };
  // a label kept inside the drawing
  const anchor = (px) => (px < 60 ? 'start' : px > W - 60 ? 'end' : 'middle');
  return (
    <div className="beam-diagram" ref={ref} style={{ minHeight: H }}>
      {W > 0 && Number.isFinite(L) && L > 0 && <svg role="img" aria-label={result ? 'The beam, its supports, loads and reactions' : 'The beam and its supports'} viewBox={`0 0 ${W} ${H}`} style={{ height: H }}
        onPointerMove={onHoverX ? move : undefined} onPointerLeave={onHoverX ? () => onHoverX(null) : undefined}>
        {/* distributed loads: their shape over the beam, an arrow at each end and between */}
        {dist.map((l) => {
          const h0 = 6 + 22 * Math.abs(l.w0) / wMax, h1 = 6 + 22 * Math.abs(l.w1) / wMax, xa = X(l.x0), xb = X(l.x1), n = Math.max(1, Math.round((xb - xa) / 44));
          return <g key={l.id}>
            <path d={`M${xa} ${y0}V${y0 - (l.w0 ? h0 : 0)}L${xb} ${y0 - (l.w1 ? h1 : 0)}V${y0}z`} fill={load} fillOpacity="0.14" stroke={load} strokeWidth="1.25" />
            {Array.from({ length: n + 1 }, (_, k) => {
              const u = k / n, w = l.w0 + (l.w1 - l.w0) * u, h = 6 + 22 * Math.abs(w) / wMax;
              return Math.abs(w) / wMax < 0.02 ? null : <Arrow key={k} x={xa + (xb - xa) * u} y0={w > 0 ? y0 - h : y0 - 1} y1={w > 0 ? y0 - 1 : y0 - h} color={load} />;
            })}
            <text className="beam-diagram__label" x={xa + 2} y={y0 - Math.max(h0, h1) - 6} textAnchor="start" fill={load}>{l.w0 === l.w1 ? U.dist(l.w0) : `${U.dist(l.w0)} to ${U.dist(l.w1)}`}</text>
          </g>;
        })}
        {/* the beam */}
        <rect x={X(0)} y={y0} width={pw} height={BAR} rx="2" fill={C.ink} fillOpacity="0.85" />
        {/* supports: a pin is a triangle on the ground, a fixed end a wall */}
        {supportsOf(design).filter((s) => s.x >= 0 && s.x <= L).map((s, i) => {
          const x = X(s.x);
          if (s.kind === 'fixed') {
            const out = s.x > L / 2 ? 1 : -1;
            return <g key={i} stroke={hold} strokeWidth="1.5">
              <line x1={x} x2={x} y1={y0 - 16} y2={y1 + 16} />
              {[-12, -4, 4, 12, 20].map((dy) => <line key={dy} x1={x} x2={x + out * 7} y1={y0 + dy} y2={y0 + dy - 7} strokeWidth="1" />)}
            </g>;
          }
          return <g key={i} stroke={hold} strokeWidth="1.5" fill="none">
            <path d={`M${x} ${y1}l-9 14h18z`} />
            <line x1={x - 13} x2={x + 13} y1={y1 + 17} y2={y1 + 17} />
          </g>;
        })}
        {/* point loads and couples */}
        {loads.filter((l) => l.kind === 'point' && l.P).map((l) => (
          <g key={l.id}>
            <Arrow x={X(l.x)} y0={l.P > 0 ? y0 - ARROW : y0 - 1} y1={l.P > 0 ? y0 - 1 : y0 - ARROW} color={load} />
            <text className="beam-diagram__label" x={X(l.x)} y={y0 - ARROW - 6} textAnchor={anchor(X(l.x))} fill={load}>{U.force(Math.abs(l.P))}</text>
          </g>
        ))}
        {loads.filter((l) => l.kind === 'moment' && l.M).map((l) => (
          <g key={l.id}>
            <Couple x={X(l.x)} y={y0 + BAR / 2} cw={l.M > 0} color={load} />
            <text className="beam-diagram__label" x={X(l.x)} y={y1 + 28} textAnchor={anchor(X(l.x))} fill={load}>{U.moment(Math.abs(l.M) * 1000)}</text>
          </g>
        ))}
        {/* reactions: the force under each support, and a fixed end's moment under that */}
        {result && result.reactions.filter((s) => Math.abs(s.F) > 1e-9 || Math.abs(s.M) > 1e-9).map((s, i) => {
          const x = X(s.x), up = s.F >= 0, top = y1 + 22, tip = top + 22;
          return <g key={i}>
            {Math.abs(s.F) > 1e-9 && <Arrow x={x} y0={up ? tip : top} y1={up ? top : tip} color={react} />}
            <text className="beam-diagram__label" x={x + (anchor(x) === 'end' ? -8 : 8)} y={tip - 4} textAnchor={anchor(x) === 'end' ? 'end' : 'start'} fill={react}>
              {U.force(Math.abs(s.F))}{s.kind === 'fixed' && <tspan>{`, ${U.moment(Math.abs(s.M) * 1000)}`}</tspan>}
            </text>
          </g>;
        })}
        {hoverX !== null && <line x1={X(hoverX)} x2={X(hoverX)} y1={4} y2={H - 2} stroke={C['ink-2']} strokeWidth="1" />}
      </svg>}
    </div>
  );
}
