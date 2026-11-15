// Settings, Designs: save the design on screen under a name, and load or delete the saved ones. They are kept on the
// server (state/designs), where agents read them too ("saved:<name>").
import { useEffect, useState } from 'react';
import { Button, IconButton } from '../../components/ui/Button.jsx';
import { TextInput } from '../../components/ui/fields.jsx';
import { StatusNote } from '../../components/ui/display.jsx';
import { SettingGroup } from '../settings/SettingGroup.jsx';
import { useThermal } from '../../state/thermal.js';
import { loadDesigns, removeDesign, saveDesign, useDesigns } from '../../state/designs.js';
import { fmt } from '../../lib/format.js';
import { dpText } from './format.js';

const NAME_MAX = 48;
const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function SavedDesigns() {
  const { list, error } = useDesigns(), design = useThermal((s) => s.design);
  const [name, setName] = useState(''), [asking, setAsking] = useState(null);
  useEffect(() => { loadDesigns(); }, []);
  const nm = name.trim(), taken = list?.find((d) => d.name.toLowerCase() === nm.toLowerCase());
  const onScreen = JSON.stringify(design);
  const save = async (e) => { e.preventDefault(); if (nm && await saveDesign(nm)) setName(''); };
  return <>
    <SettingGroup title="Save this design" hint="Saved designs are kept on this computer's server, not in the browser, so agents can use them too.">
      <form className="save-design" onSubmit={save}>
        <TextInput value={name} onChange={setName} label="Design name" placeholder="Name" maxLength={NAME_MAX} />
        <Button type="submit" variant="primary" icon="check" disabled={!nm}>{taken ? 'Replace' : 'Save'}</Button>
      </form>
      {taken && <p className="save-design__note">Replaces the saved “{taken.name}”.</p>}
    </SettingGroup>
    <SettingGroup title="Saved" tag={list?.length ? String(list.length) : undefined}>
      {error && <StatusNote state="crit" label="Error">{error}</StatusNote>}
      {list && !list.length && <p className="save-design__note">None yet.</p>}
      {!!list?.length && <ul className="saved-list">
        {list.map((d) => (
          <li key={d.id} className="saved-row">
            <div className="saved-row__text">
              <span className="saved-row__name">{d.name}{JSON.stringify(d.design) === onScreen && <span className="fin-compare__tag">On screen</span>}</span>
              <span className="saved-row__meta">{[when(d.savedAt), ...(d.metrics ? [`${fmt(d.metrics.Tpeak, 1)} °C`, `${fmt(d.metrics.Rth, 3)} K/W`, dpText(d.metrics.dp)] : [])].join(' · ')}</span>
            </div>
            {asking === d.id
              ? <div className="saved-row__actions">
                  <Button size="sm" onClick={() => { removeDesign(d.id); setAsking(null); }}>Delete</Button>
                  <Button size="sm" onClick={() => setAsking(null)}>Keep</Button>
                </div>
              : <div className="saved-row__actions">
                  <Button size="sm" onClick={() => useThermal.getState().load(d.design)}>Load</Button>
                  <IconButton size="sm" icon="trash" label={`Delete ${d.name}`} onClick={() => setAsking(d.id)} />
                </div>}
          </li>
        ))}
      </ul>}
    </SettingGroup>
  </>;
}
