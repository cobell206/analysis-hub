# States, motion and text

CSS paths are relative to `src/styles/`, JavaScript paths to `src/`.

## Tile states

A `Tile`'s `state` says why its numbers are missing or old. The tile, its head and its content stay where they are in
every state; only the values and the dimming change.

| State | When | What it looks like |
| --- | --- | --- |
| none | The numbers are this design's | As drawn |
| `loading` | No numbers yet, and they are on their way (a first solve, a run being read) | `Ph` turns into a pulsing bar; `aria-busy` |
| `empty` | No numbers, and none on their way (never solved, a beam with no load, no run) | `Ph` stays a dash |
| `stale` | Old numbers on screen while new ones are worked out | Dimmed to `--stale-opacity` under an "Updating" pill; `aria-busy` |
| `held` | Old numbers kept because the design on hand cannot be solved; nothing is being worked out | Dimmed, no pill |

Pass `state` (`busy` is its old name for `stale`). It comes from the worker's replies on the heat sink page
(`features/thermal/ThermalPage.jsx:61-62`) and the run on CFD (`state/part.js:78`). On the beam and fasteners pages a
tile inside `Solved` takes only `empty` from it: the `.solved` wrapper already dims the held case and makes it `inert`,
and `Solved` calls that case `stale` (below), so passing it through would add the "Updating" pill to a design nothing
is solving.

## Solved

`Solved` (`components/layout/Solved.jsx`) wraps a calculator that solves as it renders (beam, fasteners) and keeps the
last design that solved, with its result.

- The design solves: the body draws it, with no state.
- An edit cannot be solved: the design card's status shows a crit mark and the reason, the reset slot offers to go back
  to the last design that solved, and the body keeps that design's content, dimmed and `inert`: the `held` case, which
  `Solved` names `stale`.
- Nothing has solved yet (a stored design that cannot be solved): the body draws the current design's empty frame as
  `empty`, and the reset slot offers the defaults.

`title` is a function given the slots (`className`, `status`, `reset`) to pass on to `TitleRow`; `children` is a
function given `{ design, result, state }`.

## Motion

| Duration | Easing | For |
| --- | --- | --- |
| 150 ms | the default | A change in place: hover, focus, a toggle, dimming |
| 180 ms | `ease-out` in, `ease-in` out | Something entering or leaving: the Setup drawer, and the bar that slides beside it |

- Busy states wait 250 ms before they show (the dimming, the pill, the pulse), so a quick update does not flicker.
- Two loops, and no others: the spinner (`.icon-spin`, 0.9 s linear) and the placeholder's pulse (1.2 s, ease-in-out).
- The heat sink's flow lines drift only while its run plays, on the frames the playback draws anyway; at rest nothing is
  drawn.
- A transition names its properties; never `transition: all`.
- There are no duration tokens; until there are, use exactly these values. JavaScript that waits for an animation
  names its constant beside it (`hooks/useDrawer.js:9` waits for `pages/settings-drawer.css:120`).

## Reduced motion

Every animation has a `prefers-reduced-motion: reduce` branch that drops it and shows the end state at once, as tile
dimming (`layout.css:215`), the spinner (`components/button.css:29`), the placeholder pulse
(`components/display.css:37`), the drawer (`pages/settings-drawer.css:122`) and the bar beside it (`layout.css:54`)
do. In JavaScript the 3D views drop damping and camera moves (`lib/view3d/index.js:43`, `:191`,
`lib/joint3d/viewport.js:108`, `:157`) and hold the flow lines still (`lib/sink3d/view.js`), and a pointer scrolls without smoothing (`features/agent/PointerCard.jsx:51`).

## The page swap

A page link swaps the page without a reload (`lib/route.js`): the new page replaces the old at once, scrolled to the
top, beside the navbar, which keeps its place.

## Interface text

- Visible text is a number, a button or a short label. A sentence goes behind an info button: `InfoTip`, or the
  `hint` on a `Section`, `Tile`, `Figure` or `SettingGroup`. Cautions are `StatusNote`s inside that tip,
  as the beam's factor of safety has them (`features/beam/BeamPage.jsx:69`).
