// The CFD check in Accuracy, run in Docker on this machine (server/cfd), two kinds:
//   a ducted sink: OpenFOAM on one channel of it (heated evenly over its base) beside the solver on the same sink; under
//     the table the two side by side (CfdVisuals): a section across the channel, the temperatures along the flow and up
//     a fin
//   an open sink (air, with clearances): the whole sink in its duct, the flow only, beside the solver's bypass split;
//     under the table the flow (DuctVisuals): its speed and streamlines from the side and from above
// Plate fins, so far.
import { Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Note, StatusNote } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { useCfd, startCfd } from '../../state/cfd.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { CfdVisuals } from './CfdVisuals.jsx';
import { DuctVisuals } from './DuctVisuals.jsx';

const STAGES = {
  queued: 'Waiting for the last run to finish', starting: 'Starting OpenFOAM', blockMesh: 'Meshing', splitMeshRegions: 'Splitting the fluid from the solid',
  topoSet: 'Cutting the fins out of the mesh', subsetMesh: 'Cutting the fins out of the mesh', decomposePar: 'Dividing the mesh between the cores',
  chtMultiRegionSimpleFoam: 'Solving', simpleFoam: 'Solving the flow', reconstructPar: 'Gathering the result', postProcess: 'Writing the fields for the pictures',
};
// how many iterations a solve usually takes
const USUAL = { chtMultiRegionSimpleFoam: '150–250', simpleFoam: '400–1000' };

const isOpen = (d) => d.coolant.duct === 'open' && d.coolant.fluid === 'air';
const HINT = 'Plate fins, with the flow set by velocity or volume. An open sink: the whole sink in its duct, the flow only (k-ω SST); in the first pressure-drop row the CFD reads the floor 5 mm before to 5 mm after the sink, the solver its drop to the fins\' exit. A ducted sink: one channel, heated evenly over its base (laminar), against the solver on the same sink.';
const cells = (n) => (n >= 1e4 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
function unsupported(d) {
  if (d.fin.type !== 'plate') return 'The CFD check covers plate fins only.';
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') return 'The CFD check needs the flow set by velocity or volume.';
  return null;
}

export function CfdCheck() {
  const d = useThermal((s) => s.design), { job, error, forDesign } = useCfd();
  const why = unsupported(d), busy = job && (job.status === 'queued' || job.status === 'running');
  const stale = job?.status === 'done' && forDesign !== JSON.stringify(d);
  const p = job?.progress, r = job?.result, duct = r?.kind === 'duct', done = job?.status === 'done';
  return (
    <Tile span={12} spanXl={8} className="cfd-check" title="CFD check" hint={HINT}
      actions={!why && <Button size="sm" icon={done ? 'reset' : 'play'} variant={done ? undefined : 'primary'} disabled={busy} onClick={() => startCfd('base')}>{done ? 'Run again' : 'Check with CFD'}</Button>}>
      <Note>{why || (isOpen(d)
        ? 'OpenFOAM solves the air around this sink in its duct. Flow only, no heat.'
        : 'OpenFOAM solves one channel of this sink, heated evenly over its base.')}</Note>
      {error && <StatusNote state="crit" label="Problem">{error}</StatusNote>}
      {busy && <div className="cfd-check__progress" role="status">
        <Icon name="spinner" className="icon-spin" />
        <span>{STAGES[p?.stage] || p?.stage}{USUAL[p?.stage] && p.iteration ? ` · iteration ${p.iteration} (usually ${USUAL[p.stage]})` : '…'}</span>
      </div>}
      {job?.status === 'failed' && <StatusNote state="crit" label="Problem">The run failed. {job.error}</StatusNote>}
      {done && r && <>
        {stale && <StatusNote state="warn" label="Caution">From an earlier design. Run again to update.</StatusNote>}
        <Table variant={['readout', 'numeric']} aria-label="The solver against CFD">
          <thead><tr><th scope="col">{duct ? 'The flow' : 'Rise above the inlet'}</th><th scope="col">Solver</th><th scope="col">CFD</th><th scope="col">Difference</th></tr></thead>
          <tbody>{r.rows.map((x) => (
            <tr key={x.label}><th scope="row">{x.label.replace(' rise', '')}, {x.unit}</th><td>{fmt(x.tier1, x.dec ?? 2)}</td><td>{fmt(x.cfd, x.dec ?? 2)}</td><td>{fmt(x.diff * 100, 1, true)}%</td></tr>
          ))}</tbody>
        </Table>
        {duct
          ? <Note>{cells(r.cfd.cells)} cells · k-ω SST · {r.cfd.iterations} iterations{r.cfd.converged ? '' : ' (not converged)'} · {fmt(r.cfd.minutes * 60, 0)} s</Note>
          : <Note>{cells(r.cfd.cells)} cells · laminar · {fmt(r.cfd.minutes * 60, 0)} s · energy balance {fmt(r.cfd.balance * 100, 2, true)}%</Note>}
        {r.visual
          ? (duct ? <DuctVisuals v={r.visual} /> : <CfdVisuals v={r.visual} />)
          : <Note>No pictures for this run.{r.visualError ? ` ${r.visualError}` : ''}</Note>}
      </>}
    </Tile>
  );
}
