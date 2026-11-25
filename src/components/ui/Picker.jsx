// The app's select, in the Setup drawer and elsewhere: a button that shows the choice and opens the list under it
// (native Popover API, as InfoTip, so a click outside or Escape closes it). The keyboard is a select's: the focus
// stays on the button; Enter, Space or an arrow opens the list; arrows, Home and End move in it, past disabled
// options; a letter goes to the next option starting with it; Enter or Space picks; Tab picks and moves on.
// options: [{ value, label, icon?, disabled? }]: label is text; icon an element, usually an svg. Its name: label, or
// else the label of the Field row it sits in (<Field row label="…"><Picker … /></Field>).
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../lib/format.js';
import { Field, FieldLabel } from './fields.jsx';

export function Picker({ id, value, onChange, options, label }) {
  const auto = useId(), bid = id || auto, lid = `${bid}-list`;
  const button = useRef(null), list = useRef(null);
  const fieldLabel = useContext(FieldLabel), labelledBy = label ? undefined : fieldLabel;
  const [open, setOpen] = useState(false);
  // the option the keyboard is on while the list is open
  const [active, setActive] = useState(0);
  const first = options.findIndex((o) => !o.disabled), selected = options.findIndex((o) => o.value === value);
  const chosen = selected < 0 ? Math.max(0, first) : selected, current = options[chosen];

  // under the button (above it if there's no room), as wide as the button at least, inside the window
  const position = () => {
    const p = list.current, b = button.current;
    if (!p || !b || !p.matches(':popover-open')) return;
    const r = b.getBoundingClientRect();
    p.style.minWidth = `${r.width}px`;
    const w = p.offsetWidth, h = p.offsetHeight;
    p.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
    p.style.top = `${r.bottom + 4 + h <= window.innerHeight - 8 ? r.bottom + 4 : Math.max(8, r.top - h - 4)}px`;
  };
  const show = (at = current?.disabled ? first : chosen) => {
    setActive(at);
    if (!list.current.matches(':popover-open')) list.current.showPopover();
    position();
  };
  const hide = () => { if (list.current.matches(':popover-open')) list.current.hidePopover(); };
  const pick = (i) => {
    const o = options[i];
    if (!o || o.disabled || button.current.matches(':disabled')) return;
    hide();
    if (o.value !== value) onChange(o.value);
  };

  useEffect(() => {
    const p = list.current, onToggle = (e) => setOpen(e.newState === 'open');
    p.addEventListener('toggle', onToggle);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => { p.removeEventListener('toggle', onToggle); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, []);
  useEffect(() => { if (open) list.current.children[active]?.scrollIntoView({ block: 'nearest' }); }, [open, active]);

  const onKeyDown = (e) => {
    const n = options.length, k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
      e.preventDefault();
      if (!open) return show();
      const dir = k === 'ArrowDown' || k === 'Home' ? 1 : -1;
      const start = k === 'Home' ? 0 : k === 'End' ? n - 1 : active + dir;
      for (let i = start; i >= 0 && i < n; i += dir) {
        if (!options[i].disabled) return setActive(i);
      }
      return;
    }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); return open ? pick(active) : show(); }
    if (k === 'Tab' && open) return pick(active);
    if (k.length === 1 && /\S/.test(k) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // the next option that starts with the letter, after the one the keyboard is on
      const from = open ? active : chosen;
      for (let j = 1; j <= n; j++) {
        const i = (from + j) % n;
        if (!options[i].disabled && String(options[i].label).toLowerCase().startsWith(k.toLowerCase())) { if (open) setActive(i); else show(i); break; }
      }
    }
  };

  return (
    <span className="ctl-wrap ctl-wrap--select picker">
      <button ref={button} id={bid} type="button" className="ctl picker__button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={lid}
        aria-label={label} aria-labelledby={labelledBy} aria-activedescendant={open && options[active] ? `${lid}-${active}` : undefined}
        disabled={first < 0} onClick={() => (open ? hide() : show())} onKeyDown={onKeyDown}>
        {current?.icon && <span className="picker__icon" aria-hidden="true">{current.icon}</span>}
        <span className="picker__label">{current?.label}</span>
      </button>
      <div ref={list} id={lid} popover="auto" role="listbox" aria-label={label} aria-labelledby={labelledBy} className="picker__list glass glass--strong">
        {options.map((o, i) => (
          <div key={o.value} id={`${lid}-${i}`} role="option" aria-selected={i === chosen} aria-disabled={o.disabled || undefined}
            className={cx('picker__option', i === active && !o.disabled && 'is-active')} onPointerMove={o.disabled ? undefined : () => setActive(i)} onClick={() => pick(i)}>
            {o.icon && <span className="picker__icon" aria-hidden="true">{o.icon}</span>}
            <span className="picker__label">{o.label}</span>
          </div>
        ))}
      </div>
    </span>
  );
}

export function PickerField({ label, id, row, ...rest }) {
  const auto = useId(), fid = id || auto;
  return (
    <Field label={label} htmlFor={fid} row={row}>
      <Picker id={fid} label={label} {...rest} />
    </Field>
  );
}
