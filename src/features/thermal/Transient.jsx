// The transient run in one tile: the temperatures from cold (the hottest source, the hottest fin tip, the base's mean,
// the coolant leaving) and the probes placed on the temperature view (dashed, in their colors), with the power put in
// on a strip under them when it changes (a pulse or a cycle). Dragging across it sets the moment every view shows; the
// dock plays the run back. The load profile itself is set in Settings, Heat load, with its timings.
import { useEffect, useMemo } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { Tile } from '../../components/layout/Bento.jsx';
import { Dock, DockPlayback } from '../../components/layout/Dock.jsx';
import { Legend, Ph } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { useThermal } from '../../state/thermal.js';
import { valueOf } from '../../lib/thermal/probe.js';
import { timeText } from './format.js';
import { useProbes } from './Probes.jsx';

const minutes = (tEnd) => tEnd > 300;
// the run's temperatures: name, series, color
const LINES = [['Peak source', 'peak', 't-peak'], ['Max fin tip', 'finTip', 't-fin'], ['Base mean', 'baseMean', 't-base'], ['Coolant outlet', 'fluidOut', 't-fluid']];

export function TimeTile({ run, design, state }) {
  const C = usePalette();
  const t = useThermal((s) => s.pb.t), hoverX = useThermal((s) => s.hoverX);
  const result = run?.result, S = result?.series, frames = result?.frames;
  const end = S?.t.at(-1), mins = minutes(end), k = mins ? 1 / 60 : 1;
  const steady = result?.summary, runDesign = run?.design ?? design, limit = runDesign.limit;
  const powerStrip = design.load.kind === 'pulse' || design.load.kind === 'cycle';
  const probes = useProbes(result?.mesh);
  const series = useMemo(() => [
    ...LINES.map(([name, key, col]) => ({ name, color: C[col], pts: S?.t.map((tt, i) => [tt * k, S[key][i]]) })),
    ...(frames?.length ? probes.map((pr) => ({ name: `Probe ${pr.n}`, color: C[`probe-${pr.n}`], dash: true, pts: frames.map((fr) => [fr.t * k, valueOf(fr.field, pr.cell)]) })) : []),
  ], [S, k, frames, probes, C]);
  const plots = useMemo(() => {
    // the limit, when it is near enough to the run to draw without flattening it; the time to 63% of a step's rise
    const hottest = steady ? Math.max(...S.peak, steady.Tpeak) : NaN;
    const limitShown = limit <= hottest + 0.6 * (hottest - runDesign.coolant.Tin);
    const step = runDesign.load.kind === 'step', tau = step ? steady?.tau : null;
    const list = [{
      // named only when the heat load's strip sits under it (else the tile's title says it)
      key: 'T', name: powerStrip ? 'Temperature' : '', label: 'Temperature', height: 150, fill: true,
      plot: {
        dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 2, series,
        refs: step && steady ? [{ y: steady.Tpeak, color: C['t-peak'], label: 'Steady state', end: true }] : [],
        limits: limitShown ? [{ y: limit, side: 'above', state: 'crit', label: `Limit ${limit} °C` }] : [],
        xRefs: tau ? [{ x: tau * k, label: `τ63 = ${timeText(tau)}` }] : [],
      },
    }];
    // the power in, when it changes (a pulse or a cycle); a step's is one number
    if (powerStrip) list.push({ key: 'W', name: 'Heat load', height: 44, plot: { dec: 1, sfx: ' W', yUnit: 'W', zero: true, minSpan: 1, series: [{ name: 'Heat load', color: C['t-power'], pts: S?.t.map((tt, i) => [tt * k, S.power[i]]) }] } });
    return list;
  }, [series, S, k, C, powerStrip, runDesign, limit, steady]);
  const setT = (x) => useThermal.getState().setPb({ t: x / k, playing: false });
  return (
    <Tile className="time-tile" span={4} spanMd={6} state={state} title="Temperature vs. time" hint="From the whole sink at the inlet temperature. Drag across the chart or play to set the moment the 3D view shows.">
      <Legend small items={series.map((s) => ({ kind: s.dash ? 'dash' : 'line', color: s.color, label: s.name }))} />
      <ChartStack plots={plots} label="The run: temperatures and probes" xLabel="Time" xUnit={mins ? 'min' : 's'}
        onScrub={run ? setT : undefined} cursorX={run ? (t ?? end) * k : undefined} hoverX={hoverX} onHoverX={(x) => useThermal.getState().setHoverX(x)} />
    </Tile>
  );
}

const SPEEDS = [{ value: 10, label: '10×' }, { value: 60, label: '60×' }, { value: 300, label: '300×' }];

// The floating dock for a transient load, with playback available once a run arrives.
export function ThermalDock({ run, state }) {
  const pb = useThermal((s) => s.pb);
  const end = run?.result.series.t.at(-1) ?? 0;
  usePlayback(end);
  const disabled = !(end > 0), stale = state === 'stale' || state === 'held';
  const setPb = useThermal.getState().setPb;
  return (
    <Dock label={stale ? 'Previous warm-up playback' : 'Warm-up playback'} className={state && `is-${state}`} disabled={disabled} running={!disabled && pb.playing} resetLabel="Back to the start"
      onPlay={() => setPb({ playing: !pb.playing, t: !pb.playing && pb.t >= end ? 0 : pb.t })}
      onReset={() => setPb({ t: 0, playing: false })}>
      <DockPlayback range={[0, end]} t={pb.t ?? end} disabled={disabled} onSeek={(x) => setPb({ t: x, playing: false })}
        readout={disabled ? <Ph /> : timeText(pb.t ?? end)} speeds={SPEEDS} speed={pb.speed} onSpeed={(v) => setPb({ speed: v })} />
    </Dock>
  );
}

// Advances the playback time while playing, at its speed (run seconds per second), and stops at the end.
function usePlayback(end) {
  const playing = useThermal((s) => s.pb.playing);
  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0, last = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      const { pb, setPb } = useThermal.getState();
      const t = (pb.t ?? 0) + dt * pb.speed;
      if (t >= end) { setPb({ t: end, playing: false }); return; }
      setPb({ t });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, end]);
}
