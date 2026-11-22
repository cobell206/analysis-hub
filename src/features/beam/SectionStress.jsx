// The stress distribution over the cross-section, on one height scale: the section shaded by its bending stress
// (compression one colour, tension the other, fading to the neutral axis), the bending stress as arrows from the cut
// face (σ = M·y / I, a straight line through the neutral axis), and the shear stress (τ = V·Q / (I·b), largest near
// the neutral axis, with a jump where the width does). With no crosshair each is at its worst place along the beam
// (the largest moment, the largest shear force, which the plots mark); with one, both are at the crosshair.
// With no result the section is still drawn if its dimensions are valid.
import { useId, useRef } from 'react';
import { Tile } from '../../components/layout/Bento.jsx';
import { useElementSize } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { sectionErrors, sectionOutline, stressProfile } from '../../engine/beam/section.js';
import { useUnits } from './format.js';

// the most height of the drawing, the room over it (the stress at the top fibre) and under it (the bottom's)
const MAX_H = 360, ABOVE = 20, BELOW = 20;
// the bending arrows: their spacing, the shortest drawn, and the head's length and half width, px
const ROW = 13, SHORT = 9, HEAD = 5, WING = 2.6;

// the shear and the moment at x: just left of a jump
function at(r, x) {
  let i = r.x.findIndex((v) => v >= x);
  if (i < 0) i = r.x.length - 1;
  if (i === 0) return { V: r.V[0], M: r.M[0] };
  const u = (x - r.x[i - 1]) / ((r.x[i] - r.x[i - 1]) || 1);
  return { V: r.V[i - 1] + u * (r.V[i] - r.V[i - 1]), M: r.M[i - 1] + u * (r.M[i] - r.M[i - 1]) };
}

