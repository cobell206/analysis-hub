// The probes: points the user pinned on the temperature views (FieldView), each read at the moment on screen in a
// list under the field and through the run in Warm-up. They are kept as points (state/thermal), so they stay put
// when the design changes and read the nearest cell of their part on the current mesh.
import { useMemo } from 'react';
import { IconButton } from '../../components/ui/Button.jsx';
import { useThermal } from '../../state/thermal.js';
import { cellNear, cellWhere, valueOf } from '../../lib/thermal/probe.js';
import { fmt } from '../../lib/format.js';

// The probes on mesh m: [{ n, cell, where }], those whose part the mesh has.
export function useProbes(m) {
  const probes = useThermal((s) => s.probes);
  return useMemo(() => (m ? probes : []).map((pr) => {
    const cell = cellNear(m, pr.src, pr.p);
    return cell && { n: pr.n, cell, where: cellWhere(m, cell) };
  }).filter(Boolean), [probes, m]);
}

// Where a probe is, in words
function placeText(m, { p: [x, y, z], part, fin }) {
  if (part.endsWith('its surface')) return part;
  if (part === 'Coolant') return `Coolant, ${fmt(x, 0)} mm along`;
  if (fin !== undefined) return `${part}, ${fmt(x, 0)} mm along, ${fmt(z - m.tb, 1)} mm up`;
  return `${part}, ${fmt(x, 0)} mm along, ${fmt(y, 0)} mm across`;
}

// A probe's number in its color
export const ProbeTag = ({ n }) => <span className="probe-tag" data-n={n}>{n}</span>;

// The probes at the moment shown: number, temperature, where, and a button to take each away. While placing probes
// with none yet, how to place one.
export function ProbeList({ mesh, field, probes, placing }) {
  if (!probes.length) return placing ? <p className="probe-hint">Click the sink to place a probe. Esc stops.</p> : null;
  const remove = useThermal.getState().removeProbe;
  return (
    <ul className="probe-list" aria-label="Probes">
      {probes.map((pr) => (
        <li key={pr.n} className="probe-chip">
          <ProbeTag n={pr.n} />
          <b>{fmt(valueOf(field, pr.cell), 1)} °C</b>
          <span>{placeText(mesh, pr.where)}</span>
          <IconButton size="sm" icon="close" label={`Remove probe ${pr.n}`} onClick={() => remove(pr.n)} />
        </li>
      ))}
    </ul>
  );
}
