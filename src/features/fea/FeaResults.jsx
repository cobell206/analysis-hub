// The load case on show in key numbers and checks beside the view, and every case in the table under them, whose rows
// pick the case too. A factor of safety is only ever the server's, on a settled stress; without one its place says why,
// and the server's notes are behind the info buttons.
import { useShallow } from 'zustand/react/shallow';
import { Stack, Tile } from '../../components/layout/Bento.jsx';
import { InfoTip } from '../../components/ui/InfoTip.jsx';
import { Picker } from '../../components/ui/Picker.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { KeyValues, Ph, Stat, Status } from '../../components/ui/display.jsx';
import { fmt } from '../../lib/format.js';
import { caseTitle } from '../../lib/fea/setup.js';
import { pickCase, resultOf, useFea } from '../../state/fea.js';
import { checkRows, factorNote, governing, lengthText, peakState, stressText } from './format.js';

function useResult() {
  const [job, setup, part, caseIndex] = useFea(useShallow((s) => [s.job, s.setup, s.part, s.caseIndex]));
  return { job, setup, part, caseIndex, ...resultOf({ job, setup, part, caseIndex }) };
}
const Notes = ({ label, notes }) => notes.length > 0 && <InfoTip label={label}><span className="fea-notes">{notes.map((text) => <span key={text}>{text}</span>)}</span></InfoTip>;

export function FeaNumbers() {
  const { job, setup, part, result, step, index, state } = useResult(), limit = job?.setup.material.yield;
  const cases = result?.cases ?? setup.cases, notes = step ? [...step.notes, ...result.notes] : [];
  const peak = step && peakState(step.peak, result.checked), used = step && governing(step);
  return (
    <Stack span={4} className="fea-side">
      <Tile className="key-numbers cfd-numbers" state={state} title={cases.length > 1 ? <h3>Load case</h3> : caseTitle(cases[0], 0)}
        actions={cases.length > 1 && <Picker label="Load case" value={index} options={cases.map((c, value) => ({ value, label: caseTitle(c, value) }))} onChange={pickCase} />}>
        <div className="key-numbers__item"><Stat label="Peak stress" state={peak?.state === 'warn' ? 'warn' : undefined} value={step && <span>{stressText(step.peak.stress)}</span>} sub={peak ? peak.label : <Ph n={8} />} /></div>
        <div className="key-numbers__item"><Stat label="Settled stress" value={step && (used ? <span>{stressText(used.stress)}</span> : <Ph />)} sub={limit != null && step ? `Yield ${stressText(limit)}` : <Ph n={8} />} /></div>
        <div className="key-numbers__item key-numbers__item--tip">
          <Stat label={<>Factor of safety<Notes label="the factor of safety" notes={notes} /></>} state={step?.factor != null && step.factor < 1 ? 'crit' : undefined}
            value={step && (step.factor != null ? fmt(step.factor, 2) : <Ph />)} sub={step ? factorNote(step, result.checked, limit) : <Ph n={8} />} />
        </div>
        <div className="key-numbers__item"><Stat label="Movement" value={step && <span>{lengthText(step.movement)}</span>} /></div>
      </Tile>
      <Tile title="Checks" className="cfd-checks" state={state}>
        <KeyValues items={checkRows(result, step, part).map(({ label, value, state: mark }) => [label, <>
          <Status state={mark} size="sm" /><span className="cfd-check-value" title={value || undefined}>{value || <Ph />}</span>
        </>])} />
      </Tile>
    </Stack>
  );
}

export function FeaCases() {
  const { job, setup, result, index, state } = useResult(), limit = job?.setup.material.yield;
  const cases = result?.cases ?? setup.cases;
  return (
    <Tile flush state={state}>
      <Table className="ranking__table fea-cases" reservedRows={3}>
        <thead><tr><th scope="col">Load case</th><th scope="col" className="num">Peak stress</th><th scope="col">Peak</th>
          <th scope="col" className="num">Settled stress</th><th scope="col" className="num">Factor of safety</th><th scope="col" className="num">Movement</th><th scope="col">Notes</th></tr></thead>
        <tbody>{cases.map((c, i) => {
          const step = result ? c : null, peak = step && peakState(step.peak, result.checked), used = governing(step);
          return <tr key={i} className={i === index ? 'is-current' : undefined} aria-current={i === index ? 'true' : undefined} onClick={() => pickCase(i)}>
            <th scope="row"><button type="button" className="sensitivity__pick">{caseTitle(c, i)}</button></th>
            <td className="num">{step ? stressText(step.peak.stress) : <Ph />}</td>
            <td>{peak ? <><Status state={peak.state} size="sm" />{peak.label}</> : <Ph />}</td>
            <td className="num">{used ? stressText(used.stress) : <Ph />}</td>
            <td className="num" title={step ? factorNote(step, result.checked, limit) : undefined}>{step?.factor != null ? fmt(step.factor, 2) : <Ph />}</td>
            <td className="num">{step ? lengthText(step.movement) : <Ph />}</td>
            <td>{step ? <Notes label={c.name} notes={step.notes} /> : <Ph n={2} />}</td>
          </tr>;
        })}</tbody>
      </Table>
    </Tile>
  );
}
