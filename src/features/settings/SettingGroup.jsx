// One titled card of settings in the Settings drawer: rows of label / control, then any derived readouts.
// hint sits behind an "i"; tag is a short readout at the right of the title.
import { InfoTip } from '../../components/ui/InfoTip.jsx';

export function SettingGroup({ title, hint, tag, children }) {
  return (
    <section className="card setting-group">
      <header className="setting-group__head">
        <h3>{title}</h3>
        {hint && <InfoTip label={title}>{hint}</InfoTip>}
        {tag && <span className="setting-group__tag">{tag}</span>}
      </header>
      {children}
    </section>
  );
}
