# Components

One component per job. Find the job here and use its component; if no row fits, report the gap. Component paths are
relative to `src/`; each component's styles are one file in `src/styles/components/`, and a page stylesheet may adjust
a component on its own page, while a component stylesheet never names a page (`src/styles/index.css`).

## Layout

| Job | Component | Props that matter | States |
| --- | --- | --- | --- |
| The design card and optional hidden `h1` (layout.md) | `TitleRow` (`components/layout/Bento.jsx`) | `title`, `name`, `busy`, `status`, `actions` | none |
| The design card's status line | `TitleStatus` (same file) | `icon`, `text` or `children` | none |
| A titled part of the page | `Section` (same file) | `id`, `title`, `pageTitle` for the visible `h1`, `hint`, `actions` | none |
| A grid of tiles | `Bento` (same file) | `className` | none |
| A tile | `Tile` (same file) | `span`, `spanMd`, `spanXl`, `rows`, `title`, `unit`, `hint`, `infoLabel`, `actions`, `flush` | `state`: `loading`, `empty`, `stale`, `held` |
| Two sections in one row | `SectionRow` (same file) | none; its sections take `className="section-row__wide"` and `"section-row__narrow"` | none |
| A column of tiles in one grid cell | `Stack` (same file) | `span`, `spanMd`, `spanXl` | none |
| A calculator that solves as it renders | `Solved` (`components/layout/Solved.jsx`) | `design`, `result`, `error`, `onReset`, `onRestore`, `title(slots)`, `children({ design, result, state })` | solved, `stale`, `empty` |
| The navbar: the page links, the account and the theme | `Navbar` (`components/layout/Navbar.jsx`) | `page`; the links come from `PAGES` (`lib/route.js`) | none |
| Playing a run back | `Dock`, `DockPlayback` (`components/layout/Dock.jsx`) | `running`, `onPlay`, `onReset`, `resetLabel`; `range`, `t`, `onSeek`, `readout`, `speeds`, `speed`, `onSpeed` | `disabled` |
| The design's name; saving it to a project | `SaveName`, `SaveBar` (`components/calc/SaveBar.jsx`) | `kind` | not saved, saved, edited, asking, error; signed out, Sign in |
| A titled figure inside a tile | `Figure` (`components/ui/Figure.jsx`) | `title`, `hint`, `hintLabel`, `actions` | none |

Layout rules are in layout.md.

## Display

| Job | Component | Props that matter | States |
| --- | --- | --- | --- |
| A key number | `Stat` (`components/ui/display.jsx`) | `label`, `value`, `sub`, `state` (a status mark) | no value: `Ph` |
| Derived numbers as label and value rows | `KeyValues` (`display.jsx`) | `items`: `[label, value, color?]` | no value: `Ph` |
| A status mark | `Status` (`display.jsx`) | `state`: `good`, `warn`, `crit`; `label`; `size="sm"` | none |
| A caution, inside an `InfoTip` | `StatusNote` (`display.jsx`) | `state`, `label`, `as` | none |
| A value not there yet | `Ph` (`display.jsx`) | `n`: the digits it stands for | a dash; a bar in a loading tile |
| What the lines and marks mean | `Legend` (`display.jsx`) | `items`: `{ kind, color, label }`, `kind` one of `line`, `dash`, `dots`, `dot`, `ring`, `arrow`; `small` | none |
| A colour key beside a label | `Swatch` (`display.jsx`) | `color` | none |
| A line of numbers and short labels in muted ink | `Note` (`display.jsx`) | `children` | none |
| A table | `Table` (`components/ui/Table.jsx`) | `variant`: `readout` (labels, then numbers) or `numeric`; `reservedRows`; `wrap`; cells `th scope="row"`, `.num` | `reservedRows` holds its height |
| An optimization as a ranking | `Ranking` (`components/calc/Ranking.jsx`) | `title`, `unit`, `pickers`, `nameLabel`, `columns`, `bar`, `passing`, `failing`, `current`, `inUse`, `firstTag`, `none`, `onUse`, `shown` | `state`; `passing` null: no table yet |
| A hand calculation | `HandCalc` (`components/calc/HandCalc.jsx`), built from `components/ui/math.jsx` | `title`, `units`, `given`, `lines`: `{ name, lhs, formula or rhs, value }`, `symbols`, `values` | `empty`: formulas kept, numbers dashed |
| An icon | `Icon` (`components/ui/Icon.jsx`) | `name`, from its `PATHS` | `spinner` with `.icon-spin` turns |

A hand calculation's numbers are written by `numberMath` and `numberText` (`math.jsx`): four figures, thousands
apart, a power of ten past a million.

## Inputs

