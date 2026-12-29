// Page structure: a calculator's head (its design card) and sections that hold a bento grid of tiles.
import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Status } from '../ui/display.jsx';
import { Icon } from '../ui/Icon.jsx';
import { InfoTip } from '../ui/InfoTip.jsx';
import { cx } from '../../lib/format.js';
import { DEMO } from '../../lib/demo.js';
import { useAuth } from '../../state/auth.js';
import { cardSlotFor, useSettingsDrawer } from '../../state/settingsDrawer.js';

// A calculator's head. Omit title when the first section supplies the visible h1. The design on the page
// is a card: its name (SaveName), a mark while it is being solved (busy), what acts on it (reset, Run, Save, New), and
// under them a lasting status (a reason it cannot be solved, a run's progress). A failed sign-in (lib/auth.js) is a
// status too, shown while the page has none of its own (layout.css). The card is in the bar at the window's top right
// (Pages), which on a wide window slides over beside the open Setup drawer; on a narrower one the drawer covers the
// bar while it is on screen, and the card is the drawer's first (state/settingsDrawer cardSlotFor). The card is drawn
// into one element of its own, which is moved between the two places, so moving the card keeps its state: a question
// SaveBar is asking, a name being typed, a save under way. Rendered without a document (the markup tests), the card
// stays in place.
export function TitleRow({ title, name, busy, status, actions, className }) {
  const signInError = useAuth((s) => s.error);
  const target = useSettingsDrawer(cardSlotFor), cardSlot = useSettingsDrawer((s) => s.cardSlot);
  const inDrawer = !!target && target === cardSlot;
  // Without a saved design's name and controls, leave the drawer clear while editing. The bar can still show
  // the solver's mark, and either place can show an error and its reset button.
  const visible = !DEMO || status || (busy && !inDrawer);
  const slot = visible ? target : null;
  const [host] = useState(() => (typeof document === 'undefined' ? null : Object.assign(document.createElement('div'), { className: 'title-row__host' })));
  useLayoutEffect(() => {
    if (!slot) return undefined;
    slot.append(host);
    return () => host.remove();
  }, [slot, host]);
  const card = DEMO ? (
    <div className="title-row__head" aria-live="polite">{busy}<div className="title-row__status">{status}</div>{actions}</div>
  ) : (
    <section className={cx('title-row', inDrawer && 'card setting-group', className)} aria-label="Design">
      <div className="title-row__head">
        <div className="title-row__name">{name}</div>
        {busy}
        <div className="title-row__actions">{actions}</div>
      </div>
      <div className="title-row__status" aria-live="polite">
        {status}
        {signInError && <TitleStatus className="title-row__sign-in" icon={<Status state="crit" size="sm" label="Error" />} text={signInError} />}
      </div>
    </section>
  );
  return <>
    {title && <h1 className="visually-hidden">{title}</h1>}
    {visible && (host ? createPortal(card, host) : card)}
  </>;
}

export function TitleStatus({ icon, text, children, tabIndex, className }) {
  return <span className={cx('title-row__status-content', className)} title={text} tabIndex={tabIndex}>
    {icon}
    <span className="title-row__status-text">{children ?? text}</span>
  </span>;
}

// A titled page section. hint is the explanation behind the title's info button; actions sit to the right.
export function Section({ id, title, pageTitle, hint, actions, children, label, className }) {
  return (
    <section className={cx('section', className)} id={id} aria-label={label || (typeof title === 'string' ? title : undefined)}>
      <header className="section__head">
        <div className="section__title">
          {pageTitle ? <h1>{title}</h1> : <h2>{title}</h2>}
          {hint && <InfoTip label={typeof title === 'string' ? title : label}>{hint}</InfoTip>}
        </div>
        {actions && <div className="section__actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

// 12-column grid. Tiles choose their span; on narrow screens every tile is full width.
export function Bento({ children, className, as: Tag = 'div', ...rest }) {
  return <Tag className={cx('bento', className)} {...rest}>{children}</Tag>;
}

const STATES = ['loading', 'empty', 'stale', 'held'];

// A card in the grid. span: columns at desktop width (1–12); spanMd: at tablet width; spanXl: on a wide screen
// (a 27" or 32" monitor; default span); rows: row span.
// Header: title, unit (shown inline, e.g. a chart's units), hint (behind an info button; infoLabel names it when
// the title isn't plain text) and actions. flush removes the body padding (for tables and stacks).
// state: 'loading', 'empty', 'stale' (being worked out again, under a spinner) or 'held' (the last values, dimmed,
// with nothing being worked out). Existing callers can use busy for stale results.
export function Tile({ span = 12, spanMd, spanXl, rows, title, unit, hint, infoLabel, actions, children, className, flush, busy, state, as: Tag = 'div', ...rest }) {
  const shown = STATES.includes(state) ? state : busy ? 'stale' : undefined, stale = shown === 'stale';
  return (
    <Tag className={cx('tile', `span-${span}`, spanMd && `md-span-${spanMd}`, spanXl && `xl-span-${spanXl}`, rows && `rows-${rows}`, flush && 'tile--flush', shown && `is-${shown}`, className)} aria-busy={stale || shown === 'loading' || undefined} {...rest}>
      {(title || actions) && (
        <div className="tile__head">
          <div className="tile__title">
            {typeof title === 'string' ? <h3>{title}</h3> : title}
            {unit && <span className="tile__unit">{unit}</span>}
            {hint && <InfoTip label={infoLabel || (typeof title === 'string' ? title : 'this view')}>{hint}</InfoTip>}
          </div>
          {actions && <div className="tile__actions">{actions}</div>}
        </div>
      )}
      {children}
      {stale && <span className="tile__busy" role="status"><span className="tile__busy-pill glass"><Icon name="spinner" className="icon-spin" />Updating</span></span>}
    </Tag>
  );
}

// Two sections in one row on a wide screen (a workspace of 1800 px or more), on the page's one split: the one with
// className "section-row__wide" (the hand calculation, the fin types) on the left two thirds, "section-row__narrow"
// (the optimization) on the right third, their tiles stretched to one height. Narrower, one under the other in the
// page's order.
export function SectionRow({ children }) {
  return <div className="section-row">{children}</div>;
}

// Vertical stack of tiles that acts as one grid cell (e.g. one design column).
export function Stack({ span = 12, spanMd, spanXl, children, className, ...rest }) {
  return <div className={cx('stack', `span-${span}`, spanMd && `md-span-${spanMd}`, spanXl && `xl-span-${spanXl}`, className)} {...rest}>{children}</div>;
}
