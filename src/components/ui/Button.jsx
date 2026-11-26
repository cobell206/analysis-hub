import { Icon } from './Icon.jsx';
import { cx } from '../../lib/format.js';

// Text button, optionally with a leading icon. variant: 'primary' for the one main action in a group.
export function Button({ variant, size, icon, className, children, ...rest }) {
  return (
    <button type="button" className={cx('btn', variant === 'primary' && 'btn--primary', size === 'sm' && 'btn--sm', className)} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

// Square icon-only button; label is its accessible name and tooltip. variant: 'primary', or 'ghost' (borderless,
// 28 px: a card header's actions).
export function IconButton({ icon, label, variant, size, className, ...rest }) {
  return (
    <button
      type="button"
      className={cx('btn', 'btn--icon', variant === 'primary' && 'btn--primary', variant === 'ghost' && 'btn--ghost', size === 'sm' && 'btn--sm', className)}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}
