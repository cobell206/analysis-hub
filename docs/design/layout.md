# Layout

How a page is put together. CSS paths are relative to `src/styles/`, JavaScript paths to `src/`.

## The workspace and its breakpoints

`.workspace` (`Pages.jsx`) holds the page, and is the container named `workspace`. Its width is the window's less
the navbar's rail and the open Setup drawer: in a window 1100 px or wider the drawer pushes the workspace aside
(`.workspace--open`); in a narrower one it floats over the page. Page layout answers to this container:

| Workspace width | What changes |
| --- | --- |
| under 700 px | Every tile is full width |
| 700 px | `spanMd` applies |
| 1100 px | `span` and `rows` apply |
| 1800 px | `spanXl` applies, every `SectionRow` splits, the page may grow wider |

Inside a tile, content answers to the tile's own width: every `.tile` is an inline-size container, queried without a
name (`@container (width < …)`). A window media query is only for what is fixed to the window: the navbar, the
drawer, the dock, and the phone overrides in `tokens.css`.

## Page shell

A page is `.page` (at most `--page-max` wide, `--page-pad` around; `.page--dock` leaves room for the dock) around
`<main className="page__body">`, a column with `--section-gap` between its children. Sections and section rows follow
reading order. The heat sink's first section holds the visible `h1`. Other pages start with a hidden `h1`. The navbar sits
beside the page. A calculator's inputs are in the Setup drawer (settings.md), except an unloaded beam's load buttons.

## Navbar

`Navbar` is the one way to move between pages. It is a glass rail fixed to the window's left edge, `--rail-w` wide and
as tall as the Setup drawer across from it: the mark, a link for each page in `PAGES` (one marked `local` only on this
machine's server; its icon over its name at `--fs-caption`, the page on screen marked with `aria-current`), and at its foot the account (on the hosted server only:
Account, which leads to `/profile`, or Sign in) and the theme, one button that steps through match system, light and
dark. A new page is a new entry in `PAGES` with an icon from `Icon.jsx` and a name that fits the rail on one line. The
navbar links pages only: a page's sections are not listed in it, and Setup opens from the bar at the window's top
right (Design card, below).

In a window 620 px or narrower the same parts run along the top of the page in one row, without the mark, and stay
there as the page scrolls; `--rail-w` is then zero and `--nav-h` is the height the row covers. The dock and an agent's
cards centre on the workspace, so they read `--rail-w` too.

## Design card

