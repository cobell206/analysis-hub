// The bolt pattern in plan, to scale: each bolt with its number and the shear it takes as an arrow (the longest: the
// most loaded), the bolt with the most tension and the one with the most shear marked, the bolts' centroid, and the
// point the loads act at with the transverse load's direction. Beside it, each bolt's tension and shear.
import { useRef } from 'react';
import { Table } from '../../components/ui/Table.jsx';
import { Ph } from '../../components/ui/display.jsx';
import { useElementWidth } from '../../hooks/useElementWidth.js';
import { usePalette } from '../../hooks/useTheme.js';
import { num, useUnits } from './format.js';

const H = 260, PAD = 46, ARROW = 46;

function Arrow({ x0, y0, x1, y1, color, width = 1.75 }) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 3) return null;
  const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
  return <g stroke={color} fill={color}>
    <line x1={x0} y1={y0} x2={x1 - ux * 6} y2={y1 - uy * 6} strokeWidth={width} />
    <path d={`M${x1} ${y1}L${x1 - ux * 8 - uy * 4} ${y1 - uy * 8 + ux * 4}L${x1 - ux * 8 + uy * 4} ${y1 - uy * 8 - ux * 4}z`} stroke="none" />
  </g>;
}

export function PatternDrawing({ design, result }) {
  const ref = useRef(null), W = useElementWidth(ref), C = usePalette(), U = useUnits();
  const p = design.bolt.pattern, r = result?.pattern, d = result?.thread.d, shear = result?.load.shear > 0, bolts = r?.bolts ?? [];
  // the model's box: the bolts and the load point (y up)
  const xs = [...bolts.map((q) => q.x), p.x], ys = [...bolts.map((q) => q.y), p.y];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const scale = Math.min((W - 2 * PAD - ARROW) / Math.max(x1 - x0, 1e-9), (H - 2 * PAD) / Math.max(y1 - y0, 1e-9), 16 / d * 1.5);
  const X = (x) => W / 2 + (x - (x0 + x1) / 2) * scale, Y = (y) => H / 2 - (y - (y0 + y1) / 2) * scale;
  const [unit, k] = U.unit('length');
  const vMax = Math.max(...bolts.map((q) => q.shear), 1e-9), a = p.angle * Math.PI / 180, load = C['t-peak'], react = C['t-fluid'];
  return (
    <div className="pattern">
      <div className="joint-drawing pattern__plan" ref={ref} style={{ minHeight: H }}>
        {r && W > 0 && <svg role="img" aria-label="The bolt pattern in plan: each bolt's shear, and where the loads act" viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
          {/* the centroid, and the arm from it to the load */}
          <path d={`M${X(r.centre[0]) - 6} ${Y(r.centre[1])}h12M${X(r.centre[0])} ${Y(r.centre[1]) - 6}v12`} stroke={C['ink-2']} strokeWidth="1" />
          <line x1={X(r.centre[0])} y1={Y(r.centre[1])} x2={X(p.x)} y2={Y(p.y)} stroke={C.axis} strokeWidth="1" strokeDasharray="4 3" />
          {bolts.map((q, i) => {
            const worst = i + 1 === r.worst.shearAt && shear || i + 1 === r.worst.axialAt && result.load.axial > 0, k = ARROW * q.shear / vMax;
            return <g key={i}>
              <circle cx={X(q.x)} cy={Y(q.y)} r={Math.max(5, d * scale / 2)} fill={worst ? load : C.ink} fillOpacity={worst ? 0.9 : 0.7} />
              {shear && <Arrow x0={X(q.x)} y0={Y(q.y)} x1={X(q.x) + k * q.vx / (q.shear || 1)} y1={Y(q.y) - k * q.vy / (q.shear || 1)} color={react} />}
              <text className="joint-drawing__label" x={X(q.x)} y={Y(q.y) - Math.max(5, d * scale / 2) - 5} textAnchor="middle" fill={C['ink-2']}>{i + 1}</text>
            </g>;
          })}
          {/* where the loads act: the transverse load's direction, or a dot for an axial load alone */}
          {shear ? <Arrow x0={X(p.x) - 34 * Math.cos(a)} y0={Y(p.y) + 34 * Math.sin(a)} x1={X(p.x)} y1={Y(p.y)} color={load} width={2.25} /> : <circle cx={X(p.x)} cy={Y(p.y)} r="4" fill={load} />}
          <text className="joint-drawing__label" x={X(p.x)} y={Y(p.y) + (Math.sin(a) > 0.3 && shear ? 30 : -10) + (Math.sin(a) < -0.3 && shear ? -32 : 0)} textAnchor="middle" fill={load}>{shear ? U.force(Math.abs(design.bolt.load.shear)) : U.force(design.bolt.load.axial)}</text>
        </svg>}
      </div>
      <Table variant="readout" className="pattern__table">
        <thead><tr><th scope="col">{`Bolt (x, y in ${unit})`}</th><th scope="col">Tension</th><th scope="col">Shear</th></tr></thead>
        <tbody>
          {r ? bolts.map((q, i) => (
            <tr key={i}>
              <th scope="row">{`${i + 1} (${num(q.x / k)}, ${num(q.y / k)})`}</th>
              <td className={i + 1 === r.worst.axialAt && q.axial > 0 ? 'is-worst' : undefined}>{U.force(q.axial)}</td>
              <td className={i + 1 === r.worst.shearAt && q.shear > 0 ? 'is-worst' : undefined}>{U.force(q.shear)}</td>
            </tr>
          )) : <tr><th scope="row"><Ph /></th><td><Ph /></td><td><Ph /></td></tr>}
        </tbody>
      </Table>
    </div>
  );
}
