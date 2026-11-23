// The Heat sink page's optimization (lib/thermal/optimize): a goal (the coolest, the lightest, the least pressure
// drop), the settings it may change (each from half to double its value) and limits on the rest (by default the
// source under its limit, and no more pressure drop or mass than now). The server's optimizer runs it, the same one
// as optimize_design: a search over the solver on the coarse grid, the winner solved again on the normal grid, a few
// seconds to a minute (no CFD). The answer is shown by the one ranking component (components/calc/Ranking), as the
// Beam page's best section and the Fasteners page's changes are: the best design, the designs that tie with it
// (within the solver's expected error, so as good), and this design, each one click to use.
import { useMemo, useState } from 'react';
import { Ranking } from '../../components/calc/Ranking.jsx';
import { SignIn } from '../../components/calc/SignIn.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { StatusNote } from '../../components/ui/display.jsx';
import { NumberInput, Switch } from '../../components/ui/fields.jsx';
import { Icon } from '../../components/ui/Icon.jsx';
import { GOALS, LIMITED, candidates, defaultLimits, problem } from '../../lib/thermal/optimize.js';
import { sinkMass } from '../../lib/thermal/geometry.js';
import { applyChanges } from '../../lib/thermal/settings.js';
import { fmt } from '../../lib/format.js';
import { useThermal } from '../../state/thermal.js';
import { useNeedsSignIn } from '../../state/auth.js';
import { isRunning, useThermalOptimize } from '../../state/thermalOptimize.js';
import { dpOut, dpText, dpUnit } from './format.js';

const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const GOAL_OPTIONS = Object.entries(GOALS).map(([value, g]) => ({ value, label: g.label }));
const same = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
// a design with the given paths taken out, as text: two designs that differ only there read the same
const without = (d, paths) => {
  const c = structuredClone(d);
  for (const p of paths) { const k = p.split('.'), o = k.slice(0, -1).reduce((x, y) => x?.[y], c); if (o) delete o[k[k.length - 1]]; }
  return JSON.stringify(c);
};
const HINT = 'Allow for the solver\'s error holds each limit at the bad end of the solver\'s expected error rather than at its own value. The optimizer the MCP tools run: a search over this page\'s solver on the coarse grid, the best solved again on the normal grid. Each setting may move from half to double its value. Designs the search solved that come within the solver\'s expected error of the best are listed as alternatives: they are as good, so choose among them on what can be made. No CFD: confirm a finalist with the CFD check.';

function progressText(j) {
  if (j.status === 'starting') return 'Starting…';
  if (j.status === 'queued') return `Waiting for ${j.ahead > 1 ? `${j.ahead} optimizations` : 'another optimization'} to finish…`;
  const p = j.progress || {};
  return /confirm/.test(p.phase || '') ? 'Confirming the best on the normal grid…' : `Searching: ${p.solves ?? 0} of up to ${p.budget ?? '…'} designs, ${fmt(p.seconds ?? 0, 0)} s`;
}

