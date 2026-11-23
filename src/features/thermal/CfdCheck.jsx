// The CFD check, run in Docker on this machine (server/cfd), to confirm a design rather than to search with, as a view
// of the main plot (Show: CFD; FieldView). Until there is a result for the design on screen: the button that runs it
// and how long it takes (or why it can't run on this design), then the run's progress, or why it failed. With one: its
// pictures. Agents read the numbers (MCP check_cfd). Kinds:
//   a ducted sink: OpenFOAM on one channel of it (heated evenly over its base) beside the solver on the same sink; the
//     pictures the two side by side (CfdVisuals): a section across the channel, the temperatures along the flow and up
//     a fin. Pins: a column of half-pin cells, numbers only so far
//   an open sink (air, with clearances; plate or strip fins): the whole sink in its duct, the flow only; the pictures
//     its speed and streamlines from the side and from above, the split marked (DuctVisuals)
import { SignIn } from '../../components/calc/SignIn.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Note, Status, StatusNote } from '../../components/ui/display.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { useCfd, startCfd } from '../../state/cfd.js';
import { useNeedsSignIn } from '../../state/auth.js';
import { useThermal } from '../../state/thermal.js';
import { isPin } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { CfdVisuals } from './CfdVisuals.jsx';
import { DuctVisuals } from './DuctVisuals.jsx';

const STAGES = {
  queued: 'Waiting for the last run to finish', starting: 'Starting OpenFOAM', blockMesh: 'Meshing', splitMeshRegions: 'Splitting the fluid from the solid',
  topoSet: 'Cutting the fins out of the mesh', subsetMesh: 'Cutting the fins out of the mesh', decomposePar: 'Dividing the mesh between the cores',
  chtMultiRegionSimpleFoam: 'Solving', simpleFoam: 'Solving the flow', reconstructPar: 'Gathering the result', postProcess: 'Writing the fields for the pictures',
};

const isOpen = (d) => d.coolant.duct === 'open' && d.coolant.fluid === 'air';
const cells = (n) => (n >= 1e4 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
function unsupported(d) {
  if (isPin(d.fin.type) && isOpen(d)) return 'Not available for open pin sinks yet.';
  if (d.coolant.spec !== 'velocity' && d.coolant.spec !== 'flow') return 'Needs the flow set by velocity or volume.';
  return null;
}

// The check's state for the design on screen; current: a result for this design
function useCheck() {
  const d = useThermal((s) => s.design), { job, error, forDesign } = useCfd();
  const busy = job && (job.status === 'queued' || job.status === 'running'), done = job?.status === 'done', r = job?.result;
  return { d, job, error, why: unsupported(d), busy, r, duct: r?.kind === 'duct', current: !!(done && r && forDesign === JSON.stringify(d)) };
}
// for the navbar: a check is running
export const useCfdBusy = () => useCheck().busy;

// how long a check takes on 4 cores, by kind
function duration(d) {
  if (isOpen(d)) return d.fin.type === 'strip' ? '3–6 min' : '1–3 min';
  return isPin(d.fin.type) ? '~2 min' : '~10 s';
}

// Before there is a result for this design: the button and how long the run takes, or why it can't run here; its
// progress while it runs; why it failed. Hosted and signed out, Sign in in the button's place.
function CfdStart() {
  const { d, job, error, why, busy } = useCheck(), p = job?.progress, signedOut = useNeedsSignIn();
  const failed = error || (job?.status === 'failed' ? job.error || 'The run failed.' : null);
  let body;
  if (why) body = <p className="cfd-start__why"><Icon name="info" />{why}</p>;
  else if (busy) {
    const frac = p?.of > 0 && p.iteration ? Math.min(1, p.iteration / p.of) : null;
    body = (
      <div className="cfd-start__run" role="status">
        <span className="cfd-start__stage"><Icon name="spinner" className="icon-spin" />{STAGES[p?.stage] || p?.stage || 'Starting'}{p?.iteration ? ` · iteration ${p.iteration}` : '…'}</span>
        {frac !== null && <span className="cfd-start__bar" aria-hidden="true"><i style={{ width: `${frac * 100}%` }} /></span>}
      </div>
    );
  } else {
    body = <>
      {failed && <StatusNote state="crit" label="Problem">{failed}</StatusNote>}
      <div className="cfd-start__go">
        {signedOut ? <SignIn /> : <Button variant="primary" icon="play" onClick={() => startCfd('base')}>{failed ? 'Run again' : 'Run CFD check'}</Button>}
        <span className="cfd-start__time">{duration(d)}</span>
      </div>
    </>;
  }
  return <div className="cfd-start">{body}</div>;
}

// The expected error's upper bound in %, from its text ('±5%', '±15–25%')
const bound = (text) => Math.max(...(String(text).match(/\d+(\.\d+)?/g) || ['0']).map(Number));
// the open sink's rows in plain words (server/cfd/ductCheck.js ductRows)
const PLAIN = { 'Share through the fins': 'Air through the fins', 'Channel velocity, mid-length': 'Air speed between the fins', 'Pressure drop across the sink': 'Pressure drop, 5 mm before to after the sink' };

// The main plot's CFD view: until there is a result for the design on screen, the button that runs the check (or why
// it can't run here), its progress or why it failed; then the CFD's pictures (the solver beside the CFD on a channel;
// an open sink's flow in its duct), with the run's method under them. A run without pictures (a pin cell, whose cells
// aren't on one grid) shows each quantity against the solver instead.
export function CfdView({ result, design }) {
  const { r, duct, current } = useCheck();
  if (!current) return <CfdStart />;
  const pinCell = isPin(design.fin.type);
  const method = duct ? 'OpenFOAM simpleFoam · k-ω SST · the whole sink in its duct · flow only' : `OpenFOAM chtMultiRegionSimpleFoam · ${pinCell ? 'k-ω SST · a column of half-pin cells' : 'laminar · one channel'} · heated evenly over the base`;
  let body;
  if (r.visual) body = duct ? <DuctVisuals v={r.visual} cfd={r.cfd} /> : <CfdVisuals v={r.visual} />;
  else if (result) {
    const ex = result.summary.expected;
    const rows = r.rows.map((x) => {
      const pressure = /pressure/i.test(x.label), b = bound(pressure ? ex.dp : ex.rth), d = x.diff * 100;
      return { ...x, label: PLAIN[x.label] || x.label, b, out: Math.abs(d) > b, d };
    });
    body = <DiffBars rows={rows} unitOf={(x) => (duct || /pressure/i.test(x.label) ? x.unit : `${x.unit} rise`)} />;
  }
  return (
    <div className="cfd-view__body">
      {body}
      <Note>{method} · {cells(r.cfd.cells)} cells{duct ? ` · ${r.cfd.iterations} iterations${r.cfd.converged ? '' : ' (not converged)'}` : ''} · {fmt(r.cfd.minutes * 60, 0)} s{duct ? '' : ` · energy balance ${fmt(r.cfd.balance * 100, 2, true)}%`}</Note>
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
