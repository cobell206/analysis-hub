# Design standard

This standard says which token, component and layout does each job in the interface, so new work reuses what exists
instead of inventing its own grid, tile, spacing or chart. Where the code differs from it, the difference is listed as
a known deviation at the end of the file that covers it, to be cleaned up.

## Interface rules

These are the owner's rules. They override every external guide.

- Visible text is a number, a button or a short label. No sentences, captions or hints in the interface. An
  explanation may sit behind an info button (`InfoTip`, or the `hint` on a tile, section or group); that is
  the only place a sentence may appear.
- Show each value and control once. The heat sink's Fin type buttons also show the selected peak from the key
  numbers. The buttons and detailed comparison table share the same switch and undo so both work in place.
- Section and group titles are engineering terms.
- Pages share one standard: one component per job, used the same way on every page.
- The frame is decided by the route, the window and the design, never by data. Nothing moves, appears or disappears
  when results arrive or a design cannot be solved.
- Sentence case everywhere.

## External references

One per topic, for what this standard does not settle. The house rules win where they conflict.

| Topic | Reference | URL |
| --- | --- | --- |
| Which spacing step goes where | Atlassian Design System, spacing | https://atlassian.design/foundations/spacing |
| Grid, density, control and table sizes, dashboards | IBM Carbon | https://carbondesignsystem.com/elements/spacing/overview/ and https://carbondesignsystem.com/data-visualization/dashboards/ |
| Charts and colour | the `dataviz` skill bundled with Claude Code | (skill) |
| Accessibility floor | WCAG 2.2 AA, including target size 2.5.8 | https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html |
| Interaction and motion | Vercel Web Interface Guidelines | https://vercel.com/design/guidelines |

Known conflicts: the Vercel guidelines ask for Title Case and for placeholder hints. This app uses sentence case and no
hints.

## How the standard changes

- Values live only in `src/styles/tokens.css`. These files name tokens and components, not values.
- A change to the standard ships in the same pull request as the code that needs it.
- A delegated agent that finds a gap (a job no rule covers, a component that does not exist) reports it instead of
  inventing an answer.
- A pull request that clears a known deviation deletes its line.
- The known-deviation lists are not yet complete. A difference found that is not listed is added to its file's list.

## Files

| File | What it covers |
| --- | --- |
| [foundations.md](foundations.md) | Spacing, type sizes, radii, control heights, colour roles, marking an exception |
| [layout.md](layout.md) | Page shell, the design card, sections, the bento grid and its breakpoints, the frame rule |
| [components.md](components.md) | The one component for each job, and what not to build |
| [charts.md](charts.md) | The line chart, its readouts and colours, and engineering drawings |
| [states-motion-text.md](states-motion-text.md) | Tile states, `Solved`, motion, reduced motion, the page swap, interface text |
| [settings.md](settings.md) | The Setup drawer: spacing, rows, cards, repeated groups, the tab bar |
