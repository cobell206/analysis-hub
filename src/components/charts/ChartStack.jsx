// Charts stacked on one x axis: each plot's name at its top left, the same left margin for all (the widest their y
// labels need) so their plots line up, one crosshair through all of them and the x axis only under the bottom one.
// plots: [{ key, name, plot, height, fill }] (fill: this plot grows to take the height the stack is given beyond its
// natural one, e.g. a tile stretched to its row); the rest (xLabel, xUnit, onScrub, cursorX, hoverX, onHoverX, …)
// goes to every chart. Without hoverX the stack keeps its own crosshair.
import { useCallback, useState } from 'react';
import { Chart } from './Chart.jsx';

export function ChartStack({ plots, label, hoverX, onHoverX, ...shared }) {
  const [needs, setNeeds] = useState({});
  const [own, setOwn] = useState(null);
  const gutter = Math.max(0, ...plots.map((p) => needs[p.key] || 0));
  const report = useCallback((key, need) => setNeeds((n) => (n[key] === need ? n : { ...n, [key]: need })), []);
  const linked = hoverX !== undefined;
  const hover = { hoverX: linked ? hoverX : own, onHoverX: (x) => { if (!linked) setOwn(x); onHoverX?.(x); } };
  return (
    <div className="chart-stack" role="group" aria-label={label}>
      {plots.map((p, i) => (
        <div className={p.fill ? 'chart-stack__item chart-stack__item--fill' : 'chart-stack__item'} key={p.key}>
          <span className="chart-stack__name" style={{ left: gutter }}>{p.name}</span>
          <Chart plot={p.plot} label={p.label || p.name} height={p.height} fill={p.fill} gutter={gutter} onGutter={(need) => report(p.key, need)}
            xAxis={i === plots.length - 1} {...hover} {...shared} />
        </div>
      ))}
    </div>
  );
}
