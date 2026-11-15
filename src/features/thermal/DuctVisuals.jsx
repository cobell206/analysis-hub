// The open-sink CFD check's pictures (server/cfd/ductFields.js): the air around and through the sink, from the side
// and from above, colored by its speed with streamlines; over them the speed's scale and what the pointer reads, and how
// the air divides at mid-length between the fins, over their tips and past their sides, each beside its share of the
// duct's open area (so a path taking more of the air than of the area is the easier one).
import { useRef, useState } from 'react';
import { Figure } from '../../components/ui/Figure.jsx';
import { useCanvas } from '../../hooks/useCanvas.js';
import { usePalette } from '../../hooks/useTheme.js';
import { drawDuctView } from '../../lib/draw/duct2d.js';
import { fmt } from '../../lib/format.js';
import { SPEED_GRADIENT } from '../../lib/heat.js';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';

function View({ v, view, label, onRead, at, axis }) {
  const C = usePalette(), picker = useRef(null);
  const ref = useCanvas((cv) => { picker.current = drawDuctView(cv, { v, view, C, uMax: v.uMax, at: at?.view === view ? at : null, axis }); }, [v, view, C, at, axis]);
  const onMove = (e) => { const r = e.currentTarget.getBoundingClientRect(), p = picker.current?.(e.clientX - r.left, e.clientY - r.top); onRead(p ? { ...p, view } : null); };
  return <canvas ref={ref} className="figure__canvas" role="img" aria-label={label} onPointerMove={onMove} onPointerLeave={() => onRead(null)} />;
}

// The paths' shares of the air (cfd: share, and tipShare and sideShare when the run has them) and of the open area
// (the half duct's cross-section less the fins at mid-length)
function split(g, cfd) {
  const tip = g.Hd - g.H, side = g.Wd - g.W / 2, solid = g.fins.reduce((a, [y0, y1]) => a + (y1 - y0), 0) * g.H;
  const areas = { fins: (g.W / 2) * g.H - solid, tip: (g.W / 2) * tip, side: side * g.Hd }, open = areas.fins + areas.tip + areas.side;
  const rows = [['Between the fins', cfd.share, areas.fins]];
  if (Number.isFinite(cfd.tipShare)) { if (tip > 0) rows.push(['Over the tips', cfd.tipShare, areas.tip]); if (side > 0) rows.push(['Past the sides', cfd.sideShare, areas.side]); }
  else rows.push(['Around them', 1 - cfd.share, areas.tip + areas.side]);
  return rows.map(([label, air, area]) => ({ label, air, area: area / open }));
}

export function DuctVisuals({ v, cfd }) {
  const [at, setAt] = useState(null), g = v.geo, paths = split(g, cfd);
  const where = (p) => (p.view === 'side' ? `${fmt(p.h, 0)} mm above the floor` : `${fmt(Math.abs(p.h), 0)} mm from the centreline`);
  return (
    <div className="cfd-visuals cfd-visuals--duct">
      <table className="air-split" aria-label="How the air divides at mid-length">
        <thead><tr><th scope="col">Air at mid-length</th><th scope="col">Of the air</th><th scope="col">Of the open area</th></tr></thead>
        <tbody>{paths.map((p) => <tr key={p.label}><th scope="row">{p.label}</th><td>{fmt(p.air * 100, 0)}%</td><td>{fmt(p.area * 100, 0)}%</td></tr>)}</tbody>
      </table>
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
        <View v={v} view="top" label="The air's speed and streamlines from above" onRead={setAt} at={at} axis />
      </Figure>
    </div>
  );
}
