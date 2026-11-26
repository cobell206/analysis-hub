// One-of-many selector, as toggle buttons (aria-pressed): a choice of a value. Tabs are components/ui/Tabs.
// options: [{ value, label, title?, ariaLabel?, disabled? }]; label may be an icon, then give ariaLabel
import { cx } from '../../lib/format.js';
export function Segmented({ options, value, onChange, label, className, id }) {
  return (
    <div className={cx('seg', className)} role="group" aria-label={label} id={id}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          title={o.title}
          aria-label={o.ariaLabel}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          aria-pressed={o.value === value}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
