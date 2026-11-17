// The cross-section at one place along the beam, and the stresses through its depth there on the same height scale:
// the bending stress (a straight line through the neutral axis) and the shear stress (largest near it, with a jump
// where the width does). The place is the crosshair's, else where the bending stress is largest.
import { useRef } from 'react';
import { Tile } from '../../components/layout/Bento.jsx';
import { useElementSize } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { sectionOutline, stressProfile } from '../../engine/beam/section.js';
import { useUnits } from './format.js';

// the least height of the drawing, and the room over it (the stresses at the top fibre) and under it (those at the
// bottom, then the three captions)
const MIN_H = 170, MAX_H = 320, ABOVE = 20, BELOW = 40;

// the shear and the moment at x: just left of a jump
function at(r, x) {
  let i = r.x.findIndex((v) => v >= x);
  if (i < 0) i = r.x.length - 1;
  if (i === 0) return { V: r.V[0], M: r.M[0] };
  const u = (x - r.x[i - 1]) / ((r.x[i] - r.x[i - 1]) || 1);
  return { V: r.V[i - 1] + u * (r.V[i] - r.V[i - 1]), M: r.M[i - 1] + u * (r.M[i] - r.M[i - 1]) };
}

export function SectionStress({ result, design, hoverX }) {
  const ref = useRef(null), { width: W, height: box } = useElementSize(ref), C = usePalette(), U = useUnits();
  // as tall as the tile leaves room for, within reason
  const H = Math.max(MIN_H, Math.min(MAX_H, box));
  const x = hoverX ?? result.max.sigma.x, { V, M } = at(result, x), sec = result.section;
  const prof = stressProfile(sec, M, V), out = sectionOutline(design.section);
  const sMax = Math.max(...prof.map((p) => Math.abs(p.sigma)), 1e-12), tMax = Math.max(...prof.map((p) => p.tau), 1e-12);
  // three columns: the shape, the bending stress about its zero line, the shear stress from its zero line
  const col = W / 3, scale = Math.min((H - ABOVE - BELOW) / out.h, (col - 24) / out.w), top = ABOVE + (H - ABOVE - BELOW - out.h * scale) / 2;
  const Y = (y) => top + (out.h - y) * scale, y0 = Y(0), y1 = Y(out.h), yN = Y(sec.yBar);
  const sx = col * 1.5, sw = col / 2 - 14, tx = col * 2 + 14, tw = col - 28;
  const sigma = prof.map((p) => `${sx + p.sigma / sMax * sw} ${Y(p.y)}`).join('L'), tau = prof.map((p) => `${tx + p.tau / tMax * tw} ${Y(p.y)}`).join('L');
  const ends = [prof[prof.length - 1], prof[0]];
  return (
    <Tile className="section-stress" title="Stress through the depth" unit={`at ${U.length(x)}`}
      hint="Bending stress σ = M·y / I, zero at the neutral axis. Shear stress τ = V·Q / (I·b), largest near it.">
      <div className="section-stress__view" ref={ref}>
        {W > 0 && <svg role="img" aria-label="The cross-section with its bending and shear stress through the depth" viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
          <path d={out.d} fill={C.ink} fillOpacity="0.8" fillRule="evenodd" transform={`translate(${col / 2} ${y0}) scale(${scale} ${-scale})`} />
          {/* the neutral axis across all three */}
          <line x1={8} x2={W - 8} y1={yN} y2={yN} stroke={C.axis} strokeWidth="1" strokeDasharray="4 3" />
          <line x1={sx} x2={sx} y1={y1} y2={y0} stroke={C.axis} strokeWidth="1" />
          <path d={`M${sx} ${y0}L${sigma}L${sx} ${y1}z`} fill={C['t-peak']} fillOpacity="0.16" stroke={C['t-peak']} strokeWidth="1.5" strokeLinejoin="round" />
          {ends.map((p, i) => <text key={i} className="chart__label" x={sx + (p.sigma < 0 ? -1 : 1) * 4} y={i ? y0 + 14 : y1 - 5} textAnchor={p.sigma < 0 ? 'end' : 'start'}>{U.stress(p.sigma)}</text>)}
          <line x1={tx} x2={tx} y1={y1} y2={y0} stroke={C.axis} strokeWidth="1" />
          <path d={`M${tx} ${y0}L${tau}L${tx} ${y1}z`} fill={C['t-fluid']} fillOpacity="0.16" stroke={C['t-fluid']} strokeWidth="1.5" strokeLinejoin="round" />
          <text className="chart__label" x={tx + 4} y={y1 - 5}>{U.stress(tMax)}</text>
          <text className="chart__axis-title" x={col / 2} y={H - 2} textAnchor="middle">Section</text>
          <text className="chart__axis-title" x={sx} y={H - 2} textAnchor="middle">Bending σ</text>
          <text className="chart__axis-title" x={tx + tw / 2} y={H - 2} textAnchor="middle">Shear τ</text>
        </svg>}
      </div>
    </Tile>
  );
}
