// A tab list in the line style (components/tabs.css): the tabs share the width, the chosen one underlined. Only the
// chosen tab is in the Tab order; Left and Right (wrapping), Home and End move the focus and pick at once, as the
// panels show without delay. options: [{ value, label, icon, id, controls }]: icon names an Icon; id is the tab's and
// controls its panel's, which the caller renders with role="tabpanel" and aria-labelledby={id}.
import { Icon } from './Icon.jsx';

const KEYS = { ArrowLeft: -1, ArrowRight: 1 };

export function Tabs({ label, options, value, onChange }) {
  const n = options.length, on = Math.max(0, options.findIndex((o) => o.value === value));
  const onKeyDown = (e, i) => {
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key in KEYS ? (i + KEYS[e.key] + n) % n : -1;
    if (to < 0) return;
    e.preventDefault();
    e.currentTarget.parentElement.children[to].focus();
    if (to !== on) onChange(options[to].value);
  };
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="tab" id={o.id} aria-controls={o.controls} aria-selected={i === on} tabIndex={i === on ? 0 : -1}
          onClick={() => onChange(o.value)} onKeyDown={(e) => onKeyDown(e, i)}>
          {o.icon && <Icon name={o.icon} />}
          <span className="tabs__label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
