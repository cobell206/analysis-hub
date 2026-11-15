// The transient: temperatures through the run (the hottest source, the base's mean, the hottest fin tip and the
// coolant leaving), the power put in, the probes placed on the temperature view, and the dock that plays the run back through every view on the page. The load
// profile itself is set in Settings, Heat load, with its timings.
import { useEffect, useMemo } from 'react';
import { Chart } from '../../components/charts/Chart.jsx';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { Dock, DockPlayback } from '../../components/layout/Dock.jsx';
import { KeyValues, Legend, Note } from '../../components/ui/display.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { interp } from '../../lib/interp.js';
import { useThermal } from '../../state/thermal.js';
import { fmt } from '../../lib/format.js';
import { valueOf } from '../../lib/thermal/probe.js';
import { timeText } from './format.js';
import { useProbes } from './Probes.jsx';

const minutes = (tEnd) => tEnd > 300;

export function WarmUp({ result, design }) {
  const C = usePalette();
  const t = useThermal((s) => s.pb.t), hoverX = useThermal((s) => s.hoverX);
  const S = result.series, mins = minutes(S.t[S.t.length - 1] || 0), k = mins ? 1 / 60 : 1;
  const steady = result.summary, hottest = Math.max(...S.peak, steady.Tpeak), Tin = design.coolant.Tin;
  const limitShown = design.limit <= hottest + 0.6 * (hottest - Tin);
  const plot = useMemo(() => {
    const line = (arr) => S.t.map((tt, i) => [tt * k, arr[i]]);
    return {
      dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 2,
      series: [
        { name: 'Coolant out', color: C['t-fluid'], pts: line(S.fluidOut) },
        { name: 'Hottest fin tip', color: C['t-fin'], pts: line(S.finTip) },
        { name: 'Base, mean', color: C['t-base'], pts: line(S.baseMean) },
        { name: 'Hottest source', color: C['t-peak'], pts: line(S.peak) },
      ],
      refs: design.load.kind === 'step' ? [{ y: steady.Tpeak, color: C['t-peak'], label: 'Steady', end: true }] : [],
      // the limit, when it is near enough to the run to draw without flattening it
      limits: limitShown ? [{ y: design.limit, side: 'above', state: 'crit', label: `Limit ${design.limit} °C` }] : [],
    };
  }, [S, k, C, design.load.kind, design.limit, steady.Tpeak, limitShown]);
  const probes = useProbes(result.mesh);
  const probePlot = useMemo(() => (!probes.length || !result.frames.length ? null : {
    dec: 1, sfx: ' °C', yUnit: '°C', minSpan: 2,
    series: probes.map((pr) => ({ name: `Probe ${pr.n}`, color: C[`probe-${pr.n}`], pts: result.frames.map((fr) => [fr.t * k, valueOf(fr.field, pr.cell)]) })),
  }), [probes, result.frames, k, C]);
  const power = useMemo(() => ({ dec: 1, sfx: ' W', yUnit: 'W', zero: true, minSpan: 1, series: [{ name: 'Power in', color: C['t-power'], pts: S.t.map((tt, i) => [tt * k, S.power[i]]) }] }), [S, k, C]);
  const setT = (x) => useThermal.getState().setPb({ t: x / k, playing: false });
  const share = { hoverX, onHoverX: (x) => useThermal.getState().setHoverX(x) };
  const at = t === null ? null : t * k;
  const tauText = result.summary.tau ? `It reaches 63% of its steady rise in ${timeText(result.summary.tau)}.` : '';
  return (
    <Section id="th-warmup" title="Warm-up" hint="The run starts with the whole sink at the inlet temperature. Drag across a chart or press play to see that moment in the views above.">
      <Bento>
        <Tile span={8} title="Temperatures" unit={limitShown ? undefined : `${design.limit} °C limit is above the scale`}>
          <Legend small items={plot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
          <Chart plot={plot} label="Temperatures through the run" xLabel="Time" xUnit={mins ? 'min' : 's'} height={220} onScrub={setT} cursorX={at} {...share} />
          {tauText && <Note>{tauText}</Note>}
        </Tile>
        <Tile span={4} title="Heat load" hint="Total power of all sources.">
          <Chart plot={power} label="Power put in through the run" xLabel="Time" xUnit={mins ? 'min' : 's'} height={120} onScrub={setT} cursorX={at} {...share} />
          <ReadAt result={result} t={t} />
        </Tile>
        {probePlot && <Tile span={12} title="Probes">
          <Legend small items={probePlot.series.map((s) => ({ kind: 'line', color: s.color, label: s.name }))} />
          <Chart plot={probePlot} label="The probes' temperatures through the run" xLabel="Time" xUnit={mins ? 'min' : 's'} height={200} onScrub={setT} cursorX={at} {...share} />
        </Tile>}
      </Bento>
    </Section>
  );
}

// The numbers at the playback time, under the power chart.
function ReadAt({ result, t }) {
  const S = result.series, C = usePalette();
  if (t === null || !S.t.length) return null;
  const v = (arr) => interp(S.t.map((tt, i) => [tt, arr[i]]), Math.min(t, S.t[S.t.length - 1]));
  const rows = [['Hottest source', S.peak, 't-peak'], ['Base, mean', S.baseMean, 't-base'], ['Hottest fin tip', S.finTip, 't-fin'], ['Coolant out', S.fluidOut, 't-fluid']];
  return <KeyValues className="read-at" items={[['At', timeText(t)], ...rows.map(([label, arr, col]) => [label, `${fmt(v(arr), 1)} °C`, C[col]])]} />;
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
