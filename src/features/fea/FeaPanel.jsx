// The panel over the Stress view: what the pointer or the last click is on and what to do with the faces picked, while
// the study is set up; the stress scale and what is drawn with it, over a result.
import { Button } from '../../components/ui/Button.jsx';
import { Legend, Ph } from '../../components/ui/display.jsx';
import { HeatLegend } from '../../components/charts/HeatLegend.jsx';
import { Picker } from '../../components/ui/Picker.jsx';
import { usePalette } from '../../hooks/useTheme.js';
import { faceGroups, faceLabel, facesOf, sameRadius } from '../../lib/fea/faces.js';
import { loadTitle, supportTitle } from '../../lib/fea/setup.js';
import { css, OVER } from '../../lib/view3d/colormap.js';
import { matching, pickAll, resultOf, select, setLayers, setTarget, use, useFea } from '../../state/fea.js';
import { useSettingsDrawer } from '../../state/settingsDrawer.js';
import { areaText, deflectionFactor, stressText } from './format.js';

const span = ({ bounds: [lo, hi] }) => Math.hypot(...hi.map((v, i) => v - lo[i]));
export const deflectionOf = ({ part, step }) => part && step ? deflectionFactor(step.movement, span(part)) : 1;

// To the card just filled, on the drawer's tab: a load still needs its size, so on a narrow window the drawer opens.
function toCard(kind, index) {
  if (index === null) return;
  const drawer = useSettingsDrawer.getState();
  drawer.setSection(kind === 'load' ? 'fea-loads' : 'fea-supports');
  if (kind === 'load') drawer.setOpen(true);
}

const targetTitle = (target, setup, caseIndex) => target.kind === 'support' ? supportTitle(setup.supports[target.index], target.index)
  : loadTitle(setup.cases[Math.min(caseIndex, setup.cases.length - 1)].loads[target.index], target.index);

export function FacePanel() {
  const s = useFea(), { part, selection, picked, hover, target, setup } = s, C = usePalette();
  const face = part.faces.find((f) => f.id === (hover ?? picked)) ?? (selection.length === 1 ? facesOf(part, selection)[0] : null);
  const last = part.faces.find((f) => f.id === picked), like = matching(s), round = last ? sameRadius(part.faces, last) : [];
  const groups = faceGroups(part.faces), chosen = groups.findIndex(({ ids }) => ids.length === selection.length && ids.every((id) => selection.includes(id)));
  const all = (ids) => ids.length > 1 && ids.some((id) => !selection.includes(id));
  return (
    <div className="cfd-layers glass glass--strong fea-panel">
      <Picker label="Faces" value={chosen} options={[{ value: -1, label: selection.length ? `${selection.length} picked` : 'Pick faces', disabled: true },
        ...groups.map(({ name }, value) => ({ value, label: name }))]} onChange={(i) => select(groups[i].ids, groups[i].ids[0])} />
      <div className="fea-panel__face"><span>{face ? faceLabel(face) : <Ph n={12} />}</span><span>{face ? areaText(face.area) : <Ph n={6} />}</span></div>
      <div className="cfd-layers__row">
        <Button size="sm" className="cfd-layers__toggle" disabled={!all(like)} onClick={() => pickAll(like)}>{like.length > 1 ? `Matching ${like.length}` : 'Matching'}</Button>
        <Button size="sm" className="cfd-layers__toggle" disabled={!all(round)} onClick={() => pickAll(round)}>{round.length > 1 ? `Same radius ${round.length}` : 'Same radius'}</Button>
        <Button size="sm" className="cfd-layers__toggle" disabled={!selection.length} onClick={() => select([])}>Clear</Button>
      </div>
      <div className="cfd-layers__row">
        {target
          ? <Button size="sm" variant="primary" className="cfd-layers__toggle" icon="check" onClick={() => setTarget(null)}>{targetTitle(target, setup, s.caseIndex)}</Button>
          : <>
              <Button size="sm" className="cfd-layers__toggle" icon="support" disabled={!selection.length} onClick={() => toCard('support', use('support'))}>Hold</Button>
              <Button size="sm" className="cfd-layers__toggle" icon="load" disabled={!selection.length} onClick={() => toCard('load', use('load'))}>Load</Button>
            </>}
      </div>
      <Legend small label="Faces" items={[{ kind: 'dot', color: C.accent, label: 'Picked' }, { kind: 'dot', color: C['t-fluid'], label: 'Held' }, { kind: 'dot', color: C['t-peak'], label: 'Loaded' }]} />
    </div>
  );
}

export const surfaceRange = ({ stress }) => { let lo = Infinity, hi = -Infinity; for (const v of stress) { if (v < lo) lo = v; if (v > hi) hi = v; } return [lo, hi]; };

export function ResultPanel() {
  const s = useFea(), { part, field, layers, probe, job } = s, { step } = resultOf(s);
  const range = field && surfaceRange(field.surface), limit = job?.setup.material.yield, factor = deflectionOf({ part, step });
  const past = range && limit < range[1] ? 100 * Math.max(0, limit - range[0]) / (range[1] - range[0]) : null;
  const ramp = css('speed'), gradient = past === null ? ramp : `linear-gradient(90deg, transparent ${past}%, ${OVER} ${past}%), ${ramp}`;
  const toggles = [['deflection', `Deflection ×${factor}`], ['peak', 'Peak'], ['loads', 'Loads']];
  const face = probe && part.faces.find((f) => f.id === probe.faceId);
  return (
    <div className="cfd-layers glass glass--strong fea-panel">
      <HeatLegend label="von Mises stress, MPa" gradient={gradient} lo={range?.[0]} hi={range?.[1]} mark={probe?.value} />
      <div className="fea-panel__face"><span>{face ? faceLabel(face) : <Ph n={12} />}</span><span>{probe ? stressText(probe.value) : <Ph n={6} />}</span></div>
      <div className="cfd-layers__row" role="group" aria-label="Layers">
        {toggles.map(([key, label]) => <Button key={key} size="sm" className="cfd-layers__toggle" aria-pressed={layers[key]} onClick={() => setLayers({ [key]: !layers[key] })}>{label}</Button>)}
      </div>
      <Legend small label="Stress" items={[{ kind: 'dot', color: OVER, label: `Over yield, ${stressText(limit)}` }]} />
    </div>
  );
}

