# AGENTS.md

Engineering calculators in the browser: heat sink `/`, CFD `/cfd`, stress `/fea`, beam `/beam`, fasteners `/joints`,
saved work `/projects`, and on the hosted server, which has no `/fea`, the account `/profile`. An Express server also
serves the solvers to agents over MCP and starts OpenFOAM CFD runs and CalculiX stress solves in Docker.
React 19, Vite, zustand, plain CSS on design tokens, no component library.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Express with Vite as middleware and hot reload, at http://127.0.0.1:3100 |
| `npm run build` | The Vite build, into `dist/` |
| `npm run lint` | ESLint and Stylelint, no warnings allowed |
| `node --test --test-concurrency=2` | The whole suite, two files at a time and never more (Tests, below) |

## Tests

- Tests are `node --test` files under `test/`, named `<subject>.test.js`.
- Run the files you touch one at a time: `node --test --test-concurrency=1 test/<file>`.
- Never run the whole suite more than two files at a time: `node --test --test-concurrency=2`. `npm test` is a bare
  `node --test`, which runs as many at once as the machine has cores: don't use it.
- Components are tested by rendering them to static markup, with Vite's JSX transform registered as a Node loader and
  fixtures standing in for solvers and hooks. `test/solvedFrame.test.js` shows how.

## Code style

- Dense, modern JavaScript: ES modules with the extension in every import, function components and hooks, zustand
  stores in `src/state/`. Match the code around you; lint checks mistakes, not layout.
- Every file opens with a comment that says what it is.
- Comments say why, and describe the code as it is, not how it came to be.
- Class names are `block__part--variant`, with states as `is-*`, joined with `cx` (`src/lib/format.js`).
- Styles take their values from `src/styles/tokens.css`: one stylesheet per component in `src/styles/components/`,
  one per page in `src/styles/pages/`. A page stylesheet may adjust a component on its page; a component stylesheet
  never names a page.
- No new dependencies without asking.

## Interface work

Before changing anything under `src/components`, `src/features`, `src/styles`, `src/lib/draw`, `src/lib/view3d`,
`src/lib/sink3d` or `src/lib/joint3d`, or `src/Pages.jsx`, `src/lib/chartLayout.js` or `src/hooks/useTheme.js`:

1. Read `docs/design/README.md`, then the file for the change: `foundations.md` (spacing, type, radii, control
   heights, colour), `layout.md` (page, grid, the frame rule), `components.md` (which component does which job),
   `settings.md` (the Setup drawer), `charts.md` (charts and drawings) or `states-motion-text.md` (tile states, motion, interface text).
2. Use existing tokens and components only.
3. If the standard does not cover something, stop and report it. Do not invent a value, a component or a layout.
