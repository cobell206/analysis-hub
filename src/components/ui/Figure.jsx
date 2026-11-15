// A titled figure inside a tile: the caption row (its title, the explanation behind an info button, and any controls
// at the right), then the drawing or chart and whatever reads it. hintLabel names the info button when the title
// isn't plain text.
import { InfoTip } from './InfoTip.jsx';
import { cx } from '../../lib/format.js';

export function Figure({ title, hint, hintLabel, actions, className, children }) {
  return (
    <figure className={cx('figure', className)}>
      <figcaption className="figure__caption">
        <h4>{title}</h4>
        {hint && <InfoTip label={hintLabel || (typeof title === 'string' ? title : 'this figure')}>{hint}</InfoTip>}
        {actions && <div className="figure__actions">{actions}</div>}
      </figcaption>
      {children}
    </figure>
  );
}