export function SectionStress({ result, design, hoverX }) {
  const ref = useRef(null), { width: W, height: box } = useElementSize(ref), C = usePalette(), U = useUnits(), gid = useId().replace(/:/g, '');
  // as tall as the tile leaves room for, within reason
  const H = Math.min(MAX_H, box);
  const sec = result?.section, peak = hoverX === null || hoverX === undefined, here = sec && !peak ? at(result, hoverX) : null;
  const M = here?.M ?? result?.max.M.value, V = here?.V ?? result?.max.V.value;
  const prof = sec ? stressProfile(sec, M, V) : [], out = sectionOutline(design.section);
  const sMax = Math.max(...prof.map((p) => Math.abs(p.sigma)), 1e-12), tMax = Math.max(...prof.map((p) => p.tau), 1e-12);
  // three columns: the shape, the bending stress about its zero line, the shear stress from its zero line
  const col = W / 3, scale = Math.min((H - ABOVE - BELOW) / out.h, (col - 28) / out.w), top = ABOVE + (H - ABOVE - BELOW - out.h * scale) / 2;
  const Y = (y) => top + (out.h - y) * scale, y0 = Y(0), y1 = Y(out.h), yN = sec ? Y(sec.yBar) : null;
  const sx = col * 1.5, sw = col / 2 - 16, tx = col * 2 + 16, tw = col - 32;
  // tension one colour, compression the other; the shear its own
  const tone = (s) => (s < 0 ? C['t-fluid'] : C['t-peak']), shear = C.accent;
  const sTop = prof.at(-1)?.sigma, sBot = prof[0]?.sigma, px = (s) => s / sMax * sw;
  // the bending stress at a height on the drawing: a straight line through the neutral axis
  const sigmaAt = (y) => (y < yN ? sTop * (yN - y) / ((yN - y1) || 1) : sBot * (y - yN) / ((y0 - yN) || 1));
  const rows = [];
  for (let y = y1 + ROW / 2; sec && y < y0; y += ROW) { const len = px(sigmaAt(y)); if (Math.abs(len) >= SHORT) rows.push({ y, len, color: tone(len) }); }
  const tau = prof.map((p) => `${tx + p.tau / tMax * tw} ${Y(p.y)}`).join('L'), tPeak = prof.reduce((a, p) => (p.tau > a.tau ? p : a), prof[0]);
  const tY = tPeak && (Y(tPeak.y) - 6 < y1 + 12 ? Y(tPeak.y) + 15 : Y(tPeak.y) - 6);
  const draw = Number.isFinite(scale) && scale > 0 && (sec || !sectionErrors(design.section).length);
  return (
    <Tile className="section-stress" title="Stress distribution" state={sec ? undefined : 'empty'} unit={sec ? peak ? 'at maximum M and V' : `at x = ${U.length(hoverX)}` : undefined}
      hint="Bending stress σ = M·y / I, zero at the neutral axis: compression one colour, tension the other. Shear stress τ = V·Q / (I·b), largest near it.">
      <div className="section-stress__view" ref={ref}>
        {draw && <svg role="img" aria-label={sec ? 'The cross-section shaded by its bending stress, with the bending and shear stress through the depth' : 'Cross-section'} viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
          {sec && <defs>
            {/* in the section's own axes: y up from the bottom fibre */}
            <linearGradient id={`${gid}s`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={out.h}>
              <stop offset="0" stopColor={tone(sBot)} stopOpacity={0.85 * Math.abs(sBot) / sMax} />
              <stop offset={sec.yBar / out.h} stopColor={C.ink} stopOpacity="0.1" />
              <stop offset="1" stopColor={tone(sTop)} stopOpacity={0.85 * Math.abs(sTop) / sMax} />
            </linearGradient>
            <linearGradient id={`${gid}t`} gradientUnits="userSpaceOnUse" x1={tx} y1="0" x2={tx + tw} y2="0">
              <stop offset="0" stopColor={shear} stopOpacity="0.06" />
              <stop offset="1" stopColor={shear} stopOpacity="0.4" />
            </linearGradient>
          </defs>}
          <g transform={`translate(${col / 2} ${y0}) scale(${scale} ${-scale})`} fillRule="evenodd">
            <path d={out.d} fill={C.ink} fillOpacity="0.14" />
            <path d={out.d} fill={sec ? `url(#${gid}s)` : 'none'} stroke={C.ink} strokeOpacity="0.55" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </g>
          {sec && <>
            {/* the neutral axis across all three */}
            <line x1={8} x2={W - 8} y1={yN} y2={yN} stroke={C.axis} strokeWidth="1" strokeDasharray="4 3" />

            {/* bending: the cut face, the stress as arrows from it, its line */}
            <line x1={sx} x2={sx} y1={y1} y2={y0} stroke={C.axis} strokeWidth="1" />
            <path d={`M${sx} ${yN}L${sx + px(sTop)} ${y1}L${sx} ${y1}z`} fill={tone(sTop)} fillOpacity="0.14" />
            <path d={`M${sx} ${yN}L${sx + px(sBot)} ${y0}L${sx} ${y0}z`} fill={tone(sBot)} fillOpacity="0.14" />
            {rows.map((a) => {
              const tip = sx + a.len, d = Math.sign(a.len);
              return <g key={a.y} stroke={a.color} fill={a.color}>
                <line x1={sx} x2={tip - d * HEAD} y1={a.y} y2={a.y} strokeWidth="1.2" />
                <path d={`M${tip} ${a.y}l${-d * HEAD} ${-WING}v${2 * WING}z`} stroke="none" />
              </g>;
            })}
            <path d={`M${sx + px(sTop)} ${y1}L${sx} ${yN}`} stroke={tone(sTop)} strokeWidth="1.5" strokeLinecap="round" />
            <path d={`M${sx + px(sBot)} ${y0}L${sx} ${yN}`} stroke={tone(sBot)} strokeWidth="1.5" strokeLinecap="round" />
            {[[sTop, y1 - 6], [sBot, y0 + 15]].map(([s, y], i) => <text key={i} className="chart__label" x={sx + (s < 0 ? -1 : 1) * 2} y={y} textAnchor={s < 0 ? 'end' : 'start'}>{U.stress(s)}</text>)}

            {/* shear */}
            <line x1={tx} x2={tx} y1={y1} y2={y0} stroke={C.axis} strokeWidth="1" />
            <path d={`M${tx} ${y0}L${tau}L${tx} ${y1}z`} fill={`url(#${gid}t)`} stroke={shear} strokeWidth="1.5" strokeLinejoin="round" />
            <text className="chart__label" x={tx + 6} y={tY}>{U.stress(tMax)}</text>
          </>}
        </svg>}
      </div>
    </Tile>
  );
}
