// The floating bar at the bottom of a page that plays a run back: play / pause, a reset, and (as children) the
// scrubber and speed. What is run is an input, so it is set in Settings, not here.
import { IconButton } from '../ui/Button.jsx';
import { RangeInput } from '../ui/fields.jsx';
import { Segmented } from '../ui/Segmented.jsx';
import { cx } from '../../lib/format.js';

// children: <DockPlayback />
export function Dock({ label = 'Playback', running, onPlay, resetLabel, onReset, children, disabled, className }) {
  return (
    <div className={cx('dock glass', className)} role="toolbar" aria-label={label}>
      <div className="dock__actions">
        <IconButton variant="primary" icon={running ? 'pause' : 'play'} label={running ? 'Pause' : 'Play'} onClick={onPlay} disabled={disabled} />
        <IconButton icon="reset" label={resetLabel} onClick={onReset} disabled={disabled} />
      </div>
      {children}
    </div>
  );
}

// Scrubber, position readout and speed for a run being played. range: [start, end] in the run's own units.
export function DockPlayback({ range, t, onSeek, readout, speeds, speed, onSpeed, disabled }) {
  const [a, b] = range;
  return (
    <div className="dock__playback">
      <RangeInput
        className="dock__range"
        min={0}
        max={1000}
        value={b > a ? Math.round(((t - a) / (b - a)) * 1000) : 0}
        color="var(--accent)"
        label="Playback position"
        disabled={disabled}
        onChange={(v) => onSeek(a + (v / 1000) * (b - a))}
      />
      <output>{readout}</output>
      <Segmented label="Playback speed" options={speeds} value={speed} onChange={onSpeed} />
    </div>
  );
}
