// How far to trust the answer, the one place for it: the solver's expected error for this kind of sink
// (docs/thermal-solver.md §5.4), the spread between the model's alternatives, the closed-form check where it applies
// and every validity flag raised (and the energy balance, when it is off); beside it the CFD check (CfdCheck).
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { KeyValues, StatusNote } from '../../components/ui/display.jsx';
import { fmt } from '../../lib/format.js';
import { CfdCheck } from './CfdCheck.jsx';

const HINT = 'Expected error is against a careful experiment, itself good to ±3–5%. The closed-form check is an independent hand calculation; more than 15% apart means a bug. Details are in docs/thermal-solver.md §5.4.';

export function Accuracy({ result }) {
  const s = result.summary, t0 = s.tier0, diff = t0 ? (s.Rth / t0.Rth - 1) * 100 : null;
  // the solve's own energy balance, a caution only when it is off
  const flags = [...s.flags, ...(Math.abs(s.balance) > 0.005 ? [`The energy balance is off by ${fmt(s.balance * 100, 1, true)}%: the solve did not settle.`] : [])];
  return (
    <Section id="th-accuracy" title="Accuracy" hint={HINT}>
      <Bento>
        <Tile span={12} spanXl={4} className="accuracy-solver" title="Solver" hint={s.band ? `The model spread covers ${s.band.what}.` : undefined}>
          <div className="trust">
            <KeyValues items={[
              ['Expected error, thermal resistance', s.expected.rth],
              ['Expected error, pressure drop', s.expected.dp],
              ...(s.band ? [['Model spread', `${fmt(s.band.lo, 3)}–${fmt(s.band.hi, 3)} K/W`]] : []),
              ...(t0 ? [['Closed-form check', `${fmt(t0.Rth, 3)} K/W, solver ${fmt(diff, 1, true)}%${t0.valid ? '' : ' (outside its range)'}`]] : []),
            ]} />
            {flags.length > 0
              ? <ul className="trust__flags">{flags.map((f) => <StatusNote as="li" key={f} state="warn" label="Caution">{f}</StatusNote>)}</ul>
              : <StatusNote state="good" label="In range">Every correlation is inside its fitted range.</StatusNote>}
          </div>
        </Tile>
        <CfdCheck />
      </Bento>
    </Section>
  );
}
