# Foundations

Which token does which job. Values live in `src/styles/tokens.css`; a rule here names the token, never its value. CSS
paths are relative to `src/styles/`, JavaScript paths to `src/`.

## Spacing

`--space-N` is N × 2 px. One step per job:

| Job | Token | Where it is set |
| --- | --- | --- |
| Page padding | `--page-pad`; `--space-14` below the last section | `.page` |
| The title row: between its parts; to the first section | `--space-4`; `--space-6` | `.title-row` |
| Between sections | `--section-gap` (read as `--page-gap`) | `.page__body`, `.section-row`, `.solved` |
| Section title to its grid | `--space-7` | `.section` |
| Between tiles, both ways | `--gap` | `.bento`, `.stack`, split section rows |
| Tile padding | `--tile-pad` | `.tile`; a flush tile's head and its table's outer cells |
| Tile head: title to actions | `--space-6` (`--space-4` between wrapped lines) | `.tile__head` |
| Blocks in a tile | stacked `--space-6`; side by side `--space-8` | `.tile`; `.key-numbers` columns, `.pattern`, `.cfd-visuals` |
| A card nested in a tile or the drawer | padding `--space-6`, blocks `--space-5` apart | `.card`, `.agent-card` |
| Rows of a table or list | `--space-3`; a table cell's sides `--space-4` | `.table`, `.calc__line` |
| A label and its control or scale | above `--space-2`; beside `--space-6` | `Field`, `HeatLegend`; `.field--row` |
| Between controls in a group | `--space-4` | `.tile__actions`, `.title-row__actions`, `.figure__actions` |
| Segments of one control; the navbar's links | `--space-1` | `.seg`, `.navbar__pages` |
| A mark beside its text (icon, status mark, swatch, legend key) | `--space-3` | `.legend__item`, `.stat__label`, `.status` |
| A title to its info button | page, section `--space-5`; tile, group, drawer `--space-4`; caption, stat label `--space-3` | `.title-row__title`, `.section__title`, `.tile__title`, `.stat__label` |
| Inside a control | the control's own stylesheet; nothing else changes it | `button.css`, `fields.css`, `segmented.css` |
| Overlay on a drawing or tile (readout, panel, alert, busy pill) | inset `--space-4`; padding `--space-3` × `--space-5`, a pill's `--space-3` × `--space-6` | `--cfd-inset`, `.viewport__read`, `.cfd-layers`, `.tile__busy-pill` |
| Tag or chip padding | 1 px × `--space-4` | `.ranking__tag`, `.chart__chip` |
| Floating bars from the window's edge | top `--space-5`, side `--space-6`, bottom `--space-8` | `.navbar`, `.settings-drawer`, `.dock` |

## Type

| Job | Token |
| --- | --- |
| Page title (`h1`, in the title row) | `--fs-h1` |
| Section title (`h2`) | `--fs-h2` |
| The drawer's title | `--fs-heading` |
| Setting group title, a readout's value over a drawing | `--fs-title` |
| Tile title (`h3`), body text, card names | `--fs-body` |
| Tables, popover text | `--fs-text` |
| Controls (buttons, inputs, selects, segments, switches), row labels, legends, compact tables, `h4` | `--fs-ui` |
| Field labels, table headers, units, small buttons, stat labels and detail lines, drawing labels, chart chips | `--fs-small` |
| Chart ticks and axis titles, tags, deltas under a value, the navbar's labels | `--fs-caption` |
| A stat's value | `--fs-stat` |
| Status badges | `--fs-tag` (defined, not used) |

Faces: `--display` for `h1`, `h2`, stat values, group titles and a hand calculation's results; `--mono` for code and
the 3D view's dimensions; `--body` for the rest, drawings included. Numbers that line up or change in place
are `tabular-nums`.

## Radii

| Job | Token |
| --- | --- |
| Tile, and bars floating over the page (navbar, dock, drawer, agent cards) | `--tile-r` |
| Card nested in a tile or the drawer | `--card-r` |
| Popover panel (`InfoTip`, `Picker` list, `SaveBar` panel and error) | `--radius-xl` |
| Control | `--ctl-r`; a segment inside `Segmented`: `--radius-sm` |
| Drawing ground (canvas, viewport, figure) | `--radius-lg` |
| Overlay box on a drawing; a highlighted row in a list or menu | `--radius-md` |
| Bar, track, tick, swatch | `--radius-xs` |
| Pill, tag, chip | `--radius-pill` |
| Circle | `50%` |

