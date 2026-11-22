// The load choices over the empty plots. Each opens Settings where the new load is edited.
import { Button } from '../../components/ui/Button.jsx';
import { useBeam } from '../../state/beam.js';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';

// puts a load of a kind on the beam (or its own weight) and shows where to set it
function start(kind) {
  const beam = useBeam.getState();
  if (kind === 'self') beam.set('selfWeight', true);
  else {
    beam.addLoad();
    const loads = useBeam.getState().design.loads;
    if (kind !== 'point') beam.setLoadKind(loads[loads.length - 1].id, kind);
  }
  const drawer = useSettingsDrawer.getState();
  drawer.setSection(kind === 'self' ? 'beam' : 'loads');
  drawer.setOpen(true);
}

export function AddLoads() {
  return (
    <div className="beam-unloaded">
      <Button variant="primary" icon="plus" onClick={() => start('point')}>Point load</Button>
      <Button icon="plus" onClick={() => start('dist')}>Distributed load</Button>
      <Button icon="plus" onClick={() => start('moment')}>Moment</Button>
      <Button icon="plus" onClick={() => start('self')}>Self-weight</Button>
    </div>
  );
}
