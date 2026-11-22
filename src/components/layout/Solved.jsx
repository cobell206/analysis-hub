// Keep a calculator's last solved design and result together so an invalid edit leaves its readouts in place.
// The title describes the current design. On first failure, the body uses that design to build its empty frame.
import { useState } from 'react';
import { TitleStatus } from './Bento.jsx';
import { IconButton } from '../ui/Button.jsx';
import { Status } from '../ui/display.jsx';
import { cx } from '../../lib/format.js';

export function Solved({ design, result, error, onReset, onRestore, title, children }) {
  const [last, setLast] = useState(null);
  if (result && (last?.design !== design || last?.result !== result)) setLast({ design, result });
  const shown = result ? { design, result } : last;
  const state = result ? undefined : shown ? 'stale' : 'empty';
  return <>
    {title({
      className: 'title-row--solved',
      status: error && <TitleStatus icon={<Status state="crit" label="Can't solve" />} tabIndex={0}>{error}</TitleStatus>,
      // The way out of a design that cannot be solved: back to the last one that did, which keeps the rest of the
      // user's work. Only with no such design (one stored in an invalid state) does it start from the defaults.
      reset: <span className="title-row__reset">{error && (last
        ? onRestore && <IconButton size="sm" icon="undo" label="Back to the last design that solved" onClick={() => onRestore(last.design)} />
        : onReset && <IconButton size="sm" icon="reset" label="Reset to defaults" onClick={onReset} />)}</span>,
    })}
    {/* the last solved design's content is another design's: dimmed, and out of reach of pointer, keyboard and screen reader */}
    <div className={cx('solved', state && `is-${state}`)} inert={state === 'stale' || undefined}>{children({ design, ...shown, state })}</div>
  </>;
}
