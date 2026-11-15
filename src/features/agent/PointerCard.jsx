// An agent's pointer (MCP show_user): a part of the page to look at and why, under the navbar until the user answers.
// Show me sets the page up as the agent asked (the sensitivity row, the temperature view, probes, the playback time),
// scrolls there and rings what to look at for a moment; nothing on the page moves before that click.
import { Button } from '../../components/ui/Button.jsx';
import { partAt } from '../../lib/thermal/probe.js';
import { tweakable } from '../../lib/thermal/sensitivity.js';
import { useLive } from '../../state/live.js';
import { useThermal } from '../../state/thermal.js';
import { SECTIONS } from '../thermal/ThermalPage.jsx';

// the agent's names for the sections and views, to the page's
const IDS = { temperature: 'th-field', 'warm-up': 'th-field', flow: 'th-field', sensitivity: 'th-sensitivity', 'cfd check': 'th-field' };
// the tiles to ring for each: in the results, the one the agent means
const RING = { temperature: '.field-tile', 'warm-up': '.time-tile', flow: '.op-tile', 'cfd check': '.field-tile' };
const TILES = { temperature: 'Temperature field', 'warm-up': 'Temperature vs. time', flow: 'Pressure drop vs. volume flow', 'cfd check': 'CFD view' };

export function PointerCard() {
  const p = useLive((s) => s.pointer), design = useThermal((s) => s.design);
  if (!p) return null;
  const where = TILES[p.section] || SECTIONS.find(([id]) => id === IDS[p.section])?.[1] || p.section;
  const row = p.setting && tweakable(design).find((t) => t[0] === p.setting)?.[1];
  const what = row ? `${where}, ${row}` : where;
  return (
    <div className="agent-card glass glass--strong" role="dialog" aria-label={`An agent points at ${what}`}>
      <p className="agent-card__title">An agent points at <b>{what}</b></p>
      <p className="agent-card__note">{p.note}</p>
      <div className="agent-card__actions">
        <Button size="sm" icon="close" onClick={() => useLive.setState({ pointer: null })}>Dismiss</Button>
        <Button size="sm" icon="eye" variant="primary" onClick={follow}>Show me</Button>
      </div>
    </div>
  );
}

function follow() {
  const p = useLive.getState().pointer, st = useThermal.getState(), r = st.solve.result;
  useLive.setState({ pointer: null });
  if (!p) return;
  if (p.setting) st.setSensPick(p.setting);
  if (p.slice) st.setField({ slice: { axis: p.slice.axis, at: p.slice.at ?? null } });
  if (p.show) st.setShow(p.show === 'coolant' ? 'fluid' : p.show);
  if (p.section === 'cfd check') st.setShow('cfd');
  if (r) for (const at of p.probes || []) { const src = partAt(r.mesh, at); if (src) st.addProbe(src, at); }
  if (p.time !== undefined && r?.series.t.length) st.setPb({ t: Math.min(p.time, r.series.t[r.series.t.length - 1]), playing: false });
  // once the page has drawn what was set (a new view, the probes' list): scroll there and ring the tiles to look at
  setTimeout(() => {
    const el = document.getElementById(IDS[p.section]);
    if (!el) return;
    const sel = RING[p.section] || (p.section === 'sensitivity' && p.setting ? '.sensitivity__curve' : '.tile');
    const tiles = [...el.querySelectorAll(sel)];
    window.scrollTo({ top: scrollFor(el, tiles), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    tiles.forEach((t) => { t.classList.remove('is-pointed'); void t.offsetWidth; t.classList.add('is-pointed'); });
    setTimeout(() => tiles.forEach((t) => t.classList.remove('is-pointed')), 2600);
  }, 80);
}

// Where to scroll: the section's head under the navbar, if the tiles to look at then clear the playback dock (which
// floats over the foot of the window); else, if they fit above it on their own, their foot just above it; else (taller
// than the window) the section's head.
function scrollFor(section, tiles) {
  const y = window.scrollY, margin = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
  const start = section.getBoundingClientRect().top + y - margin;
  if (!tiles.length) return Math.max(0, start);
  const rects = tiles.map((t) => t.getBoundingClientRect());
  const top = Math.min(...rects.map((r) => r.top)) + y - margin, bottom = Math.max(...rects.map((r) => r.bottom)) + y;
  const room = (document.querySelector('.dock')?.getBoundingClientRect().top ?? window.innerHeight) - 16;
  return Math.max(0, bottom - start <= room || bottom - top > room ? start : bottom - room);
}