| Job | Component | Props that matter | States |
| --- | --- | --- | --- |
| A label with its control | `Field` (`components/ui/fields.jsx`) | `label`, `htmlFor`; `row` puts the label left, the control right | none |
| A number | `NumberField`, `NumberInput` (`fields.jsx`) | `value`, `onCommit` (returns an error message or nothing), `unit`, `step`, `min`, `max`, `size="sm"`, `row` | invalid: the browser's message |
| A name | `TextInput` (`fields.jsx`) | `value`, `onChange`, `label`, `maxLength`, `size="sm"` | `disabled` |
| One of a list of words | `Select` (`fields.jsx`) | `options`: `[value, label]`, `label`, `size="sm"` | none |
| One of a list of pictures | `PickerField`, `Picker` (`components/ui/Picker.jsx`) | `options`: `{ value, label, icon, disabled }`, `row` | open |
| Fin shapes with peak temperatures | `FinPicker` (`features/thermal/FinTypes.jsx`), a `Tile` with `Segmented` | `solve`, `design`, `state` | pressed, pending values as `Ph` |
| One of a few short options, all in view | `Segmented` (`components/ui/Segmented.jsx`) | `options`: `{ value, label, title, ariaLabel, disabled }`, `label`; `className="seg--icons"` for icons | pressed; `disabled` |
| On or off | `Switch` (`fields.jsx`) | `checked`, `onChange`, `children` (its label) | none |
| A position along a range | `RangeField`, `RangeInput` (`fields.jsx`) | `min`, `max`, `step`, `value`, `onChange`, `output`, `color` | `disabled` |
| An action | `Button` (`components/ui/Button.jsx`) | `variant="primary"` for the one main action of a group, `size="sm"`, `icon` | `disabled`; `aria-pressed` for a toggle |
| An action shown as an icon | `IconButton` (`Button.jsx`) | `icon`, `label` (its accessible name and tooltip), `variant`, `size` | as `Button` |
| An explanation | `InfoTip` (`components/ui/InfoTip.jsx`) | `label` (what it explains), `children`; `tone="warn"` with `icon="alert"` for cautions | opens on hover, focus or click |

Every component with a `hint` prop (`Section`, `Tile`, `Figure`, `SettingGroup`, `HandCalc`, `Ranking`)
puts it behind an `InfoTip`.

## Charts and drawings

| Job | Component | Props that matter | States |
| --- | --- | --- | --- |
| A line chart | `Chart` (`components/charts/Chart.jsx`) | see charts.md | no samples: axes and titles only |
| Charts on one x axis | `ChartStack` (`components/charts/ChartStack.jsx`) | `plots`: `{ key, name, plot, height, fill }`, `hoverX`, `onHoverX`, `onMargin` | as `Chart` |
| A colour scale under a field | `HeatLegend` (`components/charts/HeatLegend.jsx`) | `lo`, `hi`, `mark`, `label`, `gradient` | neutral bar until limits arrive |
| An engineering drawing | an SVG in its feature, as charts.md allows | | |

## 3D views

