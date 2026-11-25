# The Settings drawer

The Settings drawer holds every typed input of the page, in cards under its tabs. It opens from the gear at the end
of the page's title row (layout.md), and by itself the first time a calculator other than the heat sink is shown in a
window 1100 px or wider (`state/settingsDrawer.js`). It is a glass panel at the window's right edge, in line with the
navbar's top and the dock's bottom; in a window 1100 px or wider the page makes room for it, and in a narrower one it
floats over the page. Its header is the title, "Settings", with the drawer's explanation behind its info button (not
on CFD), then Close; Escape closes it too, and while it is open focus is on Close, going back where it was when the
drawer closes (`hooks/useDrawer.js`). Its cards, switches, readouts and choices are styled in
`src/styles/pages/settings-drawer.css`, under `.settings-drawer` and `.setting-group`; a row is `.field--row`, styled in
`src/styles/components/fields.css`.

## Row

- A row is a label beside its control: `Field row`, `NumberField row`, `SelectField row`, `PickerField row`. The
  control sits at the right, at a fixed width for its kind.
- A switch is a row of its own: the label, then the switch at the right edge.
- A `Segmented` in a card takes the card's full width, its options sharing it.

## Card (`SettingGroup`)

- The header: the title, the info button, then at the right the tag: a short derived value (a source's power
  density), where the item sits ("under the head"), or a caution's info button (CFD's Geometry and Mesh).
- Then the rows, with any readouts as a `KeyValues` under a rule and any cautions as `StatusNote`s.

## Repeated group (a load, a source, a plate)

- One card per item, titled with its number: "Load 1", "Source 1", "Plate 1" (a tapped joint's last plate is "Tapped
  plate").
- Remove is an `IconButton icon="trash"` at the end of the card's first row, beside the item's kind, name or
  thickness. It is disabled, not hidden, at the minimum count, where there is one.
- Add is one `Button size="sm" icon="plus"` after the last card, at the drawer's right edge (`.settings-drawer__foot`):
  "Add a load", "Add a source", "Add a plate". It is disabled at the maximum count, where there is one.

## Tab bar

- The tabs are one `Segmented` under the drawer's header, its options sharing the drawer's width; each page's are in
  `TABS` (`features/settings/SettingsDrawer.jsx`). The cards under them scroll.
- A page with one section has no tab bar (CFD).

## Pointer targets

Every target in the drawer is at least 24 by 24 CSS px (WCAG 2.2, 2.5.8).

## Known deviations

- The stepper's two buttons are stacked, each 22 px wide and half the control's height
  (`src/styles/components/fields.css:34-35`); the info button is 22 px (`src/styles/components/info.css:4`).
- The cautions shown in the "Check" cards are sentences, and appear with data.
