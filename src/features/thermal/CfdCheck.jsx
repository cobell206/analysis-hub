// The CFD check, run in Docker on this machine (server/cfd), to confirm a design rather than to search with: its
// button in the title row (CfdButton: start a run, its progress, a failure), and its results as a section (CfdSection)
// only while they are for the design on screen; after an edit they go and the button offers the run again. Two kinds:
//   a ducted sink: OpenFOAM on one channel of it (heated evenly over its base) beside the solver on the same sink; the
//     pictures the two side by side (CfdVisuals): a section across the channel, the temperatures along the flow and up
//     a fin
//   an open sink (air, with clearances): the whole sink in its duct, the flow only, beside the solver's bypass split;
//     the pictures the flow (DuctVisuals): its speed and streamlines from the side and from above
// Plate fins, so far.
import { Bento, Section, Stack, Tile } from '../../components/layout/Bento.jsx';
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
const HINT = 'OpenFOAM on this machine, to confirm a design. An open sink: the whole sink in its duct, the flow only (k-ω SST); in the first pressure-drop row the CFD reads the floor 5 mm before to 5 mm after the sink, the solver its drop to the fins\' exit. A ducted sink: one channel, heated evenly over its base (laminar), against the solver on the same sink.';
const cells = (n) => (n >= 1e4 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
function unsupported(d) {
  if (d.fin.type !== 'plate') return 'The CFD check covers plate fins only.';
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') return 'The CFD check needs the flow set by velocity or volume.';
  return null;
}

// The check's state for the design on screen; current: a result for this design
function useCheck() {
  const d = useThermal((s) => s.design), { job, error, forDesign } = useCfd();
  const busy = job && (job.status === 'queued' || job.status === 'running'), done = job?.status === 'done', r = job?.result;
  return { d, job, error, why: unsupported(d), busy, r, duct: r?.kind === 'duct', current: !!(done && r && forDesign === JSON.stringify(d)) };
}
export const useCfdCurrent = () => useCheck().current;

// In the title row: the button that runs the check (none for a design it doesn't cover, or while its result is on the
// page), the run's progress, or why it failed.
export function CfdButton() {
  const { d, job, error, why, busy, current } = useCheck(), p = job?.progress;
  if (why || current) return null;
  if (busy) return (
    <span className="cfd-run" role="status">
      <Icon name="spinner" className="icon-spin" />
      CFD: {STAGES[p?.stage] || p?.stage}{USUAL[p?.stage] && p.iteration ? ` · iteration ${p.iteration} (usually ${USUAL[p.stage]})` : '…'}
    </span>
  );
  const failed = error || (job?.status === 'failed' ? `The run failed. ${job.error || ''}` : null);
  return <>
    {failed && <StatusNote state="crit" label="Problem">CFD: {failed}</StatusNote>}
    <Button size="sm" icon="play" title={isOpen(d) ? 'OpenFOAM solves the air around this sink in its duct, one to three minutes' : 'OpenFOAM solves one channel of this sink, heated evenly, a few seconds'}
      onClick={() => startCfd('base')}>Check with CFD</Button>
  </>;
}

// The results, while they are for the design on screen: the comparison in a column beside the pictures on a wide
// screen, else one under the other.
export function CfdSection() {
  const { r, duct, current } = useCheck();
  if (!current) return null;
  return (
    <Section id="th-cfd" title="CFD check" hint={HINT}>
      <Bento>
        <Stack span={12} spanXl={r.visual ? 4 : 12} className="cfd-col">
          <Tile className="cfd-check">
            <Note>{duct ? 'OpenFOAM solved the air around this sink in its duct. Flow only, no heat.' : 'OpenFOAM solved one channel of this sink, heated evenly over its base.'}</Note>
            <Table variant={['readout', 'numeric']} aria-label="The solver against CFD">
              <thead><tr><th scope="col">{duct ? 'The flow' : 'Rise above the inlet'}</th><th scope="col">Solver</th><th scope="col">CFD</th><th scope="col">Difference</th></tr></thead>
              <tbody>{r.rows.map((x) => (
                <tr key={x.label}><th scope="row">{x.label.replace(' rise', '')}, {x.unit}</th><td>{fmt(x.tier1, x.dec ?? 2)}</td><td>{fmt(x.cfd, x.dec ?? 2)}</td><td>{fmt(x.diff * 100, 1, true)}%</td></tr>
              ))}</tbody>
            </Table>
            {duct
              ? <Note>{cells(r.cfd.cells)} cells · k-ω SST · {r.cfd.iterations} iterations{r.cfd.converged ? '' : ' (not converged)'} · {fmt(r.cfd.minutes * 60, 0)} s</Note>
              : <Note>{cells(r.cfd.cells)} cells · laminar · {fmt(r.cfd.minutes * 60, 0)} s · energy balance {fmt(r.cfd.balance * 100, 2, true)}%</Note>}
            {!r.visual && <Note>No pictures for this run.{r.visualError ? ` ${r.visualError}` : ''}</Note>}
          </Tile>
        </Stack>
        {r.visual && <Tile span={12} spanXl={8} className="cfd-pictures">{duct ? <DuctVisuals v={r.visual} /> : <CfdVisuals v={r.visual} />}</Tile>}
      </Bento>
    </Section>
  );
}
