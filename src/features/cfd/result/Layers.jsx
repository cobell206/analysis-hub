// One panel over the view: the colour scales of the layers on show, each with editable ends and the value under the
// pointer marked on it, then the section's field and axis, then the layer toggles, which never move.
import { useState } from 'react';
import { IconButton } from '../../../components/ui/Button.jsx';
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { clamp } from '../../../lib/format.js';
import { css, FIELDS } from '../../../lib/view3d/colormap.js';
import { setLayers, usePart } from '../../../state/part.js';
import { editedRange, FIELD_DECIMALS, legendFields, legendTicks, numberText, rangeEndText } from './format.js';

// A section's field is named as its scale is.
const sectionFields = ['T', 'speed', 'p'].map((value) => ({ value, label: FIELDS[value === 'T' ? 'air' : value].label }));
const dragSectionFields = ['speed', 'p'].map((value) => ({ value, label: FIELDS[value].label }));
const sectionAxes = [...'xyz'].map((value) => ({ value, label: value }));
const layerButtons = [['surface', 'Surface'], ['section', 'Section'], ['streamlines', 'Streamlines']];
const heatLayerButtons = [...layerButtons, ['hotspot', 'Hottest point']];
const NAMES = { cp: <>C<sub>p</sub></> };
const dragView = (s) => s.job?.setup?.physics === 'drag';

function RangeEnd({ field, index, range, edited, clamped, onEdit }) {
  const [draft, setDraft] = useState(null);
  const { label, unit } = FIELDS[field];
  const editorLabel = `${label} ${index === 0 ? 'minimum' : 'maximum'}${unit ? ` (${unit})` : ''}`;
  const next = draft === null ? null : editedRange(range, index, draft);
  return (
    <input className={`cfd-legend__end cfd-legend__end--${index === 0 ? 'min' : 'max'}${edited ? ' is-edited' : ''}`}
      type="text" inputMode="decimal" spellCheck={false} enterKeyHint="done"
      aria-label={clamped ? `${editorLabel}, clamped` : editorLabel} title={editorLabel}
      aria-invalid={draft !== null && !next ? true : undefined}
      value={draft ?? rangeEndText(range[index], range[1] - range[0], FIELD_DECIMALS[field])}
      onFocus={(event) => event.currentTarget.select()}
      onClick={(event) => { if (draft === null) event.currentTarget.select(); }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (next && next[index] !== range[index]) onEdit(next); setDraft(null); }}
      onKeyDown={(event) => {
        // (Escape ends the edit only: it must not also reach the Settings drawer, which closes on it)
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null); }
        if (event.key === 'Enter' && (draft === null || next)) { event.preventDefault(); event.currentTarget.blur(); }
      }}
    />
  );
}

// The value under the pointer, on the scale of its field: a mark on the bar and the number over it, kept clear of the
// scale's ends.
function ProbeMark({ field, range: [lo, hi] }) {
  const value = usePart((s) => s.probe?.field === field ? s.probe.value : null);
  if (!Number.isFinite(value) || !(hi > lo)) return null;
  const at = clamp((value - lo) / (hi - lo), 0, 1);
  return <>
    <span className="cfd-legend__mark" style={{ left: `${100 * at}%` }} />
    <output className="cfd-legend__probe" style={{ left: `${100 * clamp(at, 0.24, 0.76)}%` }}>{numberText(value, FIELD_DECIMALS[field])}</output>
  </>;
}

function FieldScale({ field, data, range = data }) {
  const { map, label, unit } = FIELDS[field];
  const [lo, hi] = range;
  const minClamped = lo > data[0], maxClamped = hi < data[1];
  const edit = (next) => setLayers({ ranges: { [field]: next } });
  return (
    <div className="cfd-legend__scale" role="group" aria-label={label}>
      <span className="cfd-legend__name">
        <span>{NAMES[field] ?? label}{unit && ` ${unit}`}</span>
        {range !== data && <IconButton size="sm" icon="reset" label={`Reset ${label} range`} className="cfd-legend__reset" onClick={() => edit(null)} />}
      </span>
      <div className="cfd-legend__ramp">
        <div className="cfd-legend__ends">
          <RangeEnd field={field} index={0} range={range} edited={lo !== data[0]} clamped={minClamped} onEdit={edit} />
          <RangeEnd field={field} index={1} range={range} edited={hi !== data[1]} clamped={maxClamped} onEdit={edit} />
        </div>
        <div className="cfd-legend__bar" style={{ background: css(map, range) }}>
          {minClamped && <span className="cfd-legend__clamp cfd-legend__clamp--min" aria-hidden="true" />}
          {maxClamped && <span className="cfd-legend__clamp cfd-legend__clamp--max" aria-hidden="true" />}
          {legendTicks(lo, hi).map((tick) => (
            <span className="cfd-legend__tick" key={tick} style={{ left: `${100 * (tick - lo) / (hi - lo)}%` }}>
              {String(tick).replaceAll('-', '−')}
            </span>
          ))}
          <ProbeMark field={field} range={range} />
        </div>
      </div>
    </div>
  );
}

export function LayerPanel() {
  const defaults = usePart((s) => s.view?.ranges);
  const available = usePart((s) => !!s.view?.json);
  const layers = usePart((s) => s.layers);
  const drag = usePart(dragView);
  if (!available) return null;
  const scales = defaults ? legendFields(layers, drag).filter((field) => defaults[field]?.every(Number.isFinite)) : [];
  return (
    <div className="cfd-layers glass glass--strong">
      {scales.length > 0 && <div className="cfd-legend">
        {scales.map((field) => <FieldScale key={field} field={field} data={defaults[field]} range={layers.ranges[field] ?? undefined} />)}
      </div>}
      {layers.section && (
        <div className="cfd-layers__row">
          <Segmented className="cfd-result-seg" label="Section field" options={drag ? dragSectionFields : sectionFields}
            value={drag && layers.sectionField !== 'p' ? 'speed' : layers.sectionField}
            onChange={(sectionField) => setLayers({ sectionField })} />
          <Segmented className="cfd-result-seg" label="Section axis" options={sectionAxes} value={layers.sectionAxis}
            onChange={(sectionAxis) => setLayers({ sectionAxis })} />
        </div>
      )}
      <div className="cfd-layers__row" role="group" aria-label="Layers">
        {(drag ? layerButtons : heatLayerButtons).map(([key, label]) => (
          <button key={key} type="button" className="btn btn--sm cfd-layers__toggle"
            aria-pressed={!!layers[key]} onClick={() => setLayers({ [key]: !layers[key] })}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
