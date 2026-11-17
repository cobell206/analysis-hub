// What a calculator page shows under its header. While the design on hand solves, its content. While it doesn't
// (a bolt too short for its members, a beam with no supports), why not, over the content of the last design that
// did, dimmed and out of reach: a page that goes blank in the middle of an edit says nothing about what to change.
// With no design solved yet (one saved in a state that can't be), the reason alone, and a way back to the default.
//   what      the thing solved, as the message names it: "beam", "joint"
//   design, result, error   the design on hand, and its result or why there is none
//   onReset   puts the default design back
//   children  ({ design, result }) => the content
import { useState } from 'react';
import { Button } from '../ui/Button.jsx';
import { Status } from '../ui/display.jsx';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';

export function Solved({ what, design, result, error, onReset, children }) {
  // the last design that solved, kept as it was (state adjusted while rendering: no effect, no extra paint)
  const [last, setLast] = useState(null);
  if (result && last?.result !== result) setLast({ design, result });
  const shown = result ? { design, result } : last, open = useSettingsDrawer((s) => s.open);
  return <>
    {error && (
      <div className="solve-error" role="alert">
        <Status state="crit" label="Can't solve" />
        <div className="solve-error__text">
          <strong>{`This ${what} can't be solved`}</strong>
          <span>{error}</span>
        </div>
        <div className="solve-error__actions">
          {!open && <Button icon="settings" onClick={() => useSettingsDrawer.getState().setOpen(true)}>Settings</Button>}
          {!shown && onReset && <Button icon="reset" onClick={onReset}>Start over</Button>}
        </div>
      </div>
    )}
    {shown && <div className={result ? 'solved' : 'solved is-stale'} inert={!result || undefined}>{children(shown)}</div>}
  </>;
}
