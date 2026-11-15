// An agent's proposal (MCP propose_design), under the navbar until the user answers: its name and note,
// what it changes, and its numbers beside the design on screen. Only Load changes the design.
import { Button } from '../../components/ui/Button.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { answerProposal, useLive } from '../../state/live.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';

const ROWS = [['Tpeak', 'Hottest source', '°C', 1, 'lower'], ['Rth', 'Thermal resistance', 'K/W', 3, 'lower'], ['dp', 'Pressure drop', 'Pa', 1, 'lower'], ['mass', 'Mass', 'g', 0, 'lower']];

export function ProposalBanner() {
  const p = useLive((s) => s.proposal), r = useThermal((s) => s.solve.result);
  if (!p) return null;
  const now = r && { Tpeak: r.summary.Tpeak, Rth: r.summary.Rth, dp: r.summary.dp, mass: r.mass * 1000 };
  return (
    <div className="proposal agent-card glass glass--strong" role="dialog" aria-label={`An agent proposes ${p.name}`}>
      <p className="agent-card__title">An agent proposes <b>{p.name}</b></p>
      {p.note && <p className="agent-card__note">{p.note}</p>}
      {p.changes?.length > 0 && <ul className="proposal__changes">{p.changes.map((c, i) => <li key={i}><code>{c.path}</code> {c.by !== undefined ? `by ${c.by}` : `→ ${typeof c.value === 'object' ? JSON.stringify(c.value) : c.value}`}</li>)}</ul>}
      <Table variant="readout" wrap={false}>
        <thead><tr><th scope="col"><span className="visually-hidden">Result</span></th><th scope="col">On screen</th><th scope="col">Proposed</th></tr></thead>
        <tbody>{ROWS.map(([k, label, unit, dec]) => (
          <tr key={k}><th scope="row">{label}</th><td>{now ? `${fmt(now[k], dec)} ${unit}` : '…'}</td><td>{fmt(p.metrics?.[k], dec)} {unit}</td></tr>
        ))}</tbody>
      </Table>
      <div className="agent-card__actions">
        <Button size="sm" icon="close" onClick={() => answerProposal('dismissed')}>Dismiss</Button>
        <Button size="sm" icon="check" variant="primary" onClick={() => answerProposal('loaded')}>Load it</Button>
      </div>
    </div>
  );
}
