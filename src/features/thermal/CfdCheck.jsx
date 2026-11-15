// The CFD check, run in Docker on this machine (server/cfd), to confirm a design rather than to search with: one
// section, always on the page. Until there is a result for the design on screen it says what the check would do and
// how long it takes, with the button that runs it (or why it can't run on this design), then the run's progress, or
// why it failed; a result for another design (results are for the design they were run on) is named. With a result
// for this design it leads with what the CFD makes of the design's hottest source and pressure drop, then whether
// the solver held on each quantity the two solved. Two kinds:
//   a ducted sink: OpenFOAM on one channel of it (heated evenly over its base) beside the solver on the same sink; the
//     pictures the two side by side (CfdVisuals): a section across the channel, the temperatures along the flow and up
//     a fin
//   an open sink (air, with clearances): the whole sink in its duct, the flow only, beside the solver's bypass split;
//     the pictures the flow (DuctVisuals): its speed and streamlines from the side and from above, the split marked
// Plate fins, so far.
import { Section, Tile } from '../../components/layout/Bento.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Note, Stat, Status, StatusNote } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useCfd, startCfd } from '../../state/cfd.js';
import { useThermal } from '../../state/thermal.js';
import { FIN_TYPES } from '../../lib/thermal/design.js';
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
const HINT = 'OpenFOAM, a full CFD solver, run on this machine to check the fast solver on this design. Each quantity both solved: the solver\'s difference from the CFD against its expected error (the band); inside it, the solver\'s numbers hold. An open sink: the whole sink in its duct, the flow only; the peak source temperature is the solver\'s again with the CFD\'s split of the air. A ducted sink: one channel heated evenly; the CFD\'s differences on it carry over to the design.';
const cells = (n) => (n >= 1e4 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
function unsupported(d) {
  if (d.fin.type !== 'plate') return 'The CFD check covers plate fins so far: offset strips and pins need a mesh fitted around each strip and pin, which isn\'t built yet. Switch to plate fins (Fin type comparison) to check one.';
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') return 'The CFD check needs the flow set by velocity or volume (Settings, Coolant): with a fan or pump curve, the solver finds the flow itself.';
  return null;
}

// The check's state for the design on screen; current: a result for this design
function useCheck() {
  const d = useThermal((s) => s.design), { job, error, forDesign } = useCfd();
  const busy = job && (job.status === 'queued' || job.status === 'running'), done = job?.status === 'done', r = job?.result;
  return { d, job, error, forDesign, why: unsupported(d), busy, r, duct: r?.kind === 'duct', current: !!(done && r && forDesign === JSON.stringify(d)) };
}
// for the navbar: a check is running
export const useCfdBusy = () => useCheck().busy;

// The fins and duct of the design a check was run on, in a few words
function designText(json) {
  try {
    const d = JSON.parse(json), f = d.fin, type = FIN_TYPES.find((t) => t.value === f.type)?.label.toLowerCase();
    const fins = f.type === 'plate' ? `, ${f.N} × ${f.t} mm, ${f.H} mm tall` : '';
    return `${type}${fins}, ${isOpen(d) ? 'open duct' : 'ducted'}, ${fmt(d.coolant.Tin, 0)} °C inlet`;
  } catch { return 'another design'; }
}

// Before there is a result for this design: what the check does and the button that runs it, or why it can't run on
// this design; while it runs, its progress; why it failed; and which design the last result was for.
function CfdStart() {
  const { d, job, error, forDesign, why, busy } = useCheck(), p = job?.progress, open = isOpen(d);
  const failed = error || (job?.status === 'failed' ? `The run failed. ${job.error || ''}` : null);
  const other = job?.status === 'done' && forDesign ? designText(forDesign) : null;
  let body;
  if (why) body = <p className="cfd-start__why"><Icon name="info" />{why}</p>;
  else if (busy) {
    const frac = p?.of > 0 && p.iteration ? Math.min(1, p.iteration / p.of) : null;
    body = (
      <div className="cfd-start__run" role="status">
        <span className="cfd-start__stage"><Icon name="spinner" className="icon-spin" />{STAGES[p?.stage] || p?.stage || 'Starting'}{USUAL[p?.stage] && p.iteration ? ` · iteration ${p.iteration} (usually ${USUAL[p.stage]})` : '…'}</span>
        {frac !== null && <span className="cfd-start__bar" aria-hidden="true"><i style={{ width: `${frac * 100}%` }} /></span>}
      </div>
    );
  } else {
    body = <>
      {failed && <StatusNote state="crit" label="Problem">{failed}</StatusNote>}
      <div className="cfd-start__go">
        <p>{open
          ? 'OpenFOAM solves the air through and around this sink in its duct (k-ω SST, about 270k cells): one to three minutes on 4 cores.'
          : 'OpenFOAM solves one channel of this sink, heated evenly, solid and coolant together (laminar, about 47k cells): a few seconds on 4 cores.'}
          {' '}Then: what it changes for the peak temperature and the pressure drop, and whether the solver held.</p>
        <Button variant="primary" icon="play" onClick={() => startCfd('base')}>{failed ? 'Run again' : 'Run the CFD check'}</Button>
      </div>
    </>;
  }
  return (
    <Tile className="cfd-start">
      {body}
      {other && !busy && <Note>Results show for the design they were run on: the last check was on {other}.</Note>}
    </Tile>
  );
}

// The expected error's upper bound in %, from its text ('±5%', '±15–25%')
const bound = (text) => Math.max(...(String(text).match(/\d+(\.\d+)?/g) || ['0']).map(Number));
// the open sink's rows in plain words (server/cfd/ductCheck.js ductRows)
const PLAIN = { 'Share through the fins': 'Air through the fins', 'Channel velocity, mid-length': 'Air speed between the fins', 'Pressure drop across the sink': 'Pressure drop, 5 mm before to after the sink' };
const dpFmt = (v) => `${fmt(v, Math.abs(v) < 10 ? 2 : 1)} Pa`;

// The results, while they are for the design on screen, in one tile: whether the solver held, what the CFD changes for
// this design (the hottest source and the pressure drop: server/cfd/jobs.js cfdEffect) and the run; each quantity the
// two solved as the solver's difference from the CFD against the solver's expected error for it; the pictures. Three
// columns on a wide screen, the first two one over the other beside the pictures when narrower, all stacked on a
// narrow one.
export function CfdSection({ result, design }) {
  const { r, duct, current } = useCheck();
  if (!current) return <Section id="th-cfd" title="CFD validation" hint={HINT}><CfdStart /></Section>;
  const ex = result.summary.expected, e = r.effect;
  const rows = r.rows.map((x) => {
    const pressure = /pressure/i.test(x.label), b = bound(pressure ? ex.dp : ex.rth), d = x.diff * 100;
    return { ...x, label: PLAIN[x.label] || x.label, b, out: Math.abs(d) > b, d };
  });
  const outs = rows.filter((x) => x.out);
  const method = duct ? 'OpenFOAM simpleFoam · k-ω SST · the whole sink in its duct · flow only' : 'OpenFOAM chtMultiRegionSimpleFoam · laminar · one channel · heated evenly over the base';
  return (
    <Section id="th-cfd" title="CFD validation" hint={HINT}>
      <Tile className="cfd-panel">
        <div className="cfd-panel__compare">
          <div className="cfd-panel__summary">
            {outs.length
              ? <StatusNote state="warn" label="Outside the expected error">{outs.length === rows.length ? 'Every quantity is' : `${outs.map((x) => x.label).join(', ')} ${outs.length > 1 ? 'are' : 'is'}`} outside the solver's expected error: use the CFD's value.</StatusNote>
              : <StatusNote state="good" label="Within the expected error">The solver holds for this design: every difference is inside its expected error.</StatusNote>}
            {e && <Effect e={e} duct={duct} limit={design.limit} />}
            <Note>{method} · {cells(r.cfd.cells)} cells{duct ? ` · ${r.cfd.iterations} iterations${r.cfd.converged ? '' : ' (not converged)'}` : ''} · {fmt(r.cfd.minutes * 60, 0)} s{duct ? '' : ` · energy balance ${fmt(r.cfd.balance * 100, 2, true)}%`}</Note>
            {!r.visual && <Note>No pictures for this run.{r.visualError ? ` ${r.visualError}` : ''}</Note>}
          </div>
          <DiffBars rows={rows} unitOf={(x) => (duct || /pressure/i.test(x.label) ? x.unit : `${x.unit} rise`)} />
        </div>
        {r.visual && (duct ? <DuctVisuals v={r.visual} share={r.cfd.share} /> : <CfdVisuals v={r.visual} />)}
      </Tile>
    </Section>
  );
}

// What the CFD makes of this design's hottest source and pressure drop, beside the solver's
function Effect({ e, duct, limit }) {
  const T = e.Tpeak.cfd, dT = T - e.Tpeak.solver, state = T > limit ? 'crit' : limit - T < 5 ? 'warn' : null;
  return (
    <div className="cfd-effect">
      <Stat label={duct ? 'Peak source, with the CFD\'s airflow' : 'Peak source, corrected by the CFD'} value={`${fmt(T, 1)} °C`} state={state}
        sub={`solver ${fmt(e.Tpeak.solver, 1)} °C · ${fmt(dT, Math.abs(dT) < 1 ? 2 : 1, true)} °C`} />
      <Stat label={duct ? 'Pressure drop, by the CFD' : 'Pressure drop, corrected by the CFD'} value={dpFmt(e.dp.cfd)}
        sub={`solver ${dpFmt(e.dp.solver)} · ${fmt((e.dp.cfd / e.dp.solver - 1) * 100, 0, true)}%`} />
    </div>
  );
}

// Each quantity: the solver's difference from the CFD (a dot, + where the solver reads higher, its value on the side
// away from 0 while there's room) against the solver's expected error for it (the band around 0), on one % scale; its
// two values under its name.
function DiffBars({ rows, unitOf }) {
  const top = Math.max(10, ...rows.map((x) => Math.max(Math.abs(x.d), x.b) * 1.15));
  const lim = [10, 20, 25, 40, 50, 80, 100, 200].find((v) => v >= top) || Math.ceil(top / 100) * 100;
  const pos = (v) => `${50 + (50 * Math.max(-lim, Math.min(lim, v))) / lim}%`;
  return (
    <div className="diff-bars" role="table" aria-label="The solver's difference from the CFD, against its expected error">
      <div className="diff-bars__head" role="row">
        <span role="columnheader">Quantity</span>
        <span role="columnheader">Solver vs CFD <small>(band: the solver's expected error)</small></span>
      </div>
      {rows.map((x) => (
        <div key={x.label} className={x.out ? 'diff-bars__row is-out' : 'diff-bars__row'} role="row">
          <span className="diff-bars__label" role="rowheader">
            <b>{x.out && <Status state="warn" size="sm" label={`outside the expected ±${x.b}%`} />}{x.label}</b>
            <small>solver {fmt(x.tier1, x.dec ?? 2)} · CFD {fmt(x.cfd, x.dec ?? 2)} {unitOf(x)}</small>
          </span>
          <span className="diff-bars__track" role="cell" aria-label={`${fmt(x.d, 1, true)}%, expected within ±${x.b}%`}>
            <i className="diff-bars__band" style={{ left: pos(-x.b), right: `calc(100% - ${pos(x.b)})` }} />
            <i className="diff-bars__zero" />
            <i className="diff-bars__dot" style={{ left: pos(x.d) }} />
            <span className={(x.d < 0 && x.d > -lim * 0.6) || x.d > lim * 0.6 ? 'diff-bars__val diff-bars__val--left' : 'diff-bars__val'} style={{ left: pos(x.d) }}>{fmt(x.d, 1, true)}%</span>
          </span>
        </div>
      ))}
      <div className="diff-bars__axis" aria-hidden="true">
        <span />
        <span className="diff-bars__ticks">{[-lim, -lim / 2, 0, lim / 2, lim].map((t) => <i key={t} style={{ left: pos(t) }}>{t > 0 ? `+${t}` : t}%</i>)}</span>
      </div>
    </div>
  );
}
