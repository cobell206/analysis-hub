// The beam page before the beam carries anything: under the diagram, the loads to start from (each puts one on the
// beam and opens Settings at Loads, where its size and place are set), and beside it the cross-section to scale with
// its sizes and what is known of the beam without a load: its mass and its flexural rigidity.
import { useRef } from 'react';
import { Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Stat } from '../../components/ui/display.jsx';
import { useElementSize } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { sectionOutline } from '../../engine/beam/section.js';
import { useBeam } from '../../state/beam.js';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';
import { num, useUnits } from './format.js';

// puts a load of a kind on the beam (or its own weight) and shows where to set it
function start(kind) {
  const beam = useBeam.getState();
  if (kind === 'self') beam.set('selfWeight', true);
  else {
    beam.addLoad();
    const loads = useBeam.getState().design.loads;
    if (kind !== 'point') beam.setLoadKind(loads[loads.length - 1].id, kind);
  }
  const drawer = useSettingsDrawer.getState();
  drawer.setSection(kind === 'self' ? 'beam' : 'loads');
  drawer.setOpen(true);
}

export function AddLoads() {
  return (
    <div className="beam-unloaded">
      <h3>No load on the beam</h3>
      <div className="beam-unloaded__kinds">
        <Button variant="primary" icon="plus" onClick={() => start('point')}>Point load</Button>
        <Button icon="plus" onClick={() => start('dist')}>Distributed load</Button>
        <Button icon="plus" onClick={() => start('moment')}>Moment</Button>
        <Button icon="plus" onClick={() => start('self')}>Self-weight</Button>
      </div>
    </div>
  );
}

// the drawing's height, and the room its two dimensions take (the depth's at the left, the width's on top)
const H = 230, DIM = 34;

export function SectionCard({ result, design }) {
  const ref = useRef(null), { width: W } = useElementSize(ref), C = usePalette(), U = useUnits();
  const out = sectionOutline(design.section), s = result.summary;
  const scale = Math.min((H - DIM - 12) / out.h, (W - 2 * DIM - 24) / out.w), w = out.w * scale, h = out.h * scale;
  const x0 = (W - w) / 2, y0 = DIM + (H - DIM - 12 - h) / 2, [lu, lk] = U.unit('length');
  // a dimension: its line between two ticks, its number beside it
  const tick = 4, dx = x0 - 14, dy = y0 - 14;
  return (
    <Tile className="section-card" title="Cross-section">
      <div className="section-card__view" ref={ref}>
        {W > 0 && <svg role="img" aria-label={`The cross-section: ${num(out.h / lk)} ${lu} deep, ${num(out.w / lk)} ${lu} wide`} viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
          <path d={out.d} transform={`translate(${W / 2} ${y0 + h}) scale(${scale} ${-scale})`} fill={C.ink} fillOpacity="0.16" fillRule="evenodd" stroke={C.ink} strokeOpacity="0.6" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          <g stroke={C['ink-2']} strokeWidth="1">
            <path d={`M${dx} ${y0}V${y0 + h}M${dx - tick} ${y0}h${2 * tick}M${dx - tick} ${y0 + h}h${2 * tick}`} />
            <path d={`M${x0} ${dy}H${x0 + w}M${x0} ${dy - tick}v${2 * tick}M${x0 + w} ${dy - tick}v${2 * tick}`} />
          </g>
          <text className="chart__label" x={dx - 8} y={y0 + h / 2} textAnchor="end" dominantBaseline="middle">{`${num(out.h / lk)} ${lu}`}</text>
          <text className="chart__label" x={W / 2} y={dy - 8} textAnchor="middle">{`${num(out.w / lk)} ${lu}`}</text>
        </svg>}
      </div>
      <div className="section-card__stats">
        <Stat label="Beam mass" value={U.mass(s.mass)} sub={U.lineMass(s.mass / (design.L / 1000))} />
        <Stat label="Flexural rigidity, EI" value={U.rigidity(s.EI)} />
      </div>
    </Tile>
  );
}