On the heat sink page, the first `Section` supplies the page title and `TitleRow` omits its `title`.
On the other calculators, `TitleRow` supplies a visually hidden `h1` and the navbar marks the page on screen.
The design on the page is a card, `TitleRow`: its name (`SaveName`: the project and the calculation, or a muted
Untitled), a mark while it solves (`busy`, which takes no line of its own), what acts on it (`actions`: the reset slot
from `Solved`; on the Stress page it holds an undo, "Back to your unsaved study", while an agent's link has replaced a study no save kept, then Run where there is one, then `SaveBar`, which is Sign in on the hosted page signed out), all on one
line; and under them, only while there is one, a lasting status (`status`, `TitleStatus`, read out politely: a reason
the design cannot be solved, a run's progress, a failed sign-in). The status is at most `--ctl-h` high, scrolling
inside past that, and in the bar it wraps at the width of the line above it, so it never widens the bar toward the
page's heading. The card sits in a glass bar at the window's top right with Setup, which opens and closes the drawer.
In a window 1100 px or wider, where the page makes room for the drawer, the bar slides over with the drawer to stay
beside it, and Setup shows pressed while the drawer is open. In a narrower window the drawer covers the bar while it
is on screen, sliding out included, so the card is the drawer's first then, fixed above its tab bar (settings.md),
and moves back to the bar once the drawer has gone (`cardSlotFor`, `state/settingsDrawer.js`). It moves as itself,
keeping what it is in the middle of (a question, a name being typed, a save). In a window 620 px or narrower the bar
is the row under the navbar. Progress and errors for the whole page go in `status`.

Projects and the account page have no design card: each one's name is a hidden `h1`. On Projects the organization
picker (with more than one), or Sign in, and an error head the project list; a failed sign-in shows there as the
design card shows it, giving way to the list's own error.

## Sections

`Section` (`id`, `title`, `hint`, `actions`): an `h2` with its info button, actions at the right, then its grid. The
section's id is where a link or an agent's pointer lands: it scrolls to the top of the window, clear of the navbar
where that runs along the top (`--nav-h`). On the heat sink page, the first section uses `pageTitle` to render an `h1` with
`--space-4` above the grid. At mount the page scrolls to the section named by a `#th-*` fragment, even when
startup delayed rendering. A section holds one `Bento` (`HandCalc` and `Ranking` bring their own).

## The bento grid

`Bento` is 12 columns with `--gap` both ways. Tiles in a row stretch to the tallest. A tile with no span is full width.

| Workspace | Props | Spans in use | A row is |
| --- | --- | --- | --- |
| under 700 px | none | 12 | one tile |
| 700 to 1099 px | `spanMd` | 6, 12 | 6 + 6, or 12 |
| 1100 to 1799 px | `span`, `rows` | 4, 8, 12; `rows={2}` | 8 + 4, or 12; an 8 two rows tall beside two 4s |
| 1800 px and up | `spanXl` | none | as at 1100 px, unless the tile sets `spanXl` |

Use only these. The other span classes in `layout.css` are unused, and using one is a change to the standard.

### Heat sink results

The 3D field spans eight columns and two rows beside the key numbers and Fin type, four columns each.
Pressure drop and the axial profile share the next row in a four/eight split. A transient run fills the row below.
At the middle breakpoint the field is full width, followed by two pairs of equal tiles and the full-width run.
On phones the same order stacks. The field keeps the grid cell and tile states with no visible tile or drawing
ground. Its glass legend shares the drawing's bottom edge when it clears the camera controls. On narrow tiles
and with two CFD scales it has its own row below the drawing. The flat CFD panel keeps its tile.

## Section rows

`SectionRow` puts two sections side by side from 1800 px: the one with `className="section-row__wide"` (the hand
calculation, the fin types) on the left 8 columns, the one with `"section-row__narrow"` (the optimization) on the right
4, whichever comes first in the markup. Until then they stack in the markup's order, each at the page's full width.
When split, both sections' grids stretch so they end level. On the beam page the hand calculation's and the
optimization's tiles have fixed heights (`pages/beam.css:55-61`); their lines and rows scroll inside.

## Stack

`Stack` (`span`, `spanMd`, `spanXl`) is one grid cell holding tiles in a column, `--gap` apart: the side column beside
an 8. The page's stylesheet may let the last tile grow to the row's height (`flex-grow: 1`).

## Tile heights and fills

- A tile is as tall as its row. Content meant to take the spare height grows into it: a `Chart` or `ChartStack` with
  `fill`, or a drawing whose SVG is out of flow so the box sets its size (`.chart--fill`, `.section-stress__view`).
- A height that numbers could change is reserved: a fixed block size with scrolling inside (`#beam-optimization`,
  `#beam-equations`), a minimum height in `lh` for text that may wrap (`#beam-results`, `.key-numbers`), or
  `Table reservedRows`. The reservation sits in the page's stylesheet with a comment that says what it reserves
  (`pages/beam.css:54`).
- `Tile flush` drops the padding for a table or drawing that runs to the tile's edges; its head keeps `--tile-pad`.

## The frame rule

The route, the workspace width and the design decide which sections, tiles, controls, chart frames and table heads
exist. Results only fill them.

1. Render every section, tile, tile head, control, chart and table head from the first paint. The design may change
   the frame (a pinned joint has no torque tile; a transient load adds the time tile and the dock; a bolt pattern adds
   its tile). Results, errors and progress may not.
2. A value not there yet is `Ph`, as wide as the number it stands for (`n` digits). `Stat` and `KeyValues` put one in
   for a missing value.
3. A `Chart` with no samples draws its axes and titles in the same box. `HandCalc` keeps its formulas and `Ranking` its
   controls and headings under `state="empty"`.
4. A tile's `state` says why its values are missing or old (states-motion-text.md); its content stays where it is.
5. `Solved` keeps the last solved design's content, dimmed and inert, while an edit cannot be solved. The design
   card is outside the page, so its status line coming and going moves nothing on the page.
6. Whatever appears over the frame (a hover readout, the busy pill, the save error) is positioned over it, so it covers
   and never pushes.

## Known deviations

Frame:
- `features/joint/JointPage.jsx:113`: the cautions appear above the Checks table only when a result has flags.
- `features/joint/JointPage.jsx:51`: the safety factor's bar and its ends are left out when a result has no load.
- `features/thermal/ThermalOptimize.jsx:107-111`, `components/calc/Ranking.jsx:57`: the outcome, its notes and the
  ranking table appear in flow after a run.
- `features/thermal/CfdCheck.jsx:68`: a failure line appears above the run button.
- `features/cfd/CfdPage.jsx:44`: the Runs section exists only while a saved calculation is open.
  Whether the open calculation counts as the design is not settled.
- `features/projects/ProjectsPage.jsx:146`: the Deleted section exists only when something has been deleted.
- `features/projects/ProjectsPage.jsx:194-197`: an error, or a failed sign-in, adds a head to the project list, or
  grows it, when it appears.

Layout:
- `features/cfd/CfdPage.jsx:98`, `pages/cfd.css:10-17`: the CFD side column is built by hand, not with `Stack`; so
  are the beam's and the fasteners' (`features/beam/BeamPage.jsx:132`, `features/joint/JointPage.jsx:181`,
  `pages/beam.css:18-24`, `pages/joint.css:24-27`).
- `features/cfd/CfdPage.jsx:47`, `features/projects/ProjectsPage.jsx:150`: a tile straight in a section, with no `Bento`.
- `pages/thermal.css:124`: a window media query lays out a tile's content. `pages/joint.css:52`: a workspace query at
  900 px, which is not a breakpoint.
- `layout.css:204`: the wide page width is set here, not in `tokens.css`.
- `pages/settings-drawer.css:10`, `:112`, `:113`, `pages/agent.css:9`, `layout.css:52`: the drawer's width is repeated
  as a raw value; `--drawer-w` is read but never set.
