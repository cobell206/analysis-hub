// One titled card of settings in the Setup drawer: rows of label / control, then any derived readouts.
// The header: the title, hint behind an "i", then at the right tag (a short value shown nowhere else in the card) and
// actions (a node: ghost icon buttons, Remove last).
import { InfoTip } from '../../components/ui/InfoTip.jsx';

export function SettingGroup({ title, hint, tag, actions, children }) {
  return (
    <section className="card setting-group">
      <header className="setting-group__head">
        <h3>{title}</h3>
        {hint && <InfoTip label={title}>{hint}</InfoTip>}
        {tag && <span className="setting-group__tag">{tag}</span>}
        {actions && <div className="setting-group__actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
