const PATHS = {
  play: <path d="M5 3.2v9.6l7.6-4.8z" fill="currentColor" />,
  pause: <path d="M4.3 3.2h2.6v9.6H4.3zM9.1 3.2h2.6v9.6H9.1z" fill="currentColor" />,
  reset: (
    <>
      <path d="M3.3 8.6A4.8 4.8 0 1 0 4.8 4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M4.9 1.9v2.7H2.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M3.5 12.5l1.1-1.1M11.4 4.6l1.1-1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  moon: <path d="M13 9.6A5.4 5.4 0 0 1 6.4 3a5.4 5.4 0 1 0 6.6 6.6z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />,
  auto: (
    <>
      <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 2.4a5.6 5.6 0 0 1 0 11.2z" fill="currentColor" />
    </>
  ),
  chevronLeft: <path d="M9.8 3.6L5.4 8l4.4 4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  chevronRight: <path d="M6.2 3.6L10.6 8l-4.4 4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  plus: <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  minus: <path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  undo: <path d="M5.5 3.5L2.5 6.5l3 3M2.8 6.5h6.7a3.5 3.5 0 0 1 0 7H7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  redo: <path d="M10.5 3.5l3 3-3 3M13.2 6.5H6.5a3.5 3.5 0 0 0 0 7H9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  settings: (
    <>
      <path d="M13.27 6.82L14.92 6.95L14.92 9.05L13.27 9.18L12.56 10.89L13.63 12.15L12.15 13.63L10.89 12.56L9.18 13.27L9.05 14.92L6.95 14.92L6.82 13.27L5.11 12.56L3.85 13.63L2.37 12.15L3.44 10.89L2.73 9.18L1.08 9.05L1.08 6.95L2.73 6.82L3.44 5.11L2.37 3.85L3.85 2.37L5.11 3.44L6.82 2.73L6.95 1.08L9.05 1.08L9.18 2.73L10.89 3.44L12.15 2.37L13.63 3.85L12.56 5.11Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </>
  ),
  fit: <path d="M2.8 6V2.8H6M10 2.8h3.2V6M13.2 10v3.2H10M6 13.2H2.8V10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  download: <path d="M8 2.6v7.4M4.9 7.1L8 10.2l3.1-3.1M3 13.3h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  upload: <path d="M8 10.2V2.8M4.9 5.9L8 2.8l3.1 3.1M3 13.3h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  trash: <path d="M2.8 4.6h10.4M6.3 4.6V3h3.4v1.6M4.2 4.6l.6 8.5h6.4l.6-8.5M6.7 7.3v3.3M9.3 7.3v3.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />,
  edit: <path d="M3 13l.7-3 7.2-7.2 2.3 2.3L6 12.3zM9.5 4.2l2.3 2.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />,
  check: <path d="M3.4 8.4l3 3 6.2-6.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  // an exclamation mark: a status badge's caution
  alert: <path d="M8 3.4v5.4M8 12.1v.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  // a lowercase i: the info button's mark
  info: <path d="M8 7.2v5M8 3.9v.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  // three quarters of a ring: turns while something runs (.icon-spin, button.css)
  spinner: <path d="M8 2.4A5.6 5.6 0 1 1 2.4 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  // this design (solid) with another drawn behind it (dashed)
  compare: (
    <>
      <rect x="5.6" y="5.6" width="8" height="8" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3.3 10.2a1.8 1.8 0 0 1-.9-1.6V4.2a1.8 1.8 0 0 1 1.8-1.8h4.4a1.8 1.8 0 0 1 1.6.9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="0.1 2.6" />
    </>
  ),
  // a crosshair: place a probe
  probe: (
    <>
      <circle cx="8" cy="8" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  // a mark up and a mark down: the hottest and coolest points
  extremes: <path d="M8 2.3l3.3 4.3H4.7zM8 13.7l-3.3-4.3h6.6z" fill="currentColor" />,
  // an eye: go and look (an agent's pointer)
  eye: (
    <>
      <path d="M1.6 8s2.4-4.4 6.4-4.4S14.4 8 14.4 8s-2.4 4.4-6.4 4.4S1.6 8 1.6 8z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </>
  ),
  // a head and shoulders: the user's account (sign in, sign out)
  user: (
    <>
      <circle cx="8" cy="5.4" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2.8 13.8a5.2 5.2 0 0 1 10.4 0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  // raise a setting, lower it
  arrowUp: <path d="M8 13V3.4M4.4 6.9L8 3.3l3.6 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  arrowDown: <path d="M8 3v9.6M4.4 9.1L8 12.7l3.6-3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  // the pages in the navbar (lib/route.js PAGES) and the Setup drawer's tabs (SettingsDrawer TABS). Projects: a folder
  folder: <path d="M1.8 4.2h4.3l1.3 1.6h6.8v7H1.8z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />,
  // the heat sink, side on: a base and four fins
  heatsink: <path d="M2.2 10.5h11.6v2.7H2.2zM3 10.5V3M6.3 10.5V3M9.7 10.5V3M13 10.5V3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />,
  // a heat source: its square footprint, with heat rising off it
  heatSource: <path d="M1.8 9.8h9.8l2.6 3.8H4.4zM4.5 7.4c-1.4-1.7 1.6-2.4 .3-4.4M8 7.4c-1.4-1.7 1.6-2.4 .3-4.4M11.5 7.4c-1.4-1.7 1.6-2.4 .3-4.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />,
  // CFD, and the coolant: two wavy arrows
  flow: <path d="M1.6 5.6C3.2 5.6 3.4 3.4 5 3.4S6.8 5.6 8.4 5.6 10.2 3.4 11.8 3.4H14M12.3 1.7l1.7 1.7-1.7 1.7M1.6 12.6c1.6 0 1.8-2.2 3.4-2.2s1.8 2.2 3.4 2.2 1.8-2.2 3.4-2.2H14M12.3 8.7l1.7 1.7-1.7 1.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />,
  // stress: a pulled plate, its lines crowding past a hole
  stress: (
    <>
      <path d="M1.4 3.2h13.2M1.4 12.8h13.2M1.4 5.6c3 0 3.6-.8 6.6-.8s3.6.8 6.6.8M1.4 10.4c3 0 3.6.8 6.6.8s3.6-.8 6.6-.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="8" cy="8" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </>
  ),
  // a held face: a bar on the ground's hatching
  support: <path d="M1.8 6.2h12.4M4.4 6.4 1.9 10.6M8 6.4l-2.5 4.2M11.6 6.4 9.1 10.6M14.2 7.9l-1.6 2.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />,
  // the solver: a 3 x 3 mesh
  grid: <path d="M2 2h12v12H2zM6 2v12m4-12v12M2 6h12M2 10h12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />,
  // a beam: a bar on a pin and a roller, over the ground
  beam: (
    <>
      <path d="M1.5 4.2h13M4.3 5 6.8 10.2H1.8zM1 12.4h14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11.6" cy="7.6" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </>
  ),
  // loads: a force's arrow down onto a line (its head filled and touching, so it is not download's)
  load: (
    <>
      <path d="M8 2v5.6M1.8 12.4h12.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M5.2 7.4h5.6L8 11.2z" fill="currentColor" stroke="currentColor" strokeLinejoin="round" />
    </>
  ),
  // fasteners, and a joint: a hex-head bolt through two plates
  bolt: <path d="M4.2 3.5 6 1.7h4l1.8 1.8L10 5.3H6zM6.4 5.3v9h3.2v-9M6.4 5.3H1.8v6.6h4.6M1.8 8.6h4.6M9.6 5.3h4.6v6.6H9.6M9.6 8.6h4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />,
  // tightening: an open-end spanner
  wrench: <path d="M13.7 5.2a3.4 3.4 0 0 1-4.4 4.3l-4.6 4.6a1.6 1.6 0 0 1-2.3-2.3L7 7.2a3.4 3.4 0 0 1 4.3-4.4L9.5 4.6l.4 1.9 1.9.4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />,
  // the camera's views: a cube, and the face the view looks at filled (front: the inlet's, on the left as the iso
  // view has it; side: the right; top)
  viewIso: <Cube />,
  viewFront: <Cube face="M2.6 5.1L8 8.2v5.9l-5.4-3.1z" />,
  viewSide: <Cube face="M8 8.2l5.4-3.1V11L8 14.1z" />,
  viewTop: <Cube face="M8 2l5.4 3.1L8 8.2 2.6 5.1z" />,
};

function Cube({ face }) {
  return (
    <>
      {face && <path d={face} fill="currentColor" opacity=".7" />}
      <path d="M8 2l5.4 3.1V11L8 14.1 2.6 11V5.1zM2.6 5.1L8 8.2l5.4-3.1M8 8.2v5.9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </>
  );
}

export function Icon({ name, className }) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true">{PATHS[name]}</svg>;
}
