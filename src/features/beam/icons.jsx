// The pictures beside the beam's choices (the Settings pickers): a section's shape, drawn by the same outline the
// stress view uses at typical proportions, and a way of holding the beam, drawn as the diagram draws it.
import { sectionOutline } from '../../engine/beam/section.js';
import { supportsOf } from '../../lib/beam/design.js';

// each shape at proportions that read at 22 px (mm, as a section's sizes)
const TYPICAL = {
  rect: { b: 13, h: 22 },
  round: { d: 22 },
  tube: { d: 22, t: 3.5 },
  box: { b: 15, h: 22, t: 3 },
  ibeam: { b: 16, h: 22, tf: 3.2, tw: 3 },
  channel: { b: 12, h: 22, tf: 3.2, tw: 3 },
  tee: { b: 19, h: 20, tf: 3.5, tw: 3.5 },
};

export function SectionIcon({ shape }) {
  const { d, w, h } = sectionOutline({ shape, ...TYPICAL[shape] });
  // (the outline's y runs up from the bottom; the picture's runs down)
  return <svg viewBox={`${-w / 2} 0 ${w} ${h}`} width="22" height="22"><path d={d} transform={`translate(0 ${h}) scale(1 -1)`} fill="currentColor" fillRule="evenodd" /></svg>;
}

// a beam of unit length with its supports: a pin is a triangle on the ground, a fixed end a wall
export function SupportIcon({ support }) {
  const X = (x) => 7 + x * 30, top = 7, bottom = 10;
  return (
    <svg viewBox="0 0 44 22" width="44" height="22" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <rect x={X(0)} y={top} width={30} height={bottom - top} rx="1" fill="currentColor" stroke="none" />
      {supportsOf({ support, L: 1, a: 0.22, b: 0.78 }).map((s, i) => {
        const x = X(s.x);
        if (s.kind === 'fixed') {
          const out = s.x > 0.5 ? 1 : -1;
          return <g key={i}>
            <line x1={x} x2={x} y1="2" y2="16" />
            {[5, 9, 13, 17].map((y) => <line key={y} x1={x} x2={x + out * 4} y1={y} y2={y - 4} strokeWidth="0.9" />)}
          </g>;
        }
        return <g key={i}>
          <path d={`M${x} ${bottom}l-4 6.5h8z`} />
          <line x1={x - 6} x2={x + 6} y1="19" y2="19" />
        </g>;
      })}
    </svg>
  );
}
