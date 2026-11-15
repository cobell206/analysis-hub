// A fin type seen from above, flow left to right: the picker's picture.
export function FinTypeIcon({ type }) {
  const lines = [];
  if (type === 'plate') for (let i = 0; i < 5; i++) lines.push(<rect key={i} x="4" y={5 + i * 6.5} width="40" height="2.2" rx="1" />);
  if (type === 'strip') for (let r = 0; r < 4; r++) for (let i = 0; i < 5; i++) {
    const y = 5 + i * 6.5 + (r % 2 ? 3.25 : 0);
    if (y < 34) lines.push(<rect key={`${r}-${i}`} x={4 + r * 10.2} y={y} width="8.6" height="2.2" rx="1" />);
  }
  if (type === 'pin-inline' || type === 'pin-staggered') for (let r = 0; r < 5; r++) for (let i = 0; i < 5; i++) {
    const y = 6 + i * 6.5 + (type === 'pin-staggered' && r % 2 ? 3.25 : 0);
    if (y < 35) lines.push(<circle key={`${r}-${i}`} cx={7 + r * 8.5} cy={y} r="1.9" />);
  }
  return (
    <svg className="fin-type__icon" viewBox="0 0 48 38" aria-hidden="true">
      <rect x="1" y="1" width="46" height="36" rx="4" className="fin-type__base" />
      <g className="fin-type__fins">{lines}</g>
      <path d="M2 36h10" className="fin-type__flow" />
    </svg>
  );
}