- Sentence case throughout. Section and group titles are engineering terms; one job has one name on every page.
- A button says what it does: "Run CFD check", "Use", "Add load", "Discard edits".
- Progress is a word and an ellipsis ("Solving…", "Loading CAD…"); a busy tile says "Updating".
- A number and its unit have a space between them ("12.4 kN", "45 °C"), except a percentage ("45%").
- No placeholder hints. An accessible name (`aria-label`, an `IconButton`'s `label`) may be a phrase.

| Right | Wrong |
| --- | --- |
| "Factor of safety", "Peak source temperature" (stat labels) | "Click the sink to place a probe. Esc stops." (`features/thermal/Probes.jsx:33`) |
| "Bolt and clamp force" (a tile title) | "Where the torque goes" (`features/joint/JointPage.jsx:77`): a phrase, not a term |
| "Support conditions", "Cross-section" (group titles) | "Tighten to" (`features/joint/JointSettings.jsx:194`) |
| "Meshing", "Solving" (a run's progress in the design card) | "Pick a setting to change." (`features/thermal/ThermalOptimize.jsx:105`) |
| The page's explanation behind its first section's info button (`features/beam/BeamPage.jsx:25`) | `placeholder="New project"` (`features/projects/ProjectsPage.jsx:43`) |

## Known deviations

- Off the two durations: 120 ms (`components/button.css:8`, `components/fields.css:14`), 200 ms (`layout.css:210`,
  `:211`), 400 ms (`pages/thermal.css:137`), 2.6 s (`pages/agent.css:22`, its timer in
  `features/agent/PointerCard.jsx:53`).
- No reduced-motion branch: `components/fields.css:81` (switch knob), `pages/thermal.css:137` (progress bar),
  `pages/agent.css:22` (the pointer's ring). `pages/projects.css:7` drops the stale dimming's delay on one page.
- Sentences always on screen: `features/thermal/ThermalOptimize.jsx:109-111`; `features/thermal/CfdCheck.jsx:57`,
  `:68`; `features/thermal/Sensitivity.jsx:58`, `:65`; the joint's cautions over its checks
  (`features/joint/JointPage.jsx:113`); cautions in the drawer (`features/beam/BeamSettings.jsx:16`,
  `features/joint/JointSettings.jsx:21`, `features/thermal/ThermalSettings.jsx:48`); an agent's note
  (`features/agent/PointerCard.jsx:26`, `features/agent/ProposalBanner.jsx:18`); a solver's error in the design card
  (`components/layout/Solved.jsx:17`, `features/thermal/ThermalPage.jsx:52`), at the head of the project list
  (`features/projects/ProjectsPage.jsx:195`) and over the CFD view (`features/cfd/CfdPage.jsx:88`).
- One job, two names: the hand calculation section is "Hand calculation" on the beam (`features/beam/BeamPage.jsx:142`)
  and "Equations" on fasteners (`features/joint/JointPage.jsx:200`); the first section is "Analysis" on the beam,
  "Heat sink" on the thermal page and "Results" on Fasteners; the material setting is "Alloy" on the heat sink (`features/thermal/ThermalSettings.jsx:59`),
  "Grade" on the beam (`features/beam/BeamSettings.jsx:59`) and "Material" on fasteners
  (`features/joint/JointSettings.jsx:53`); the result is "Factor of safety" on the beam (`features/beam/BeamPage.jsx:79`)
  and "Safety factor" on fasteners (`features/joint/JointPage.jsx:49`).
- A space before a percentage: `features/joint/JointPage.jsx:38`, `:40`, `:78`, `:82`;
  `features/joint/JointSettings.jsx:31`; `features/joint/JointEquations.jsx:63`; `features/joint/JointOptimize.jsx:24`;
  `features/thermal/ThermalOptimize.jsx:109`.
- One state, two names: `Solved` calls the held case `stale` (`components/layout/Solved.jsx:13`), where the heat sink
  page and the table above call it `held` (`features/thermal/ThermalPage.jsx:61`).