export function ThermalOptimize({ design, result, state }) {
  const mass = useMemo(() => sinkMass(design) * 1000, [design]);
  const now = useMemo(() => ({ Tpeak: result?.summary.Tpeak, dp: result?.summary.dp, mass: result ? result.mass * 1000 : mass }), [result, mass]);
  const all = useMemo(() => candidates(design), [design]);
  const [goal, setGoal] = useState('Tpeak'), [picked, setPicked] = useState(null), [edited, setEdited] = useState({}), [robust, setRobust] = useState(false);
  const paths = (picked ?? all.filter((c) => c.sized).map((c) => c.path)).filter((p) => all.some((c) => c.path === p));
  const edits = edited[goal], defaults = defaultLimits(goal, design, { dp: now.dp, mass });
  const autoPressure = goal !== 'dp' && edits?.dp === undefined;
  const limits = { ...defaults, ...edits };
  const pressureWaiting = autoPressure && (!result || (state === 'stale' && Number.isFinite(limits.dp)));
  const setLimit = (q, v) => setEdited((e) => ({ ...e, [goal]: { ...e[goal], [q]: v } }));
  const toggle = (p) => setPicked(paths.includes(p) ? paths.filter((x) => x !== p) : [...paths, p]);
  const { job, ran, error, run, cancel } = useThermalOptimize(), running = isRunning(job);
  // (it runs on the server: hosted, Sign in takes the run button's place until the user is signed in)
  const signedOut = useNeedsSignIn();
  const start = () => run(problem(design, { goal, paths, limits, robust }));

  // the run's answer, for the problem it was asked
  const res = job && (job.status === 'done' || job.status === 'cancelled') && job.best ? job : null;
  const shown = useMemo(() => {
    if (!res) return null;
    const rg = ran.objective.minimize, vars = ran.variables.map((v) => all.find((c) => c.path === v.path) ?? { path: v.path, label: v.path, unit: '' });
    const fails = (r) => ran.constraints.filter((c) => r[c.quantity] > c.max * (1 + 1e-9)).map((c) => c.quantity);
    const row = (name, values, m, changes) => ({ name, values, Tpeak: m.Tpeak, dp: m.dp, mass: m.mass, changes, fails: fails(m) });
    const best = row('Best', res.best.values, res.best.metrics, res.best.changes);
    const alts = res.ties.examples.map((t, i) => row(`Alternative ${i + 1}`, t.values, t, Object.entries(t.values).map(([path, value]) => ({ path, value }))));
    const own = row('This design', Object.fromEntries(vars.map((v) => [v.path, get(design, v.path)])), now);
    const inUse = [best, ...alts].find((r) => vars.every((v) => same(r.values[v.path], get(design, v.path))))?.name ?? null;
    return { goal: rg, vars, best, alts, own, inUse, stale: without(design, vars.map((v) => v.path)) !== without(ran.design, vars.map((v) => v.path)) };
  }, [res, ran, all, design, now]);

  const g = GOALS[shown?.goal ?? goal], du = dpUnit(now.dp);
  const units = { Tpeak: '°C', dp: du, mass: 'g' };
  // a quantity as the page writes it
  const text = (q, v) => (q === 'dp' ? dpText(v, now.dp) : q === 'mass' ? `${fmt(v, 0)} g` : `${fmt(v, 1)} °C`);
  const setup = (
    <div className="opt-setup">
      <div className="opt-setup__row">
        <span className="opt-setup__label">Change</span>
        <div className="opt-chips" role="group" aria-label="Settings it may change">
          {all.map((c) => <button key={c.path} type="button" className="opt-chip" aria-pressed={paths.includes(c.path)} onClick={() => toggle(c.path)}>{c.label}</button>)}
        </div>
      </div>
      <div className="opt-setup__row">
        <span className="opt-setup__label">Limits</span>
        <div className="opt-limits">
          {LIMITED.filter(([q]) => q !== goal).map(([q, label]) => {
            const value = limits[q], hasValue = Number.isFinite(value), enabled = hasValue || (q === 'dp' && autoPressure && !result);
            return <div key={q} className="opt-limit">
              <Switch checked={enabled} onChange={(on) => setLimit(q, on ? defaults[q] ?? (Number.isFinite(now[q]) ? +(now[q]).toPrecision(3) : undefined) : null)}>{`${label} at most`}</Switch>
              {/* the pressure limit is always in Pa: a unit that followed the result could change under a value being typed */}
              {enabled && <NumberInput size="sm" width={92} label={`${label} at most`} unit={q === 'dp' ? 'Pa' : units[q]} placeholder="–" value={q === 'dp' && hasValue ? +value.toPrecision(4) : value}
                onCommit={(v) => { if (!(v > 0)) return 'Enter a number above zero.'; setLimit(q, v); return ''; }} />}
            </div>;
          })}
          <div className="opt-limit"><Switch checked={robust} onChange={setRobust}>Allow for the solver's error</Switch></div>
        </div>
      </div>
      <div className="opt-setup__run">
        {running
          ? <><span className="opt-progress" aria-live="polite"><Icon name="spinner" className="icon-spin" />{progressText(job)}</span><Button size="sm" onClick={cancel}>Stop</Button></>
          : signedOut ? <SignIn />
          : <Button variant="primary" icon="play" disabled={!paths.length || pressureWaiting} onClick={start}>{`Find the ${GOALS[goal].label.toLowerCase()} design`}</Button>}
        {!paths.length && !signedOut && <span className="opt-progress">Pick a setting to change.</span>}
      </div>
      {(error || job?.status === 'failed') && <StatusNote state="crit" label="Couldn't optimize">{error || job.error}</StatusNote>}
      {res && <div className="opt-outcome">
        {res.improvement && <p>{`${g.what[0].toUpperCase()}${g.what.slice(1)} ${text(shown.goal, res.improvement.from)} → ${text(shown.goal, res.improvement.to)} (${fmt(res.improvement.changePct, 1, true)} %). ${res.improvement.verdict}`}</p>}
        {shown.stale && <StatusNote state="warn" label="Caution">The design has changed since this ran: run it again for numbers that match.</StatusNote>}
        {res.notes.filter((n) => !/tie with the winner|choose among them/.test(n)).map((n) => n.replace(/set robust: true/, 'turn on Allow for the solver\'s error')).map((n) => <StatusNote key={n} state="warn" label="Caution">{n}</StatusNote>)}
      </div>}
    </div>
  );

  return <Ranking title={g.title} unit={shown ? `${shown.alts.length ? `the best and ${shown.alts.length} as good` : 'the best'}, ${res.evaluations.solves} designs solved` : 'each setting from half to double'} hint={HINT}
    pickers={[{ label: 'Goal', value: goal, onChange: setGoal, options: GOAL_OPTIONS }]} busy={(running && !!shown) || (state === 'stale' && (pressureWaiting || !!shown))}
    nameLabel="Design" firstTag="best" none="No design met every limit: loosen one, or let more settings change."
    columns={shown ? [
      ...shown.vars.map((v) => ({ key: v.path, label: v.unit ? `${v.label}, ${v.unit}` : v.label, text: (r) => (r.values[v.path] === undefined ? '–' : `${+(+r.values[v.path]).toPrecision(3)}`) })),
      ...LIMITED.map(([q, label]) => ({ key: q, label: `${label}, ${units[q]}`, text: (r) => (q === 'dp' ? fmt(dpOut(r.dp, now.dp), du === 'kPa' ? 2 : 1) : fmt(r[q], q === 'mass' ? 0 : 1)), fails: q })),
    ] : []}
    passing={shown && (shown.best.fails.length ? shown.alts : [shown.best, ...shown.alts])} failing={shown && shown.best.fails.length ? [shown.best] : []}
    current={shown?.own} inUse={shown?.inUse} shown={{ passing: 6, failing: 1 }}
    onUse={(r) => useThermal.getState().load(applyChanges(useThermal.getState().design, r.changes))}>
    {setup}
  </Ranking>;
}
