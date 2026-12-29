# Charts

One line chart draws every plot; drawings that are not plots share its type, colours and strokes. Paths are from `src/`.

## The chart

`Chart` (`components/charts/Chart.jsx`), laid out by `lib/chartLayout.js`, draws one plot of a few series over a
shared x, in SVG, sized to its box. `ChartStack` stacks several on one x axis: one left margin, one crosshair, the x
axis under the bottom plot only. Small multiples are separate charts given the same `hoverX` and `onHoverX`. Props
that matter: `plot`, `label` (the accessible name), `xLabel`, `xUnit`, `height` (the plot's natural height), `fill`
(grow to a stretched tile, never below `height`), `fixedX`, `xZero`, `xFmt`, `onScrub` and `cursorX` (a playback
cursor), `hoverX` and `onHoverX` (a shared crosshair).

A plot description can hold (the full contract is the header of `lib/chartLayout.js`):

| Key | What it draws |
| --- | --- |
| `series` | Lines: `{ name, color, pts, dash, base, light, right, sfx, dec }`. A NaN y is a gap; `base` is a compared design (dashed, heavier, left out of the readout); `light` a thin line in a main line's colour |
| `marks` | Dots: `{ x, y, color, label, below, pill }`; `pill` sets the label on a pill |
| `refs`, `xRefs`, `bands` | Horizontal and vertical reference lines with labels; shaded y ranges |
| `limits` | A threshold in its status colour, the bad side shaded, with its words: `{ y, side, state, label }` |
| `dec`, `sign`, `sfx`, `yUnit` | The readout's number format and unit; the y axis title |
| `zero`, `minSpan`, `right` | A scale through zero, a least span; a second y axis (`{ yUnit, zero, minSpan }`) for the series marked `right: true` |

With no samples the chart draws its axes and titles in the same box, so the frame does not change (layout.md).

## Readouts

- Hover, or focus and the arrow keys, reads every series at the crosshair: the values in a chip in the strip above the
  plot, the x value in a chip on the axis. Nothing covers the data; no tooltip is drawn over the plot.
- An arrow key moves 1/100 of the x range. Focus starts at the playback cursor, else the first mark, else the left end.
- A unit symbol stays on each number (`−2.4°`); a unit word, an `sfx` with a leading space, is said once after the last
  number; series in different units carry their own `sfx`.

## Axis titles and names

- The y title reads up the left edge: `plot.yUnit`, else the series' units. A second axis's title reads down the right
  edge, in its line's colour when it carries one line. The x title is `xLabel (xUnit)` under the tick labels.
- Ticks and titles are `.chart__label` and `.chart__axis-title` at `--fs-caption`, the size `tickWidth` measures.
- A chart is named by its tile's title or its `ChartStack` name; with more than one series it has a `Legend small`
  above the plot.
- A `ChartStack` names each plot in the strip above it, at the plot's left edge and under the hover chip, in
  `--fs-small` and `--ink-2` (`.chart-stack__name`).

## Series colours

- Categorical lines take `--t-fluid`, `--t-fin`, `--t-base`, `--t-peak` in that order, through `usePalette()`
  (`C['t-fluid']`), never as hex. A heat load is `--t-power`. Probes are `--probe-1` to `--probe-4`, each numbered and
  labelled because two fall under 3:1 on white. References and a compared design are `--ink-2`; thresholds are
  `limits`. The accent is never a series colour.
- A new series colour is checked with the `dataviz` skill's palette validator in light and dark, as the existing ones
  were (`styles/tokens.css:8-9`, `:27-28`), then added to `tokens.css` for both themes.

## Strokes

1 for gridlines, axes, the crosshair, dimension and outline lines; 1.25 for reference lines (dashed `6 3`), limits
(dashed `4 3`) and a light series; 1.5 for a dashed series (`5 4`); 2 for a series, the playback cursor and a load
arrow; 2.25 for a compared design. A mark is a dot of radius 5 ringed in `--surface`; a hover dot is radius 4.

## Engineering drawings

A hand-built SVG is acceptable only for an engineering drawing that is not a plot: the beam's free-body diagram and
section stresses (`features/beam/BeamDiagram.jsx`, `SectionStress.jsx`) and the bolt pattern's arrows and numbers
(`features/joint/PatternDrawing.jsx`, over its plates and heads drawn by the fasteners view). The bolted and pinned
joints themselves are a 3D view (components.md). Anything with an x and a y scale is a `Chart`. A drawing shares with
the charts its colours (from `usePalette()` or CSS custom properties), its type (`--body` at `--fs-caption` or
`--fs-small`, through `.chart__label` and `.chart__label--pill`), the strokes above, the chart's pill (`--surface`
fill, an `--axis` edge, rounded to half its height), the x scale and crosshair when it sits over plots (`BeamDiagram`
takes `ChartStack`'s `onMargin`), the chart's focus ring when it can be pointed at, and a frame that holds its size
before the numbers come.

## Known deviations

- `features/cfd/result/DragConvergence.jsx:26`: `DragPlot` is a second line chart, with its own axes, chips and keys.
- `features/beam/BeamPage.jsx:52`: two series (top and bottom fibre) with no legend. Accent series: see foundations.md.
- `styles/pages/beam.css:7`, `styles/pages/joint.css:21`: the free-body diagram and the bolt pattern label with
  `.beam-diagram__label` and `.joint-drawing__label`, not `.chart__label`.
- Strokes: arrows at 1.75 (`features/beam/BeamDiagram.jsx:20`, `:33`, `features/joint/PatternDrawing.jsx:17`); solid
  1.25 and 1.5 in the free-body diagram (`features/beam/BeamDiagram.jsx:55`, `:70`, `:75`);
  `features/beam/SectionStress.jsx:82` (1.2), `:86`, `:87`, `:92` (solid 1.5).
- Two arrow helpers (`BeamDiagram.jsx:17`, `PatternDrawing.jsx:17`). `features/beam/BeamPage.jsx:27` copies the
  chart's right margin instead of taking it from `lib/chartLayout.js`.
