// Display components: status icon, status note, swatch, legend, note, value placeholder, stat tile, key / value list.
import { Icon } from './Icon.jsx';
import { cx } from '../../lib/format.js';

const STATUS = { good: ['check', 'OK'], warn: ['alert', 'check'], crit: ['close', 'problem'] };

// Round good / warn / crit marker. Pass label to override the accessible name.
export function Status({ state, label, size }) {
  if (!state) return null;
  const [icon, name] = STATUS[state];
  return <span className={cx('status', `status--${state}`, size === 'sm' && 'status--sm')} role="img" aria-label={label || name} title={label}><Icon name={icon} /></span>;
}

// A line of text led by its status marker: a caution, or an all-clear. as: 'li' inside a list.
export function StatusNote({ state, label, as: Tag = 'p', children }) {
  return <Tag className="status-note"><Status state={state} size="sm" label={label} />{children}</Tag>;
}

export function Swatch({ color }) {
  return <i className="swatch" style={{ background: color }} />;
}

// items: [{ kind: 'line' | 'dot' | 'ring' | 'arrow', color?, label, weight? }]
export function Legend({ items, label = 'Legend', small }) {
  return (
    <div className={cx('legend', small && 'legend--sm')} aria-label={label}>
      {items.map((it) => (
        <span className="legend__item" key={it.label} title={it.title}>
          <i className={`legend__${it.kind}`} style={!it.color ? undefined : it.kind === 'dash' || it.kind === 'dots' ? { borderTopColor: it.color } : { background: it.color, height: it.weight }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export function Note({ children, id, className }) {
  return <p className={cx('note', className)} id={id}>{children}</p>;
}

// A value that isn't there yet: a dash at least n digits wide (n: the width of the number it stands for), which a
// loading tile draws as a bar. The dash is text, so a screen reader has something to read.
export function Ph({ n = 5 }) {
  return <span className="ph" style={{ '--ph': n }}>–</span>;
}

// Key number tile: label, big value, optional status and detail line.
export function Stat({ label, value, sub, state }) {
  return (
    <div className="stat">
      <span className="stat__label">{label}</span>
      <span className="stat__value"><Status state={state} />{value ?? <Ph />}</span>
      {sub && <span className="stat__sub">{sub}</span>}
    </div>
  );
}

// Label + value list for derived numbers. items: [[label, value, color?]]; a color puts its swatch before the label.
export function KeyValues({ items, className }) {
  return (
    <dl className={cx('kv', className)}>
      {items.map(([k, v, color]) => (
        <div key={k}><dt>{color && <Swatch color={color} />}{k}</dt><dd>{v ?? <Ph />}</dd></div>
      ))}
    </dl>
  );
}
