# Heat sink designer

This project tests how much thermal analysis a laptop can do with open tools, compared with commercial packages
(ANSYS Icepak, FloTHERM, 6SigmaET, COMSOL). Its one tool is a heat sink designer: a browser page that solves a
conjugate heat transfer model of the sink on every change, an HTTP server that exposes the same solver to agents over
the Model Context Protocol (MCP), and an open-source CFD check that runs in Docker. Every result states how far it can
be trusted, and the evidence behind that statement is in this repository.

The comparison with commercial software, and what still needs it, is in
[docs/thermal-solver.md §7](docs/thermal-solver.md#7-what-a-laptop-can-do-and-what-needs-paid-software).

Status: version 0.1.0, a single-user tool for one machine. Every timing in this README was measured on an Apple M5
laptop (10 cores, 16 GB, arm64).

![The Thermal page: the headline numbers, the sink's temperature field in 3D with its hottest and coolest points
marked, and the temperatures along the flow and up a fin](docs/images/thermal-page.jpg)

## Contents

- [Quick start](#quick-start)
- [What it models](#what-it-models)
- [Architecture](#architecture)
- [Physics model](#physics-model)
- [Verification and validation](#verification-and-validation)
- [MCP interface](#mcp-interface)
- [Design decisions and trade-offs](#design-decisions-and-trade-offs)
- [Security model](#security-model)
- [Configuration](#configuration)
- [Repository layout](#repository-layout)
- [Testing](#testing)
- [Limitations and known gaps](#limitations-and-known-gaps)
- [Further documentation](#further-documentation)

## Quick start

### Prerequisites

| Need | For | Notes |
| --- | --- | --- |
| Node.js 22.13 or newer | Everything | Set in `package.json` `engines`. The server uses the built-in `node:sqlite`. |
| Docker Desktop | The container deployment and the CFD check | Give Docker 10 GB of memory for the OpenFOAM build and runs. |
| The OpenFOAM image and volume | The CFD check and the CFD validation scripts | Built once, on the host: see [CFD check](#cfd-check-optional). |
| The SU2 image | The pin-fin validation scripts only | Build steps are in the header of `cfd/su2/Dockerfile`. |

The page, the MCP tools and `npm test` need only Node.

### Development server

```sh
npm install
npm run dev        # http://127.0.0.1:3100, Express with Vite as middleware and hot reload
```

### Tests and lint

```sh
npm test           # node --test
npm run lint       # ESLint and Stylelint, no warnings allowed
```

What the suite covers and how long it takes are under [Testing](#testing).

### Production build

```sh
npm run build      # Vite build into dist/
npm start          # serves dist/ on the same port
```

### Docker

```sh
docker compose up -d --build     # http://localhost:3100
```

Stop `npm run dev` first, or set `PORT` to publish on another host port. The image is the production build on Node 24
(Alpine) with a health check on `/api/health`. Read [Security model](#security-model) before changing the port binding
or the Docker socket mount in `docker-compose.yml`.

### CFD check (optional)

The CFD check starts OpenFOAM containers from the image `analysis/openfoam-build` with the source and build in the
volume `openfoam-develop`. Build both on the host first:

```sh
cd cfd/openfoam
docker build -t analysis/openfoam-build .
# once: clone and build OpenCFD's develop branch (about 1–1.5 h on the M5 with 6 compile jobs)
docker run --rm -e JOBS=6 -v openfoam-develop:/opt/OpenFOAM -v "$PWD":/scripts analysis/openfoam-build /scripts/build.sh develop
# the two project patches as branches, then their merge (only the solver recompiles)
docker run --rm -v openfoam-develop:/opt/OpenFOAM -v "$PWD":/scripts analysis/openfoam-build bash -c '/scripts/branches.sh && /scripts/build.sh analysis/integration'
```

`JOBS` sets the number of compile jobs; lower it to keep the machine cool. The check also runs on plain `develop`
(the first two commands), but without the residual-stop patch every run goes to its iteration limit. The patches and
the procedure for moving to a newer `develop` are in [cfd/openfoam/README.md](cfd/openfoam/README.md).

### Connecting an MCP client

The endpoint is `http://127.0.0.1:3100/mcp`. `.mcp.json` registers it under the name `heatsink` for clients that read
that file. The tools are listed under [MCP interface](#mcp-interface).

## What it models

A heat sink is a base plate with fins on top and rectangular heat sources on its underside, each behind an interface
resistance, cooled by a forced flow of air or a liquid along the fins.

| Aspect | Options |
| --- | --- |
| Fin type | Plate fins, offset strip fins, round pin fins in line, round pin fins staggered |
| Coolant | Air, water, water–ethylene glycol 50/50, water–propylene glycol 50/50, silicone dielectric (2 cSt) |
| Flow | Air: approach velocity, volume flow or a fan curve. Liquids: volume flow or a pump curve |
| Duct | Air: ducted (all of it through the fins) or open (tip and side clearances, so air can bypass). Liquids: always ducted |
| Solid | Seven materials (`src/lib/thermal/design.js`): aluminium alloys, copper C110, magnesium AZ91D |
| Load | Steady, step, pulse or cycle |
| Flow details | Inlet smooth or turbulent; a ducted sink exhausting into open air or into a duct; fins at even pitch or flush with the base's edges |
| Grid | Coarse, normal or fine |

The Thermal page shows:

- **Results**: the main plot shows the sink in 3D or, as its CFD view, the OpenFOAM check on this design (the button that
  runs it and how long it takes, or why it can't run here; then the CFD's pictures: the solver beside the CFD on a
  channel; for an open sink, its streamlines in 3D over the sink's temperatures, or its flow on two planes with how
  the air divides between the fins, over the tips and past the sides). In 3D: drag to orbit, pinch or ctrl-scroll to
  zoom, four set views; the solid or the coolant on a temperature scale fitted to it, sliced at an x, y or z to see
  inside; pointing at a part reads its temperature, the hottest and coolest points are marked, and probes can be
  placed. Beside it on a wide screen, a 2 × 2 of:
  - the key numbers: the hottest source against its limit, thermal resistance (with how far to trust it: the [trust block](#the-trust-block)), pressure
    drop, flow through the fins, the coolant's rise and the fin efficiency, with the detail behind each info button;
  - the temperatures along the flow (clicking a fin follows it there);
  - the transient from cold for a step, a pulse or a cycle: the hottest source, the base, the fin tips, the coolant
    outlet and the probes against time (with the power put in when it changes); dragging across it, or the dock,
    sets the moment every view shows;
  - the operating point: the sink's pressure drop against the fan or pump curve.
- **Sensitivity**: each setting moved 10% either way with the rest held. For each setting the table shows the better
  direction, how much it cools the hottest source, and the change in pressure drop, mass and conductance per kilogram
  (W/(K·kg): watts per kelvin of the hottest source's rise, per kg of sink), ranked by the gain. Beside it, the
  selected row's setting from half to double its value (the same four on one axis) shows where the gains fade and the
  costs climb. Then each other fin type at its default sizes, as the change from this design; clicking one switches
  the design to it, with a button back.
- Saved designs (Settings, Designs). From agents: proposed designs, which the user loads or dismisses, and notes
  pointing at part of the page, which the page scrolls to and sets up when the user clicks Show me.

## Architecture

```
  Browser                                       MCP client (agent)
 ┌────────────────────────────────┐                    │
 │ React page   (src/features)    │                    │ POST /mcp
 │ zustand stores  (src/state)    │                    │ (Streamable HTTP, stateless)
 │        │ postMessage           │                    ▼
 │        ▼                       │  /api   ┌──────────────────────────────────────┐
 │ Web worker  (src/workers)      │◄───────►│ Express server  (server.js)          │
 │   engine: src/engine/thermal   │ REST,   │   /api  designs, screen, events,     │
 └────────────────────────────────┘ SSE     │         proposals, CFD jobs          │
                                            │   /mcp  tools  (server/mcp.js)       │
        the same ES modules                 │   thread pool  (server/pool.js)      │
  src/engine/thermal, src/lib/thermal ─────►│     engine: src/engine/thermal       │
                                            │   optimizer lane, CFD job queue      │
                                            └──────┬───────────────────┬───────────┘
                                                   │ node:sqlite       │ docker run --rm --cpus=N
                                                   ▼                   ▼
                                          data/analysis.db    OpenFOAM container, one per run
                                          designs, screen,    image  analysis/openfoam-build
                                          proposals, jobs     volume openfoam-develop (read-only)
                                                              case files in cfd/runs/job-<id>
```

| Component | Where | Role |
| --- | --- | --- |
| Page | `src/features`, `src/state`, `src/components` | React 19 and zustand. Sends the design to the worker on every change and keeps the last result on screen until the next arrives. |
| Web worker | `src/workers/thermal.js` | Runs the engine off the main thread. Posts the steady result first, then the transient run, the fin type comparison, the sensitivity and the selected setting's curve. |
| Engine | `src/engine/thermal`, `src/lib/thermal` | The solver and the design model. Plain ES modules with no dependencies, so the browser and Node run the same files. |
| Server | `server.js` | Express 5. Vite middleware in development, `dist/` in production. Mounts `/api` and `/mcp`. |
| Thread pool | `server/pool.js` | `worker_threads` running the engine for agents: one per core less two, at most eight. |
| Optimizer | `server/optimize.js`, `server/optimizer.js`, `server/expr.js` | A search over the engine, run as a job on its own lane of the pool. |
| CFD jobs | `server/cfd/` | Writes an OpenFOAM case, runs it in a container, reads its monitors and compares them with the engine. |
| Store | `server/db.js` | One SQLite file. See [Storage](#storage). |

How the parts interact:

1. **Editing.** The page solves locally in its worker. It also sends the design to `PUT /api/screen`, so an agent can
   read what the user is looking at.
2. **An agent's call.** Each `POST /mcp` is one JSON-RPC exchange with a fresh MCP server instance. A tool resolves
   its design (`"current"`, `"default"`, `"saved:<name>"` or an object), solves it on a pool thread and returns a
   report with its trust block.
3. **A proposal or a pointer.** `propose_design` stores a proposal and pushes it to open pages over server-sent events
   (`GET /api/events`). The user's click is posted to `/api/proposals/:id`; `check_proposal` reads the answer.
   `show_user` pushes a pointer (a section, a sensitivity row, a temperature view, probes or a playback time) over the
   same stream. It is not stored, and the page does not move until the user clicks Show me.
4. **Long work.** An optimization or a CFD check is a job with an id. The call returns the id when the job outlasts
   it, and the client polls.
5. **A CFD check.** The server writes the case under `cfd/runs/job-<id>`, starts the container, stops the run when it
   converges and compares the result with the engine on the same sink.

SU2 is not part of the running app. Only the pin-fin validation scripts use it (`server/su2/pins2d.js`, `cfd/su2`).

### Storage

State that should outlive a restart is in `data/analysis.db` (WAL mode), in four tables:

| Table | Holds |
| --- | --- |
| `designs` | The user's saved designs, unique by name, with the metrics as solved when saved |
| `screen` | The design last on screen (one row) |
| `proposals` | Agents' proposals and the user's answers (newest 200 kept) |
| `jobs` | CFD checks and optimizations with their requests and results (newest 200 kept) |

Schema migrations run in order at start-up and are counted in `PRAGMA user_version`. A job that was queued or running
when the server stopped is marked failed at the next start. CFD case files stay on disk for the newest checks only
(`CFD_KEEP`, about 80 MB each); the stored result holds everything the page and the agents read, and the page shows
the last finished check again when it opens. The design being edited is also kept in the browser's local storage.

## Physics model

The method was chosen in [docs/thermal-solver.md](docs/thermal-solver.md), a study of what solves a heat sink
accurately on a laptop. It sets out three tiers that share one design and check each other.

| Tier | What | Where | Cost on the M5 | Role |
| --- | --- | --- | --- | --- |
| 0 | Closed-form resistance chain (`tier0.js`) | In the engine, with each solve | Negligible | A check beside Tier 1 for a centred source on a ducted plate sink in air |
| 1 | Reduced-order conjugate heat transfer model (`src/engine/thermal`) | Web worker and server threads | Default sink, 10,989 unknowns: steady 0.15–0.2 s, 400 transient steps 0.9 s | The interactive engine and the agents' solver |
| 2 | OpenFOAM in Docker (`server/cfd`) | A container per run | One channel, 47k cells: about 7 s. An open sink in its duct, 200–400k cells: one to three minutes | An independent check of Tier 1, and the source of its calibration |

Through the server's pool a batch runs at about 66 designs a second on the coarse grid and 15 on normal.

Tier 1 in brief:

- **Solid.** Conduction in the base on a 3D finite-volume grid and in every fin (plate and strip fins as 2D sheets,
  pins as 1D rods), each fin's root joined to the base cells under it.
- **Coolant.** Streams along the flow, marched cell by cell with a coupling that is exact for a wall at one
  temperature. Properties follow the local temperature (fits to CoolProp). The transient includes the coolant's heat
  capacity.
- **Heat transfer and pressure drop.** Published correlations per fin type: a recalibrated developing-laminar
  composite and Gnielinski for plate channels, Manglik & Bergles for offset strips, Žukauskas (staggered) and Martin &
  Gnielinski (in line) for pin banks with Gaddis & Gnielinski's friction. Sources, ranges and formulas are in
  [docs/thermal-solver.md §4.4](docs/thermal-solver.md#44-correlations).
- **Open sinks.** A two-path bypass model with the wake's suction on the fins' exit, heat shed from the sink's
  outside faces, and leakage over the fin tips. See [docs/bypass.md](docs/bypass.md).
- **Solution.** Solid, coolant and their coupling in one sparse system, solved by BiCGSTAB with ILU(0) and a few
  property passes. The transient is BDF2.
- **Calibration.** The plate-channel model was corrected against conjugate CFD in three places, with two constants
  fitted on half the cases. See [docs/calibration.md](docs/calibration.md).

Tier 2 in brief:

- **Channel check.** `chtMultiRegionSimpleFoam`, laminar, on one channel of a ducted plate-fin sink heated evenly over
  its base, with air or a liquid. A finer mesh of about 150k cells is optional.
- **Open-sink check.** `simpleFoam` with k-ω SST on the whole sink in its duct, flow only: the share of air through
  the fins and the pressure drop across the sink, against the engine's bypass split.
- **Half sink.** The whole sink with its real sources, half of it by symmetry, to check spreading. The validation
  scripts use it; the page's check does not.
- **Build.** OpenCFD's `develop` branch, built for arm64, with two project patches. A residual stop across all regions
  ends runs 5–9× sooner with the same answer and is what the app uses. SIMPLEC for the conjugate solver is not ready
  and is not enabled. Measurements are in [docs/openfoam-speed.md](docs/openfoam-speed.md).

What the as-built engine implements, where it deviates from the specification and what is not built is in
[docs/thermal-solver.md §10](docs/thermal-solver.md#10-implementation-status-tier-1-srcenginethermal).

## Verification and validation

Verification asks whether the engine solves its own equations correctly. Validation asks whether those equations match
measurements and independent CFD. Both run in `npm test`. The validation tests read reduced CFD results kept in
`cfd/runs/calibrate/*.json`, so they need no Docker.

### Verification

`test/thermal.test.js`. Labels in brackets are the case numbers of
[docs/thermal-solver.md §5.1](docs/thermal-solver.md#51-analytic-and-numerical-reference-cases-must-pass-in-ci).

| Check | Against | Tolerance |
| --- | --- | --- |
| Linear solver | A non-symmetric advection–diffusion network | Residual to 1e-11 |
| Coolant cell (A4) | The exact exponential solution for a wall at one temperature | Every NTU |
| Energy (A3) | Heat carried out equals power in, every fin type, air and water | 1e-6 |
| Grid | The normal grid against the fine grid | 1% |
| Fin | A plate fin's efficiency against tanh(mL<sub>c</sub>)/(mL<sub>c</sub>) | 0.02 |
| Transient (A2) | A near-isothermal sink against lumped capacitance | τ within 3%; the run ends at the steady answer |
| Laminar channels (A5, A6) | A boundary-layer benchmark table; the fully developed limits | 2% of the table |
| Properties (A9) | CoolProp spot values | 4 significant figures |
| Correlations (A10) | Gaddis & Gnielinski's ξ, Manglik & Bergles's j and f, Incropera's tube-bank example | Published check values |
| Tier 0 | The closed-form chain against Tier 1, centred source on a ducted plate sink | 15% |
| Fan, bypass | The operating point on the fan curve; more bypass for denser fins | — |

### Validation

| Reference | What it tests | Agreement | Evidence |
| --- | --- | --- | --- |
| Teertstra et al. (2000), a measured ducted plate-fin sink, through their model (2.1% RMS of their data) | Plate fins, air, ducted | −0.7% to +1.7% over 2–8 m/s | [docs/validation.md](docs/validation.md) E1, [docs/calibration.md](docs/calibration.md) §3 |
| OpenFOAM, 35 conjugate channels (air to a Pr 50 glycol; copper and aluminium) | The calibrated plate-channel model | Fitted on half; the held-out half within −3.3% to +1.2% on base rise | [docs/calibration.md](docs/calibration.md) §2 |
| OpenFOAM, cases outside the fit: four air channels, a water cold plate, the half sink with its real source | Channels, liquids, spreading | −1.2% to +0.7% on temperature rise | [docs/calibration.md](docs/calibration.md) §3 |
| Butterbaugh & Kang (1995) and Hossain (2006), wind tunnel measurements of open sinks, 44 and 20 points | Bypass: thermal resistance | Penalty for opening the duct: rms 0.028 and 0.029 K/W. Absolute resistance reads about 11% low | [docs/bypass.md](docs/bypass.md) |
| OpenFOAM duct CFD of those two sinks | Bypass: flow split, pressure drop, heat | Split: mean +1.8%, rms 7.4% and mean +0.4%, rms 4.3%. Mixed-out pressure drop within about 20% typically, 28% at worst | [docs/bypass.md](docs/bypass.md) |
| SU2, 2D periodic pin cells, Re<sub>D</sub> ≤ 150 | Pin-bank friction and Nusselt number | Staggered Nu within 9% of Žukauskas at Re<sub>D</sub> 50–150. The cell's friction is 33–41% above Gaddis & Gnielinski, staggered | [docs/pins.md](docs/pins.md) |
| Brute-force enumeration of the lattice | The optimizer | 36 of 36 steady and 14 of 15 transient problems matched | [docs/optimization.md §7](docs/optimization.md#7-checks) |

The original, pre-calibration comparisons (mesh studies, the airflow and fin-count matrix) are kept in
[docs/validation.md](docs/validation.md) with a note on what changed.

### Stated accuracy

Each result carries the expected error for its kind of sink (`expected` in `src/engine/thermal/correlations.js`). These
are expected deviations from a careful experiment, not bounds.

| Case | Thermal resistance | Pressure drop |
| --- | --- | --- |
| Plate fins, ducted, laminar, inside the calibrated range | ±5% | ±15% |
| Plate fins, ducted, laminar, outside it | ±10% | ±15% |
| Plate fins, transitional | ±25% | ±25% |
| Plate fins, turbulent | ±15% | ±15–20% |
| Plate fins, still laminar above Re<sub>Dh</sub> 2300 behind a smooth inlet | ±15% | ±20% |
| Offset strip fins | ±20% | ±20% |
| Round pin fins | ±15–20% | ±25–30% |
| Open sinks (bypass) | ±15–25% | ±20% |

The calibrated range is defined in [docs/calibration.md](docs/calibration.md#the-range-and-what-the-page-says).

### The trust block

Every solve, on the page and over MCP, returns a trust block (`server/report.js`):

| Field | Meaning |
| --- | --- |
| `expected` | The expected error from the table above |
| `spread` | Thermal resistance between the model's alternatives: isothermal against uniform-flux walls, with and without tip leakage for an open sink, Žukauskas against Martin & Gnielinski for pins |
| `closedForm` | The Tier 0 result and whether the design is in its range |
| `correlation` | The correlation used |
| `flags` | Every correlation that is outside its range |

The optimizer reports a gain smaller than the expected error as a tie and says which limits hold across it
([docs/optimization.md §6](docs/optimization.md#6-what-the-solvers-error-does-to-the-answer)).

## MCP interface

Seventeen tools, defined in `server/mcp.js`. `describe_model` returns every setting, limit, metric and the optimization
syntax, so a client needs no other documentation.

| Group | Tools | Notes |
| --- | --- | --- |
| Model | `describe_model` | Settings, choices, metrics, accuracy |
| Evaluate | `evaluate_design`, `evaluate_designs`, `sweep_setting`, `compare_fin_types` | Up to 64 designs a batch and 41 values a sweep; a sweep with no values runs half to double the setting, as the page's curve. `compare_fin_types` gives this design and each type at its default sizes on one grid. `evaluate_design` also returns the hottest and coolest points, up to 16 probes and, on request, the transient run |
| Sensitivity | `sensitivity` | Moves each setting a step either way (default 10%) and ranks the settings by the gain in any quantity (default the hottest source). Returns both sides' changes in every quantity and the slope per unit of the setting |
| Optimize | `optimize_design`, `pareto_front`, `check_optimization`, `cancel_optimization` | Up to 8 variables. Objectives and constraints on steady metrics, the transient run or settings. Trade-off fronts of two or three objectives |
| The user's designs | `list_designs`, `current_design`, `propose_design`, `check_proposal` | Read the saved designs and the design on screen; propose a design to the user |
| The user's page | `show_user` | Point the user at part of their page with a note. The page goes there when they click Show me |
| CFD | `run_cfd_check`, `check_cfd` | Queue a Tier 2 check and read its comparison |

The search method, its budgets and its checks against brute force are in
[docs/optimization.md](docs/optimization.md).

## Design decisions and trade-offs

| Decision | Reason | Cost |
| --- | --- | --- |
| A reduced-order model is the engine; CFD is a check | CFD takes seconds to hours, which rules it out for an interactive page and for searches of hundreds of designs | Accuracy is set by correlations. Geometry is limited to the fin types above. Outside a correlation's range the result is flagged, not corrected |
| The same engine files run in the browser and on the server | An agent gets the page's numbers, and the tests run under Node without a browser | The engine must stay plain JavaScript with no DOM, Node or native dependencies |
| The page solves in its own worker, not on the server | No round trip on each change | The server needs the page to report its design before `"current"` resolves |
| The model is calibrated against the project's own CFD, fitted on half the cases and checked on the rest | CFD can isolate one modelling error at a time, which the available measurements cannot; the held-out half tests the fit | The calibrated range is narrow (laminar, ducted plate fins) and the CFD is laminar with constant properties |
| OpenFOAM's `develop` branch with two patches, not a release | The patches, and tests of other people's, are only useful against the code that becomes the next release | A build of over an hour, and a moving base: the documented measurements are from commit `0d268a7ddd` |
| Slow on purpose. An optimization holds two solves in flight (four at most), and only one optimization runs at a time. CFD runs one job at a time on 4 processes under a `--cpus` limit | Nothing here is urgent, and the laptop should stay cool. Eight MPI processes were slower than four on this machine | Wall time. Batches and sweeps still use the whole pool |
| Long work is a job polled by id; the MCP transport is stateless | No session state on the server, and a restart loses nothing that had finished | No progress notifications; a client must poll |
| SQLite through `node:sqlite` | No database service to run and no native module to build | One process and one machine. It sets the minimum Node version |
| The app container starts CFD containers through the host's Docker socket | Each CFD run is already a short-lived container; the app image stays small | The container controls the host's Docker: see [Security model](#security-model). Case files must live on a named volume, because the daemon resolves bind-mount paths on the host (`caseMount` in `server/cfd/run.js`) |
| Docker Compose, not Kubernetes | One machine and one user; a control plane would run all the time for nothing | No scheduling, scaling or rollout tooling |
| Expressions from agents go through a hand-written arithmetic parser (`server/expr.js`) | Agent text is never evaluated as code | Only arithmetic and eight functions are available |
| Reduced CFD results are committed; the raw runs are not | The validation tests rerun without CFD, and the raw runs are gigabytes | Reproducing the raw evidence means rerunning the CFD |

## Security model

The app assumes one trusted user on their own machine. As it runs by default it has no authentication, no TLS and no
rate limiting. [Hosted mode](#hosted-mode) is the start of the other case: `/mcp` behind sign-in, for a service on
the internet.

- **Binding.** The server listens on `127.0.0.1` unless `HOST` says otherwise. In the container it listens on
  `0.0.0.0`, and Compose publishes the port on `127.0.0.1` only. Setting `HOST=0.0.0.0` outside the container, or
  removing `127.0.0.1:` from `docker-compose.yml`, exposes an unauthenticated API to the network.
- **`/api` and `/mcp`.** The `Host` header must name this machine, and an `Origin` header, when present, must be
  `localhost`, `127.0.0.1` or `[::1]` (`server/local.js`). This blocks DNS rebinding and requests from other sites'
  pages, including a form that would start a CFD run. It also means the app refuses requests addressed to any other
  host name, even with `HOST` widened. `/mcp` accepts only `POST`; JSON bodies are limited to 1 MB.
- **What an agent can do.** Tools cannot change the user's design or saved designs. `propose_design` shows a design
  that the user loads or dismisses, and `show_user` shows a note that the user follows or dismisses. Agents can start compute: optimizations and CFD checks, queued as described under
  [Design decisions](#design-decisions-and-trade-offs). An optimization is capped at 2,000 solves and 900 s. Inputs are
  validated by zod schemas and by the design model's limits.
- **The Docker socket.** With `/var/run/docker.sock` mounted, a process in the app container can start any container
  with any mount, so a compromise of the app is a compromise of the Docker host. The mitigations are the loopback
  binding, the unprivileged `node` user (which joins group 0 to reach the socket, since Docker Desktop makes it
  root-owned with mode 660), and CFD containers started with fixed arguments from a fixed image, with the OpenFOAM
  volume read-only. Without the socket mount everything except the CFD check works; remove the mount if the check is not
  needed.

### Hosted mode

Setting `AUTH_ISSUER` (with `MCP_URL`) turns the server into the hosted one (`server/auth.js`). It is a first stage:
sign-in works, and each user's saved designs are the only thing stored.

- **`/mcp` is an OAuth 2.1 resource server**, as the MCP authorization specification has it. The server signs no one
  in. An authorization server does, and every request must carry an access token it issued: signed by the issuer's
  published keys (RS256 only), from that issuer, unexpired, an access token and not an ID token, with this server's
  MCP URL as its audience (RFC 8707, so a token issued for another API is refused) and, when `AUTH_SCOPE` is set, that
  scope. The checks are the MCP SDK's middleware with `jose` verifying the signature; the keys are fetched from the
  issuer and cached.
- **How a client finds the sign-in.** A request without a valid token gets `401` with a `WWW-Authenticate` header
  naming the protected resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp`, which names the
  authorization server. A token without the scope gets `403`.
- **The authorization server it is built for** is an Amazon Cognito user pool set up as Cognito's own guide for MCP
  clients describes: managed login, a resource server whose identifier is the MCP URL, and dynamic client
  registration open for the authorization-code grant, so an MCP client registers itself, signs the user in and gets
  a token bound to this server. Nothing here is specific to Cognito beyond its `token_use` claim, which is checked
  when present.
- **What a signed-in caller gets:** the stateless tools (`describe_model`, `evaluate_design`, `evaluate_designs`,
  `sweep_setting`, `sensitivity`, `compare_fin_types`), with a design given as an object or `"default"`. The tools
  that read or write the local user's state or start long work (the page link, proposals, the optimizer, the CFD
  check) are not offered, and the page's routes under `/api` answer `404`, because the local store holds one user's
  data and has no notion of whose it is.
- **Saved designs, per user** (`server/library.js`), when `TABLE_NAME` is set. A signed-in caller also gets
  `list_designs`, `save_design` (solves the design and saves it with its metrics) and `delete_design`, and may pass
  `"saved:<name>"` as a design to any tool. A library belongs to the token's `sub`: the table's partition key is the
  user, so no request can name another user's designs. A name is unique per user in any case; saving over one needs
  `replace`; a user keeps up to 100 designs of up to 100 kB each. Unlike the local server, where an agent can only
  propose, an agent here writes to the user's library, because there is no page link yet for the user to answer on:
  the tools' descriptions tell it to save or delete only when the user asks. The table is DynamoDB's
  (`infra/lib/data-stack.js`); `TABLE_NAME=:memory:` keeps the libraries in the process, for a local run.
- **The user pool** is made, inspected, swept of registered clients and deleted by `infra/user-pool.sh` (AWS CLI 2.40
  or later). It makes a test pool: open sign-up, open registration, no rate limit on the registration endpoint.
- **How far it has been tested.** Against tokens signed in the test suite; and against a live pool made by that
  script, with the server on `localhost`: the MCP SDK's own client followed the `401` to the metadata, found the pool
  through its OpenID discovery document (which lists the registration endpoint and S256), registered itself with the
  scope from the challenge, and was sent to the pool's sign-in page with PKCE and the `resource` parameter. Not yet
  tested then: a person signing in. Since: Claude Code, pointed at that server, registered itself, signed a new user
  up through the pool's page and called the tools with the pool's token (2026-11-16). Not tested: Claude on the web
  or desktop and ChatGPT (they need a public HTTPS address), Codex, and the saved designs against DynamoDB itself
  (`test/library.test.js` runs on the in-memory table unless `LIBRARY_TEST_TABLE` names a real one).
- **The deployment** is a CDK app in `infra/` (its own package: `npm install` there), in three stacks: Data (a
  DynamoDB table keyed by user, billed per request, and a files bucket), Api (this server as one Lambda function,
  from the container image of `infra/lambda.Dockerfile` behind the AWS Lambda Web Adapter, so the server that runs
  on a laptop is the one that runs there) and Site (the built page in S3 behind CloudFront, which sends `/mcp`,
  `/api/*` and the sign-in metadata on to the function, uncached). `npm run check` in `infra/` synthesizes the
  templates and holds them to what the service depends on. It has been synthesized, and the image built and run
  locally as Lambda would run it (read-only disk, hosted mode); it has not been deployed.
- **Not done:** the page's own sign-in (so the page can't yet show or save to the user's library), per-user rate
  limits, long work as jobs, a rate limit on the registration endpoint, and clearing out unused registered clients
  on a schedule.

## Configuration

Environment variables read by the server:

| Variable | Default | In the image | Meaning |
| --- | --- | --- | --- |
| `PORT` | `3100` | `3100` | The listening port. In Compose it sets the published host port only |
| `HOST` | `127.0.0.1` | `0.0.0.0` | The listening address |
| `DATA_DIR` | `./data` | `/data` | The directory holding `analysis.db` |
| `NODE_ENV` | unset | `production` | `production` serves `dist/`. `npm start` sets it through the `--production` flag |
| `CFD_KEEP` | `5` | `5` | How many CFD case directories to keep (at least 1) |
| `CFD_RUNS_VOLUME` | unset | `analysis-cfd-runs` | The named volume that holds `cfd/runs` when the server runs in a container. Unset, cases are bind-mounted from their own path |
| `SOLVER_THREADS` | cores less two, at most 8 | | The size of the solver thread pool. Set where the machine is the server's alone (the Lambda function sets 2) |
| `AUTH_ISSUER` | unset | unset | Set: [hosted mode](#hosted-mode). The authorization server's issuer, exactly as its tokens' `iss` (Cognito: `https://cognito-idp.<region>.amazonaws.com/<user pool id>`) |
| `MCP_URL` | unset | unset | Required with `AUTH_ISSUER`: the public URL of `/mcp`, exactly as a user enters it in their client. Every token must be issued for it |
| `AUTH_JWKS_URI` | `<issuer>/.well-known/jwks.json` | | Where the issuer publishes its signing keys |
| `AUTH_SCOPE` | unset | unset | A scope every token must carry (Cognito: `<resource server identifier>/<scope name>`) |
| `TABLE_NAME` | unset | unset | Hosted mode only: the DynamoDB table (keys `pk`, `sk`) that holds each user's saved designs, read with the environment's AWS credentials; `:memory:` keeps them in the process. Unset, hosted mode saves nothing |

`.mcp.json` names port 3100; change it together with `PORT`.

Variables read by scripts only: `JOBS` (`cfd/openfoam/build.sh`, compile jobs, default 6), `ITERATIONS`
(`validation/bypass-heat.js`) and `CFL` (`validation/su2-pins-friction.js`).

Fixed names:

| Name | Kind | Holds |
| --- | --- | --- |
| `analysis-data` | Compose volume | The SQLite file |
| `analysis-cfd-runs` | Compose volume | CFD case directories, shared by the app and the OpenFOAM containers |
| `openfoam-develop` | Docker volume | OpenFOAM's source and build |
| `analysis/openfoam-build` | Image | The OpenFOAM toolchain |
| `analysis/su2` | Image | SU2 and gmsh |

## Repository layout

```
server.js                 Express: Vite in development, dist/ in production, /api, /mcp
server/
  mcp.js, study.js        MCP tools and the handlers behind them
  report.js               A solve's result as an agent reads it, with the trust block
  optimize.js, optimizer.js, expr.js   The optimization jobs, the search, the expression parser
  pool.js, solve-worker.js             The solver thread pool and its lanes
  screen.js, designs.js   The page link (screen, events, proposals, pointers) and the saved designs
  db.js                   The SQLite store
  local.js                The local-only guard on /api and /mcp
  auth.js                 Hosted mode: access-token checks and the protected resource metadata
  library.js              Hosted mode: each user's saved designs (DynamoDB, or in memory)
  cfd/                    OpenFOAM cases (channel, half sink, duct), the runner, the comparison, the job queue
  su2/                    The SU2 pin-cell case (validation only)
src/
  main.jsx, Pages.jsx     The entry point; pages by address, the navbar, the Settings drawer
  engine/thermal/         The solver: mesh, properties, correlations, assembly, sparse solver, Tier 0
  lib/thermal/            The design model, settings, geometry, probes and sensitivity shared by the page and the server
  lib/draw/               Canvas drawing: the 3D sink, sections, the CFD pictures
  features/thermal/       The Thermal page: field views, charts, settings, the CFD check
  features/agent/         An agent's proposal and pointer cards
  features/settings/      The Settings drawer
  components/, styles/    Layout, UI and chart components and the design system, shared with the sibling
                          suspension project (copied, not imported)
  state/                  zustand stores; solver.js runs the worker
  hooks/                  React hooks (canvas, drawer, element width, theme)
  workers/thermal.js      The solver's web worker
test/                     node:test suites
validation/               Scripts that compare the solver with published results and CFD
tools/                    Exact duct solutions (ductNu.js, ductConjugate.js) and the study's benchmark scripts
cfd/
  openfoam/               The OpenFOAM build: Dockerfile, build and branch scripts, the two patches
  su2/                    The SU2 build and run script
  runs/                   CFD case directories (ignored by git, except the reduced results in calibrate/*.json)
docs/                     Method, calibration, validation and measurements
infra/                    The hosted service on AWS: a CDK app (bin/app.js, lib/*-stack.js, check.js), the Lambda
                          image (lambda.Dockerfile) and the Cognito user pool's script (user-pool.sh)
data/, dist/              The SQLite file and the Vite build (both ignored by git)
Dockerfile, docker-compose.yml   The app's image and deployment
.github/workflows/ci.yml  Lint, tests, build and the image on every push and pull request
```

## Testing

`npm test` runs fourteen files with `node:test`: 92 tests, none of which needs Docker. Run one file at a time
(`node --test --test-concurrency=1`) the suite takes about two minutes; most of that is `test/validation.test.js`,
whose longest test takes about 54 s.

| File | Covers |
| --- | --- |
| `test/thermal.test.js` | [Verification](#verification) of the engine |
| `test/validation.test.js` | [Validation](#validation) against published results and stored CFD results |
| `test/optimizer.test.js` | The search and the expression parser on problems with known answers, without the solver |
| `test/optimize.test.js` | The optimization tools on the real solver, against every point of a lattice |
| `test/mcp.test.js` | The MCP tools through the SDK's in-memory client |
| `test/store.test.js` | The store across restarts, and the pruning of CFD case directories |
| `test/probe.test.js` | Probes and extremes on every fin type |
| `test/sensitivity.test.js` | The settings moved for each kind of design, their steps and limits, the ranking, and one setting's range |
| `test/local.test.js` | The local-only guard on `/api` and `/mcp` |
| `test/auth.test.js` | [Hosted mode](#hosted-mode) over HTTP against a key made in the test: the challenge and metadata, which tokens get in, and that a signed-in caller gets the stateless tools and no stored state |
| `test/library.test.js` | Hosted mode's saved designs: one user's library against a table (names in any case, replacing, the limits), and over `/mcp` as two signed-in users, where neither reads, uses or deletes the other's |
| `test/duct.test.js`, `test/foamField.test.js` | The open-sink CFD mesh definition and the OpenFOAM field reader, without running CFD |

CI (`.github/workflows/ci.yml`) runs lint, the suite and the production build on Node 24 for every push to `main` and
every pull request, and builds the Docker image. The React components have no automated tests, and the routes under
`/api` are tested only through the store and the guard, not over HTTP.

### Validation scripts

These regenerate the evidence behind the documents. They run on the host, not in the app container. The CFD scripts
are long and use several cores.

| Script | Purpose |
| --- | --- |
| **No Docker** | |
| `node validation/teertstra.js` | The solver against Teertstra et al.'s sink |
| `node validation/bypass.js` | Open sinks against the two wind tunnel studies |
| `node validation/calibration-check.js` | The calibrated solver against every independent reference |
| `node validation/conjugate-fit.js` | The calibration fit and its per-channel check |
| `node validation/bypass-cfd.js [base\|fine] [--src bk\|h06]` | The stored duct CFD against the solver's bypass split |
| `node validation/optimize-check.js [steady] [transient] [three]` | The optimizer against brute force (about eight minutes in all, two solves at a time) |
| `node tools/ductNu.js` | Fully developed Nusselt numbers for a duct with any walls heated, checked against Shah & London |
| `node tools/ductConjugate.js` | The fully developed conjugate cross-section against the solver's one-h assumption |
| **OpenFOAM** (Docker and the develop build) | |
| `node validation/cfd-channel.js [base\|fine\|both]` | One channel at two meshes against the solver |
| `node validation/cfd-matrix.js` | The same over airflow and fin count |
| `node validation/cfd-liquid.js [base\|fine\|both]` | A water-cooled copper cold plate |
| `node validation/cfd-sink.js [base\|fine\|both]` | The half sink with its real source: spreading |
| `node validation/cfd-calibrate.js iso\|real` | The calibration sweeps |
| `node validation/cfd-duct.js [base\|fine] [filter] [--src bk\|h06]` | Open sinks in each of their studies' ducts, flow only |
| `node validation/bypass-heat.js [src CB CH V …]` | Duct CFD with heat against the solver at the CFD's own split |
| `node validation/foam-speed.js channel\|sink` | How fast OpenFOAM converges and what speeds it up |
| `node validation/develop-check.js` | The CFD cases on the develop build: stock against the patches |
| `node validation/implicit-repro.js develop\|mrtest` | A reproducer for OpenFOAM's implicit energy coupling |
| **SU2** (Docker and the `analysis/su2` image) | |
| `node validation/su2-pins2d.js [Re] [staggered\|inline]` | A periodic pin cell against a 10-row bank and the correlations |
| `node validation/su2-pins-friction.js [staggered\|inline] [a@Re[~dp] …]` | The cell across pitches and Reynolds numbers |
| **Running server** | |
| `node validation/mcp-smoke.js` | The MCP tools end to end against `npm run dev` |

## Limitations and known gaps

Model:

- One sink with a rectangular base, one solid material and forced flow along the fins. No natural convection,
  radiation, two-phase cooling or system-level flow.
- Offset strip fins rest on Manglik & Bergles's correlation and its check values; there is no comparison with data or
  CFD.
- Pin fins have no measured data to check against, and the 2D CFD cell covers low Reynolds numbers only. The range
  the default pin sink works in (Re<sub>D</sub> 400–1300) rests on published correlations alone
  ([docs/pins.md](docs/pins.md)).
- Open sinks: the offset in absolute thermal resistance against the wind tunnels is unexplained, the CFD and the wind
  tunnels disagree on tip leakage, and one wake constant cannot follow the split's trend with speed
  ([docs/bypass.md](docs/bypass.md)).
- Transitional and turbulent channels are not calibrated. No transient measurement or transient CFD checks the
  warm-up.
- Liquids: one flow split by stream area, with no port or manifold losses.
- Not built: thermal impedance (Z<sub>th</sub>) export, lumped source nodes, tabulated fan curves and multiple fans,
  flared fins, square, elliptical and short pins.

CFD check:

- Pins and strips are refused, as is a flow set by a fan or pump curve.
- The open-sink check does not solve heat.
- Neither patch has been submitted upstream.
- The OpenFOAM build follows a moving branch and is not pinned to a commit.

Engineering:

- No LICENSE file. `package.json` marks the package private.
- No contribution guide and no changelog.
- No tests for the React components, no HTTP tests of the `/api` routes, and no end-to-end test of the page.
- No authentication as it runs by default; [hosted mode](#hosted-mode) checks tokens but stores nothing per user
  yet ([Security model](#security-model)).
- The suite and the app's image are checked on Linux x86-64 in CI; the CFD runs only on the arm64 M5. The OpenFOAM
  and SU2 images are set up as arm64 builds.

## Further documentation

| Document | Contents |
| --- | --- |
| [docs/thermal-solver.md](docs/thermal-solver.md) | Method selection, the Tier 1 specification, expected accuracy, the laptop-against-commercial assessment (§7) and the implementation status (§10) |
| [docs/calibration.md](docs/calibration.md) | How the plate-channel model was calibrated against CFD, and the held-out checks |
| [docs/validation.md](docs/validation.md) | The solver against Teertstra et al. and against OpenFOAM: mesh studies, a cold plate, the half sink |
| [docs/bypass.md](docs/bypass.md) | Open sinks: the bypass split, the outside's heat and tip leakage against wind tunnels and duct CFD |
| [docs/pins.md](docs/pins.md) | Pin fins by SU2: the periodic cell, friction and Nusselt number against the correlations |
| [docs/optimization.md](docs/optimization.md) | The optimization problem, the search, budgets, error handling, checks against brute force and the tool reference |
| [docs/openfoam-speed.md](docs/openfoam-speed.md) | Where OpenFOAM's time goes on these cases and what the patches change |
| [docs/upstream-tests.md](docs/upstream-tests.md) | Tests of OpenFOAM's open merge requests on these cases |
| [docs/upstream-drafts.md](docs/upstream-drafts.md) | Unposted draft text for OpenFOAM's issue tracker |
| [cfd/openfoam/README.md](cfd/openfoam/README.md) | The OpenFOAM build, the two patches and how to move to a newer `develop` |
| [tools/benchmark/README.md](tools/benchmark/README.md) | The Python scripts that regenerate the specification's benchmark tables |
