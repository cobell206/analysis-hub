// Keep a calculator's last solved design and result together so an invalid edit leaves its readouts in place.
// The title describes the current design. On first failure, the body uses that design to build its empty frame.
import { useState } from 'react';
import { TitleStatus } from './Bento.jsx';
import { IconButton } from '../ui/Button.jsx';
import { Status } from '../ui/display.jsx';
import { cx } from '../../lib/format.js';

export function Solved({ design, result, error, onReset, title, children }) {
  const [last, setLast] = useState(null);
  if (result && (last?.design !== design || last?.result !== result)) setLast({ design, result });
  const shown = result ? { design, result } : last;
  const state = result ? undefined : shown ? 'stale' : 'empty';
  return <>
    {title({
      className: 'title-row--solved',
      status: error && <TitleStatus icon={<Status state="crit" label="Can't solve" />} tabIndex={0}>{error}</TitleStatus>,
      reset: <span className="title-row__reset">{error && onReset && <IconButton size="sm" icon="reset" label="Reset" onClick={onReset} />}</span>,
    })}
    <div className={cx('solved', state && `is-${state}`)}>{children({ design, ...shown, state })}</div>
  </>;
}
