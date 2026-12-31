# The Setup drawer

The Setup drawer holds every typed input of the page, in cards under a tab bar. Setup, in the bar at the window's top
right, opens and closes it (layout.md); it also opens by itself the first time a calculator other than the heat sink is
shown in a window 1100 px or wider (`state/settingsDrawer.js`). While it is open, focus is on its Close button, and
Escape closes it too; focus then goes back where it was (`hooks/useDrawer.js`). In a window narrower than 1100 px,
where the open drawer covers the bar at the window's top right, the design on the page heads the drawer, as the first
card (the design card, layout.md), fixed above the tab bar: its name, and Run, Save and New (signed out, Sign in). The
drawer has its own, tighter rules, because it is a property panel that is scanned and adjusted rather than read. Its
rows are sized in `src/styles/pages/settings-drawer.css`, under `.settings-drawer`, so the same components keep their
sizes elsewhere.

## Spacing

The drawer uses only these steps.

| Job | Token |
| --- | --- |
| A value to its unit; a tab's icon to its label; the extra space above a readout rule | `--space-2` |
| Between rows; a card's header to its first row; the rule to the first readout; between header buttons | `--space-4` |
| The drawer inset (title, tab bar and cards share one left edge); between cards; a label to its control | `--space-6` (`--setting-inset`) |
| A card's padding, all four sides | `--space-8` (`--setting-pad`) |
| Every control and every row | `--ctl-h` |

## Row

- A row is a label beside its control: `Field row`, `NumberField row`, `PickerField row`. The control column is
  `--setting-ctl-w` wide for a number, a dropdown and text alike, so every control has the same two edges. No page
  sets a control's width.
- The label is `--fs-ui`. It may wrap to two lines; a label that needs three is too long.
- Control text is `--fs-ui`.
- A number shows its value right-aligned, its unit directly after it, then the stepper.
- A dropdown is `Picker` (`PickerField` in a row). There is no native select in the drawer.
- A switch is a row of its own: the label, then the switch at the right edge.
- `Segmented` is the first row of a card, at full width, and only for the choice that decides the rows below it.
  A choice further down a card is a dropdown row.

## Card (`SettingGroup`)

- Header, `--setting-head-h` high: the title, the info button, then at the right the tag and the actions. A rule
  sits under it, so a card reads as three bands: header, rows, readouts.
- The tag is a short derived value, or where the item sits ("Head", "Nut"). It never repeats a value in the card.
- Rows, then readouts. Readouts are one `KeyValues` as the card's last child, under a rule, and are present before
  any result exists (an unknown value is `null`, which draws the placeholder), so a card keeps its height.
- A row's label never repeats its card's title.
- No card holds a single control: a lone control joins the card it belongs with. The exceptions are a page-wide
  mode everything else depends on (Units), and a card that is a control and its readouts (CFD's Geometry, Mesh).
- The safety factor an engineer sets is "Min. factor of safety" on every page; the result is "Factor of safety".

## Repeated group (a load, a source, a plate)

- One card per item, titled with its number: "Load 1" (a tapped joint's last plate is "Tapped plate").
- Actions are `IconButton variant="ghost"` in the header. Remove is the last on the right, and is disabled, not
  hidden, at the minimum count. Move buttons appear only where order has meaning (plates).
- Row order: the kind (`Segmented`) first where there is one; then a Name row where the item has a name; then the
  fields; then readouts.
- Add is one `Button className="setting-add" icon="plus"` directly after the last item, at full width: "Add load",
  "Add source", "Add plate". It is disabled at the maximum count, where there is one.

- A group inside a group (a load case and its loads): the outer card picks which one is on show, with its name; the
  inner cards are that one's; the inner Add comes first, then the outer (`features/fea/FeaSettings.jsx`).

## Tab bar

- `Tabs` (`src/components/ui/Tabs.jsx`): a real tab list, equal widths, in the line style (an accent underline on
  the selected tab). `Segmented` is for choosing a value; `Tabs` is for switching what is shown.
- Every tab has an icon and a label, never an icon alone. A set has icons on all its tabs or none. The icons hide
  in a drawer narrower than 400 px, and the labels stay.
- A page with one section has no tab bar (CFD).

## Pointer targets

Every target in the drawer is at least 24 by 24 CSS px (WCAG 2.2, 2.5.8): the stepper's two buttons sit side by
side for that reason, and the info button's hit area is larger than its mark.

## Known deviations

- The unit "K·cm²/W" is wider than the unit slot, so that one value does not line up with the others in its card
  (`features/thermal/ThermalSettings.jsx:105`, the interface resistance).
- The cautions shown in the "Check" cards are sentences, and appear with data.
- CFD's Geometry and Mesh put a caution's info button in the tag, not a value (`features/cfd/CfdSettings.jsx:44`,
  `:90`).
- CFD's mesh fidelity is a `Segmented` that decides no rows: each option shows its level's cells and run time beside
  the others' (`features/cfd/CfdSettings.jsx:92`).
- Labels that say their card's title again: "Pins per row" in Pins (`features/thermal/ThermalSettings.jsx:68`),
  "Volume flow" in Flow (`:126`), "Bolts sharing the load" in Bolt (`features/joint/JointSettings.jsx:111`),
  "Preload scatter, ±" in Scatter (`:212`), and "Axial load", "Transverse load" and "Share the loads over a pattern"
  in Loads (`:225`, `:226`, `:229`).
- The fasteners page calls its result "Safety factor" (`features/joint/JointPage.jsx:49`).
