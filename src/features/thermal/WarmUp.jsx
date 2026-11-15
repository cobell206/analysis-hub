// The transient on one time axis: the temperatures through the run (the hottest source, the hottest fin tip, the base's
// mean and the coolant leaving), the probes placed on the temperature view (when there are any) and the power put in
// (when it changes: a pulse or a cycle), stacked with one crosshair; beside them each line's value at the moment on screen and its peak through the run, which
// is also their legend. The dock plays the run back through every view on the page. The load profile itself is set in
// Settings, Heat load, with its timings.
import { useEffect, useMemo } from 'react';
import { ChartStack } from '../../components/charts/ChartStack.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { Dock, DockPlayback } from '../../components/layout/Dock.jsx';
import { Swatch } from '../../components/ui/display.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { interp } from '../../lib/interp.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { valueOf } from '../../lib/thermal/probe.js';
import { timeText } from './format.js';
import { useProbes } from './Probes.jsx';

const minutes = (tEnd) => tEnd > 300;
// the run's temperatures: name, series, color
const LINES = [['Hottest source', 'peak', 't-peak'], ['Hottest fin tip', 'finTip', 't-fin'], ['Base, mean', 'baseMean', 't-base'], ['Coolant out', 'fluidOut', 't-fluid']];

export function WarmUp({ result, design }) {
  const C = usePalette();
  const t = useThermal((s) => s.pb.t), hoverX = useThermal((s) => s.hoverX);
  const S = result.series, end = S.t[S.t.length - 1] || 0, mins = minutes(end), k = mins ? 1 / 60 : 1;
  const steady = result.summary, hottest = Math.max(...S.peak, steady.Tpeak), Tin = design.coolant.Tin;
  const probes = useProbes(result.mesh);
  // every line through the run: [name, color, [[t s, value]], unit]
  const lines = useMemo(() => [
    ...LINES.map(([name, key, col]) => [name, C[col], S.t.map((tt, i) => [tt, S[key][i]]), '°C']),
    ...(result.frames.length ? probes.map((pr) => [`Probe ${pr.n}`, C[`probe-${pr.n}`], result.frames.map((fr) => [fr.t, valueOf(fr.field, pr.cell)]), '°C']) : []),
    ['Power in', C['t-power'], S.t.map((tt, i) => [tt, S.power[i]]), 'W'],
  ], [S, result.frames, probes, C]);
  const plots = useMemo(() => {
    const series = (from, to) => lines.slice(from, to).map(([name, color, pts]) => ({ name, color, pts: pts.map(([tt, v]) => [tt * k, v]) }));
    const nProbes = lines.length - LINES.length - 1;
    // the limit, when it is near enough to the run to draw without flattening it; the time to 63% of a step's rise
    const limitShown = design.limit <= hottest + 0.6 * (hottest - Tin), tau = design.load.kind === 'step' ? steady.tau : null;
    const list = [{
      key: 'T', name: 'Temperatures', height: 200, fill: true,
      plot: {
        dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 2, series: series(0, LINES.length),
        refs: design.load.kind === 'step' ? [{ y: steady.Tpeak, color: C['t-peak'], label: 'Steady', end: true }] : [],
        limits: limitShown ? [{ y: design.limit, side: 'above', state: 'crit', label: `Limit ${design.limit} °C` }] : [],
        xRefs: tau ? [{ x: tau * k, label: `63% · ${timeText(tau)}` }] : [],
      },
    }];
    if (nProbes) list.push({ key: 'P', name: 'Probes', height: 110, plot: { dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 2, series: series(LINES.length, LINES.length + nProbes) } });
    // the power in, when it changes (a pulse or a cycle); a step's is one number, in the readout
    if (design.load.kind !== 'step') list.push({ key: 'W', name: 'Power in', height: 56, plot: { dec: 1, sfx: ' W', yUnit: 'W', zero: true, minSpan: 1, series: series(-1) } });
    return list;
  }, [lines, k, C, design.load.kind, design.limit, steady.Tpeak, steady.tau, hottest, Tin]);
  const setT = (x) => useThermal.getState().setPb({ t: x / k, playing: false });
  const at = t ?? end;
  return (
    <Section id="th-warmup" title="Warm-up" hint="The run starts with the whole sink at the inlet temperature. Drag across the charts or press play to see that moment in the views above.">
      <Bento>
        <Tile span={8} spanXl={9}>
          <ChartStack plots={plots} label="The run: temperatures, probes and power" xLabel="Time" xUnit={mins ? 'min' : 's'}
            onScrub={setT} cursorX={at * k} hoverX={hoverX} onHoverX={(x) => useThermal.getState().setHoverX(x)} />
        </Tile>
        <Tile span={4} spanXl={3} flush className="warmup-readout">
          <Table variant="readout" aria-label="Each line at the moment on screen and at its peak">
            <thead><tr><th scope="col"><span className="visually-hidden">Line</span></th><th scope="col">At {timeText(at)}</th><th scope="col">Peak</th></tr></thead>
            <tbody>{lines.map(([name, color, pts, unit]) => (
              <tr key={name}>
                <th scope="row"><Swatch color={color} />{name}</th>
                <td>{fmt(interp(pts, Math.min(at, pts[pts.length - 1][0])), 1)} {unit}</td>
                <td>{fmt(Math.max(...pts.map((p) => p[1])), 1)} {unit}</td>
              </tr>
            ))}</tbody>
          </Table>
        </Tile>
      </Bento>
    </Section>
  );
}

const SPEEDS = [{ value: 10, label: '10×' }, { value: 60, label: '60×' }, { value: 300, label: '300×' }];

// The floating dock, while there is a run to play: play / pause, back to the start, the scrubber and the speed.
export function ThermalDock({ result }) {
  const pb = useThermal((s) => s.pb);
  const end = result?.series.t.length ? result.series.t[result.series.t.length - 1] : 0;
  usePlayback(end);
  if (!(end > 0)) return null;
  const setPb = useThermal.getState().setPb;
  return (
    <Dock label="Warm-up playback" running={pb.playing} resetLabel="Back to the start"
      onPlay={() => setPb({ playing: !pb.playing, t: !pb.playing && pb.t >= end ? 0 : pb.t })}
      onReset={() => setPb({ t: 0, playing: false })}>
      <DockPlayback range={[0, end]} t={pb.t ?? end} onSeek={(x) => setPb({ t: x, playing: false })}
        readout={timeText(pb.t ?? end)} speeds={SPEEDS} speed={pb.speed} onSpeed={(v) => setPb({ speed: v })} />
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
