// The result layers' controls and editable colour scales sit together over the view.
import { useState } from 'react';
import { Icon } from '../../../components/ui/Icon.jsx';
import { Segmented } from '../../../components/ui/Segmented.jsx';
import { css, FIELDS } from '../../../lib/view3d/colormap.js';
import { setLayers, usePart } from '../../../state/part.js';
import { editedRange, FIELD_DECIMALS, legendFields, legendTicks, rangeEndText } from './format.js';

const sectionFields = [['T', 'T', 'Air temperature'], ['speed', FIELDS.speed.label, FIELDS.speed.label], ['p', 'p', FIELDS.p.label]].map(([value, label, name]) => ({
  value, label, ariaLabel: name, title: name,
}));
const dragSectionFields = ['speed', 'p'].map((value) => ({ value, label: FIELDS[value].label }));
const sectionAxes = [...'xyz'].map((value) => ({ value, label: value }));
const layerButtons = [
  ['surface', 'Surface', <Icon name="viewIso" />],
  ['section', 'Section', (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.8 8 8 4.5 14.2 8 8 11.5Z M8 2.1v2.4m0 7v2.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )],
  ['streamlines', 'Streamlines', (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 4.2h5c2.1 0 2.9-1.7 5-1.7h2M2 8h12M2 11.8h5c2.1 0 2.9 1.7 5 1.7h2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )],
];
const heatLayerButtons = [...layerButtons, ['hotspot', 'Hottest point', <Icon name="probe" />]];
const dragView = (s) => s.job?.setup?.physics === 'drag';

export function LayerToggles() {
  const available = usePart((s) => !!s.view?.json);
  const layers = usePart((s) => s.layers);
  const drag = usePart(dragView);
  if (!available) return null;
  return (
    <div className="cfd-layer-toggles glass glass--strong">
      {layers.section && (
        <div className="cfd-layer-toggles__section">
          <Segmented className="cfd-result-seg" label="Section field" options={drag ? dragSectionFields : sectionFields}
            value={drag && layers.sectionField !== 'p' ? 'speed' : layers.sectionField}
            onChange={(sectionField) => setLayers({ sectionField })} />
          <Segmented className="cfd-result-seg" label="Section axis" options={sectionAxes} value={layers.sectionAxis}
            onChange={(sectionAxis) => setLayers({ sectionAxis })} />
        </div>
      )}
      <div className="cfd-layer-toggles__buttons" role="group" aria-label="Layers">
        {(drag ? layerButtons : heatLayerButtons).map(([key, label, icon]) => (
          <button key={key} type="button" className="btn btn--sm btn--icon" aria-label={label} title={label}
            aria-pressed={!!layers[key]} onClick={() => setLayers({ [key]: !layers[key] })}>
            {icon}
          </button>
        ))}
      </div>
    </div>
  );
}

function RangeEnd({ field, index, range, clamped, onEdit, onReset }) {
  const [draft, setDraft] = useState(null);
  const { label, unit } = FIELDS[field];
  const editorLabel = `${label} ${index === 0 ? 'minimum' : 'maximum'}${unit ? ` (${unit})` : ''}`;
  const next = draft === null ? null : editedRange(range, index, draft);
  return (
    <input className={`cfd-legend__end cfd-legend__end--${index === 0 ? 'min' : 'max'}`}
      type="text" inputMode="decimal" spellCheck={false} enterKeyHint="done"
      aria-label={clamped ? `${editorLabel}, clamped` : editorLabel} title={editorLabel}
      aria-invalid={draft !== null && !next ? true : undefined}
      value={draft ?? rangeEndText(range[index], range[1] - range[0], FIELD_DECIMALS[field])}
      onFocus={(event) => event.currentTarget.select()}
      onClick={(event) => { if (draft === null) event.currentTarget.select(); }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (next && next[index] !== range[index]) onEdit(next); setDraft(null); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); setDraft(null); }
        if (event.key === 'Enter' && (draft === null || next)) { event.preventDefault(); event.currentTarget.blur(); }
      }}
      onDoubleClick={() => { setDraft(null); onReset(); }}
    />
  );
}

function FieldScale({ field, data, range = data }) {
  const { map, label, unit } = FIELDS[field];
  const [lo, hi] = range;
  const minClamped = lo > data[0], maxClamped = hi < data[1];
  const edit = (next) => setLayers({ ranges: { [field]: next } });
  return (
    <div className="cfd-legend__scale" role="group" aria-label={label}>
      <span className="cfd-legend__name">{label}{unit && ` ${unit}`}</span>
      <div className="cfd-legend__ramp">
        <div className="cfd-legend__ends">
          <RangeEnd field={field} index={0} range={range} clamped={minClamped} onEdit={edit} onReset={() => edit(null)} />
          <RangeEnd field={field} index={1} range={range} clamped={maxClamped} onEdit={edit} onReset={() => edit(null)} />
        </div>
        <div className="cfd-legend__bar" style={{ background: css(map, range) }}>
          {minClamped && <span className="cfd-legend__clamp cfd-legend__clamp--min" aria-hidden="true" />}
          {maxClamped && <span className="cfd-legend__clamp cfd-legend__clamp--max" aria-hidden="true" />}
          {legendTicks(lo, hi).map((tick) => (
            <span className="cfd-legend__tick" key={tick} style={{ left: `${100 * (tick - lo) / (hi - lo)}%` }}>
              {String(tick).replaceAll('-', '−')}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function LegendBar() {
  const defaults = usePart((s) => s.view?.ranges);
  const layers = usePart((s) => s.layers);
  const drag = usePart(dragView);
  const scales = defaults ? legendFields(layers, drag).filter((field) => defaults[field]?.every(Number.isFinite)) : [];
  if (!scales.length) return null;
  return (
    <div className="cfd-legend glass glass--strong">
      {scales.map((field) => <FieldScale key={field} field={field} data={defaults[field]} range={layers.ranges[field] ?? undefined} />)}
    </div>
  );
}