| View | Built from | Overlays |
| --- | --- | --- |
| The heat sink (`features/thermal/FieldView.jsx`) | three.js through `createSinkView` (`lib/sink3d/view.js`), loaded by `features/thermal/useSinkView.js`, under a 2D canvas that carries the marks (`lib/draw/marks.js`) and the pointer, turned by `hooks/useCanvas.js`, framed by `.viewport` (`styles/components/viewport.css`). The CFD's streamlines, and everything where there is no WebGL, are drawn on the 2D canvas alone (`lib/draw/sink3d.js`) | `.viewport__over--tl` (what it shows, the slice), `--legend` (`HeatLegend` beside the viewport in the grid, layout.md), `--br` (flow lines, probes, camera views), `.viewport__read` (the pointer's readout) |
| CFD (`features/cfd/CfdViewport.jsx`, in `CfdStage`) | three.js through `createViewport` (`lib/view3d/index.js`), styled by `styles/components/view3d.css` | `.cfd-overlay--status`, `.cfd-overlay--bottom` with the layer panel (`.cfd-layers`), the axis gizmo |
| The fasteners (`features/joint/JointView.jsx`; the bolt pattern's plan in `PatternDrawing.jsx`) | three.js through `createJointViewport` (`lib/joint3d/viewport.js`) drawing `lib/joint3d/model.js`, with CFD's gizmo (`lib/view3d/gizmo.js`) and orbit controls (`lib/view3d/controls.js`), styled by `view3d.css` and `joint3d.css` | the title over the top left (`.joint-view__head`), the axis gizmo, labels as the chart's pill (`.joint3d__label`) and dimensions (`.view3d__dimension`) placed from the model's anchors |
| A STEP part and its stress (`features/fea/FeaViewport.jsx`, in `FeaStage`) | CFD's `createViewport` with two layers of its own (`lib/view3d/layers/part.js`, `arrows.js`) and CFD's ring on a peak; its stress ramp is CFD's speed ramp, as the server's pictures have it (`server/fea/picture.js`) | CFD's overlays, with Setup and Result at the top left and the panel as a bar along the foot of a wide view (`.fea-panel`), `HeatLegend` in it; the fasteners view's labels on the peaks |

A temperature on a surface is the legend's colour: the light may scale it or lift it slightly toward white, never shift
its hue, and tone mapping is off. The flow lines are an illustration in two colours of their own (foundations.md).

All draw on demand, take their colours from the theme and put their controls over the drawing; the heat sink,
CFD and stress read out what the pointer is on. A new 3D view uses one of them; which one is not settled, so ask.

## The Setup drawer

| Job | Component | Props that matter |
| --- | --- | --- |
| The drawer, and Setup in the bar at the window's top right | `SettingsDrawer`, `SettingsButton` (`features/settings/SettingsDrawer.jsx`) | `page`; its tabs per page in `TABS`; Setup's `open` |
| The drawer's tab bar | `Tabs` (`components/ui/Tabs.jsx`) | `options` with `icon` and `label`; `value`, `onChange` |
| A group of settings | `SettingGroup` (`features/settings/SettingGroup.jsx`) | `title`, `hint`, `tag` (a short readout right of the title), `actions` (ghost icon buttons) |
| A row | `NumberField`, `PickerField`, `Field` with `row`; `Switch` | as above |
| Derived values under a group's rows | `KeyValues` | as above |
| Another of a repeated group (a source, a load, a plate) | `Button className="setting-add" icon="plus"` after the last card | |

Rows, cards, repeated groups and the tab bar are settled in `settings.md`.

## Known deviations

- Key numbers have no component and two layouts: `.key-numbers` (styled in `styles/pages/thermal.css:36-44`, used by
  `features/thermal/KeyNumbers.jsx:56` and `features/cfd/result/KeyNumbers.jsx:31`) and `.beam-numbers` with
  `.beam-numbers__row` (styled in `styles/pages/beam.css:33-44`, used by `features/beam/BeamPage.jsx:77` and, borrowed,
  `features/joint/JointPage.jsx:47`); both borrow `key-numbers__item` (`BeamPage.jsx:94`, `JointPage.jsx:66`).
- A factor of safety against its requirement has no component: the beam and fasteners pages each build `.safety`
  (`features/beam/BeamPage.jsx:78-91`, `features/joint/JointPage.jsx:48-64`).
- A second line chart: `features/cfd/result/DragConvergence.jsx:26`.
- Three 3D views with three overlay layouts, and two colour scales: `HeatLegend` and `FieldScale`
  (`features/cfd/result/Layers.jsx:56`).
- Two bars beside table values: `.ranking__track`, `.ranking__bar` (`styles/components/ranking.css:9-11`) and
  `.sensitivity__track`, `.sensitivity__bar` (`styles/pages/thermal.css:71-72`).
- Two dropdowns: `Picker` (every Setup drawer, `features/projects/ProjectsPage.jsx`, `components/calc/SaveBar.jsx`)
  and the native `Select` (`features/profile/ProfilePage.jsx`). `Picker` is the one in the drawer (settings.md); which
  serves outside it is not settled.
- A toggle chip outside `Button` and `Segmented`: `.opt-chip` (`styles/pages/thermal.css:159-162`).
- Another component's classes used by hand: `features/cfd/CfdPage.jsx:48` (`ranking__table`), `:56`
  (`sensitivity__pick`); `features/projects/ProjectsPage.jsx:117`, `features/cfd/result/RunStatus.jsx:46` (`btn`);
  `features/thermal/Sensitivity.jsx:57` (`table-wrap`); `features/joint/JointPage.jsx:47`, `:181` (the beam's
  `beam-numbers` and `beam-side`).
- The Stress page is laid out with the CFD page's classes (`cfd-stage`, `cfd-overlay`, `cfd-layers`, `cfd-numbers`,
  `cfd-checks`, `cfd-run-button`; `features/fea/FeaPage.jsx`, `FeaPanel.jsx`, `FeaResults.jsx`) and labels its peaks with
  `joint3d__label`.
- `busy` where `state="stale"` is meant: `components/calc/Ranking.jsx:54`, `features/thermal/ThermalOptimize.jsx:117`.
- Visible `StatusNote`s outside an `InfoTip`: see states-motion-text.md.

## Do not build

- A second chart. Extend `Chart` and `lib/chartLayout.js`, or report what they cannot do.
- A page-specific grid or column. Use `Bento`, `SectionRow`, `Stack` and the spans in layout.md.
- A new stat tile or readout. Use `Stat` and `KeyValues` in a `Tile`.
- A one-off spacing, size, radius, colour or duration. Use the token for the job (foundations.md) or the durations in
  states-motion-text.md, or report the gap.
- A modal or panel for something a tile can hold. The one popover form is `SaveBar`'s.
- A select, toggle, chip, tab bar or menu of its own. Use `Segmented`, `Tabs`, `Select`, `Picker`, `Switch`, `Button`.
- A tooltip, caption or help line. Use `InfoTip`, or the `hint` prop.
- A spinner, skeleton or message in place of content. Use the tile's `state` and `Ph`.
- An inline SVG icon. Add it to `Icon.jsx`.
- A copy of a component with a small change. Add a prop to the original, with the standard's change, in one pull
  request.
