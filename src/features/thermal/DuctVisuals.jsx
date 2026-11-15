// The open-sink CFD check's pictures (server/cfd/ductFields.js): the air around and through the sink, from the side
// and from above, colored by its speed with streamlines, the top view marking how the air splits between the fins and
// the way around them; over them the speed's scale and what the pointer reads.
import { useRef, useState } from 'react';
import { Figure } from '../../components/ui/Figure.jsx';
import { useCanvas } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { drawDuctView } from '../../lib/draw/duct2d.js';
import { fmt } from '../../lib/format.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';

function View({ v, view, label, onRead, at, axis, share }) {
  const C = usePalette(), picker = useRef(null);
  const ref = useCanvas((cv) => { picker.current = drawDuctView(cv, { v, view, C, uMax: v.uMax, at: at?.view === view ? at : null, axis, share }); }, [v, view, C, at, axis, share]);
  const onMove = (e) => { const r = e.currentTarget.getBoundingClientRect(), p = picker.current?.(e.clientX - r.left, e.clientY - r.top); onRead(p ? { ...p, view } : null); };
  return <canvas ref={ref} className="figure__canvas" role="img" aria-label={label} onPointerMove={onMove} onPointerLeave={() => onRead(null)} />;
}

export function DuctVisuals({ v, share }) {
  const [at, setAt] = useState(null), g = v.geo;
  const where = (p) => (p.view === 'side' ? `${fmt(p.h, 0)} mm above the floor` : `${fmt(Math.abs(p.h), 0)} mm from the centreline`);
  return (
    <div className="cfd-visuals cfd-visuals--duct">
      <div className="cfd-visuals__key">
        <HeatLegend lo={0} hi={v.uMax} mark={at?.speed} label="Velocity magnitude, m/s" gradient={SPEED_GRADIENT} />
        <p className="figure__read" aria-live="polite">
          {at && Number.isFinite(at.speed)
            ? <><b>{fmt(at.speed, 2)} m/s</b> · {fmt(Math.abs(at.x), 0)} mm {at.x < 0 ? 'before the sink' : 'from the sink\'s front'} · {where(at)}</>
            : at ? 'A fin' : <>Inlet <b>{fmt(v.V, 2)} m/s</b></>}
        </p>
      </div>
      <Figure title={`Velocity magnitude, side plane y = ${fmt(g.yPlane, 1)} mm`} hintLabel="the side plane" hint={`A vertical plane through the channel ${fmt(g.yPlane, 1)} mm from the centreline, the flow left to right; the fins stand either side of it. Color is the air's speed.`}>
        <View v={v} view="side" label="The air's speed and streamlines from the side" onRead={setAt} at={at} />
      </Figure>
      <Figure title={`Velocity magnitude, mid-height plane z = ${fmt(g.zPlane, 0)} mm`} hintLabel="the mid-height plane" hint={`A plane ${fmt(g.zPlane, 0)} mm above the floor, the fins' mid-height, across the whole duct, with the CFD's split of the air between the fins and the way around them. The CFD solved one half; the other is its mirror.`}>
        <View v={v} view="top" label="The air's speed and streamlines from above, with the split of the air" onRead={setAt} at={at} axis share={share} />
      </Figure>
    </div>
  );
}