## Control heights

| Token | Where |
| --- | --- |
| `--ctl-h` | The default: buttons, inputs, selects, pickers, `Segmented`, a settings row (`.field--row`), the dock, controls over a drawing, a tile's main action |
| `--ctl-h-sm` (`size="sm"`) | Controls in a table or list row (Ranking's Use, renaming in Projects), the title row's actions (`SaveBar`, Run, the reset slot, the Settings gear), chips |

`Segmented` has one height. A tile head and a figure caption are at least `--ctl-h-sm` tall, so a small control fits
without growing them. Every target is at least 24 × 24 px, or has the spacing WCAG 2.5.8 allows.

## Colour roles

- Ink: `--ink` for values and names, `--ink-2` for labels, `--muted` for units and dashes. `--line` rules rows;
  `--axis` edges controls and draws chart axes.
- Accent (`--accent`, `--accent-d`, `--on-accent`, `--focus`) marks only what the user acts on: the primary button,
  focus, a pressed or picked choice, the playback cursor. Never a data series, bar, mark or drawing stroke.
- Status (`--good`, `--warn`, `--crit`): only through `Status` or `StatusNote` (the icon with its accessible label),
  or a chart limit with its words. Better or worse, as text: `--better`, `--worse` (`.delta--better`, `.delta--worse`).
- Series: `--t-fluid`, `--t-fin`, `--t-base`, `--t-peak` in that order, `--t-power`, `--probe-1` to `--probe-4`; a
  temperature field takes the heat ramp (`lib/heat.js`). See charts.md.
- The fasteners view: each part in its series colour over `--joint-body` (a section face in the series colour lifted
  by `--joint-cut`, hatched in `--joint-hatch`, the pressure cone lightened by `--joint-cone`), its edges `--joint-edge`,
  the fastener `--joint-steel`, loads `--t-peak` as the beam diagram draws them, a picked check's place `--ink`.
- Surfaces: `--bg`, `--surface`. Glass (`.glass`) only on what floats over content; tiles use the tile tint.

## Contrast

Measured against the ground the thing sits on, in each theme (WCAG 2.2, 1.4.3 and 1.4.11):

- Text: at least 4.5:1. `--ink` and `--ink-2` pass on a tile and on a card, in both themes.
- The edge that shows where a control is (an input, a picker, a button, a switch's track, `Segmented`): at least
  3:1. That is `--axis`.
- The mark that shows a control's state: at least 3:1 against what is beside it. A pressed button takes an `--accent`
  edge over an accent tint; a picked segment is raised in `--sheet` with a `--rule` ring; a switch moves its knob and
  fills its track.
- Rules between rows, a tile's edge, gridlines: no ratio is required; they stay visibly weaker than a control's edge.
  `--line`, `--rule`, `--glass-border`.

## Marking an exception

A deliberate exception (a raw value, or a token used outside its job) carries a comment on its rule that says why, as
`layout.css:8` does: `/* room for the floating dock */`. An odd pixel inside a control, or a 1 px offset, is an
optical nudge and needs no comment (`tokens.css:54-55`). Anything else that breaks a rule here is a deviation.

## Known deviations

Spacing:
- Raw values: `components/button.css:3` (7 px), `components/chart.css:22` (5 px), a mark beside text;
  `components/heat-legend.css:4` (16 px); `components/table.css:30` (5 px rows); `pages/thermal.css:117`,
  `pages/joint.css:30` (2 px gaps); `components/display.css:31`, `pages/thermal.css:134`, `:147` (2 px nudges);
  overlay insets `components/viewport.css:8`, `:13`, `:15`, `:18`; window offsets `components/dock.css:3`,
  `pages/settings-drawer.css:8`, `:61`.
- Label above off `--space-2`: `components/fields.css:2` (5 px), `components/figure.css:2` (`--space-3`).
- Rows off `--space-3`: `components/display.css:50`, `pages/joint.css:33`, `pages/agent.css:18` (`--space-2`);
  `pages/projects.css:32`, `pages/thermal.css:117` (`--space-4`).
- Blocks in a tile: stacked at `--space-8` (`pages/beam.css:33`, `pages/thermal.css:135`, `:153`); side by side at
  `--space-6` (`pages/beam.css:43`), `--space-9` (`components/display.css:49`), `--space-10` (`pages/thermal.css:132`,
  `:177`).
- A card: the drawer's cards padded `--space-7` at the top and `--space-8` elsewhere, their blocks `--space-3` apart
  (`pages/settings-drawer.css:39`); an agent's cards padded `--tile-pad` (`pages/agent.css:9`).
- Controls off `--space-4`: `layout.css:131`, `components/dock.css:4`, `:10`, `pages/thermal.css:179` (`--space-5`);
  `components/viewport.css:12`, `pages/projects.css:40`, `pages/thermal.css:159` (`--space-3`);
  `pages/thermal.css:144` (`--space-6`); `components/save-bar.css:6` (a clamp, uncommented).
- Label beside a control off `--space-6`: `components/fields.css:92`, `pages/thermal.css:170`, `:178` (`--space-5`).
- Mark beside text off `--space-3`: `components/fields.css:55` (`--space-4`) and `:63` (`--space-5`) for the same
  picture; `components/display.css:30` (`--space-4`); `pages/joint.css:41` (`--space-2`).
- Padding: `pages/cfd.css:21`, `pages/joint.css:12`, `components/viewport.css:18` (boxes at `--space-6`);
  `components/calc.css:5`, `components/view3d.css:18`, `pages/projects.css:38` (tags); `components/view3d.css:24`
  (inset `--space-6`).
- A control's padding changed outside its stylesheet: `components/dock.css:12`, `:18`,
  `components/save-bar.css:9`, `pages/cfd.css:5`, `pages/cfd-result.css:17`, `:36`, `pages/settings-drawer.css:30`,
  `:33`.

Type:
- `tokens.css:49` lists large tile titles under `--fs-heading`, but none uses it.
- Off the scale: `components/fields.css:27` (number inputs at `--fs-text`); `components/calc.css:13`, `:14`, `:16`,
  `:18`, `:20` (rem and 17 px); `components/calc.css:8`, `pages/cfd-result.css:42` (subscripts at .7 and .8 em);
  `pages/beam.css:35` (the factor of safety's value, 40 px), `:44` (the values in a row of stats, 20 px).
- `--fs-tag` and `--radius-2xl` are defined and unused.

Radii:
- Raw: `layout.css:238`, `components/calc.css:5`, `components/ranking.css:14`, `pages/beam.css:37` (999 px);
  `components/heat-legend.css:6`, `pages/thermal.css:150` (2 px); `pages/thermal.css:121` (4 px, no token).
- `components/viewport.css:18`, `:21`: overlay boxes at `--radius-lg`.

Control heights and targets:
- Off the two heights: `pages/cfd-result.css:36` (23 px), `:43` (`--ctl-h-sm` redefined as 17 px), `pages/cfd.css:46`
  (two controls tall); `layout.css:208`, `components/figure.css:3` (head height as raw 30 px).
- Under 24 px: `components/info.css:4` (22 px), `components/view3d.css:7` (22 px), `:39` (16 px),
  `components/fields.css:34-35` (the stepper's buttons, 22 px wide and half a control tall), `pages/cfd-result.css:36`,
  `:43`; each to be checked against the 2.5.8 spacing exception.

Colour:
- `--axis` is under the 3:1 a control's edge needs: 1.6:1 on a tile in the light theme (`tokens.css:13`), 1.8:1 in
  the dark (`tokens.css:113`, `:135`).
- `--muted` is under 4.5:1 in the light theme (`tokens.css:12`): 4.3:1 on `--field` (`tokens.css:32`), where it is
  the unit in a number input (`components/fields.css:23`), and 4.5:1 at best on a tile.
- `Segmented` has no edge, and its picked segment is `--sheet` on a `--line` track with a `--rule` ring: each is 1.2:1
  on what it sits on (`components/segmented.css:2`, `:9-12`).
- Accent as data: `components/ranking.css:11`, `pages/thermal.css:82`, `:86`; `features/beam/SectionStress.jsx:41`,
  `features/thermal/OperatingPoint.jsx:19`, `features/thermal/Sensitivity.jsx:125`,
  `features/cfd/result/Diagnostics.jsx:20`, `features/cfd/result/DragConvergence.jsx:12`.
- Status colour without its mark: `pages/thermal.css:124`, `components/save-bar.css:16`. A series colour as emphasis:
  `pages/joint.css:53`.
- `components/glass.css:2-4` says tiles stay opaque; tiles are glass (`layout.css:190-202`).
