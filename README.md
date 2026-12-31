# Analysis Hub

**[Try it in your browser](https://cobell206.github.io/analysis-hub/)**, no install needed.

Mechanical design calculators that run in the browser: heat sinks, [beams](#beam-calculator) and
[fasteners](#fastener-calculator), with a CFD page and saved projects when run with its server. Agents can use the same
solvers over the Model Context Protocol (MCP).

The heat sink tool, the first and largest, tests how much thermal analysis a laptop can do with open tools, compared
with commercial packages (ANSYS Icepak, FloTHERM, 6SigmaET, COMSOL). It solves a conjugate heat transfer model of the
sink on every change, and an open-source CFD check runs in Docker. Every result states how far it can be trusted, and
the evidence behind that statement is in this repository. The comparison with commercial software, and what still needs
it, is in [docs/thermal-solver.md §7](docs/thermal-solver.md#7-what-a-laptop-can-do-and-what-needs-paid-software).

The beam calculator at `/beam` is a closed-form tool of a different kind: exact bending theory, with nothing to
calibrate. The fastener calculator at `/joints` is closed form too: a preloaded bolted joint or a pinned joint, every
way it can fail checked on its own.

Version 0.1.0 runs locally for one user or in hosted mode with sign-in. Timings are from an Apple M5 laptop
(10 cores, 16 GB, arm64).

![The Heat sink page: the sink's temperature field in 3D with the air's flow lines and its hottest and coolest points
marked, the headline numbers, the four fin types with their peak temperatures, and the charts below](docs/images/thermal-page.jpg)

## Contents

- [Quick start](#quick-start)
- [What it models](#what-it-models)
- [Projects](#projects)
- [Stress in a part (FEA)](#stress-in-a-part-fea)
- [Beam calculator](#beam-calculator)
- [Fastener calculator](#fastener-calculator)
- [Architecture](#architecture)
- [Physics model](#physics-model)
- [Verification and validation](#verification-and-validation)
- [MCP interface](#mcp-interface)
- [Design decisions and trade-offs](#design-decisions-and-trade-offs)
- [Security model](#security-model)
  - [Hosted mode](#hosted-mode)
  - [Billing](#billing)
  - [AWS deployment](#aws-deployment)
- [Configuration](#configuration)
- [Repository layout](#repository-layout)
- [Testing](#testing)
- [Limitations and known gaps](#limitations-and-known-gaps)
- [Further documentation](#further-documentation)
- [License](#license)

## Quick start

### Prerequisites

| Need | For | Notes |
| --- | --- | --- |
| Node.js 22.13 or newer | Everything | Set in `package.json` `engines`. |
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

### Stress solves (optional)

A STEP part's stress is solved in Docker too: Gmsh meshes it and CalculiX solves it. Two small images do the work, the
first shared with the CFD page's STEP import and built on `analysis/openfoam-build`:

```sh
sh cfd/openfoam/gmsh/build.sh   # analysis/openfoam-gmsh
sh fea/calculix/build.sh        # analysis/fea
```

`FEA_IMAGE` names another solver image. See [Stress in a part](#stress-in-a-part-fea) for what a result means.

### Connecting an MCP client

The local endpoint is `http://127.0.0.1:3100/mcp`. `.mcp.json` registers it under the name `heatsink` for clients
that read that file. For a signed-in client, use the configured `MCP_URL`. See [MCP interface](#mcp-interface) and
[Hosted mode](#hosted-mode).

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
  placed. Flow lines (on or off) illustrate the coolant's way through; they are not a flow solution. Beside it on a wide screen, a 2 × 2 of:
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
- **Optimization**: the best design under limits, from the optimizer the MCP tools run (`optimize_design`), over the
  page's solver, no CFD: a goal (the coolest, the lightest, the least pressure drop), the settings it may change
  (the fins' and base's sizes to start with, each from half to double its value) and limits on the other two (to
  start with: the source under its limit, and no more pressure drop or mass than now). It searches on the coarse grid
  and solves the winner again on the normal one, 10–30 s on the default sink; the page asks over `/api/optimize`, in
  the same queue as an agent's runs (`src/lib/thermal/optimize.js`, `src/features/thermal/ThermalOptimize.jsx`). The
  answer is shown as the other pages' optimizations are: the best, the designs the search found within the solver's
  expected error of it (as good: choose on what can be made), and this design, each one click to use, with what the
  run says about its limits and its gain.
- Save, beside the title, keeps the design in a [project](#projects). From agents: proposed designs, which the user
  loads or dismisses, and notes pointing at part of the page, which the page scrolls to and sets up when the user
  clicks Show me.

## Projects

What a user keeps is in projects, at `/projects`. A project holds calculations: heat sinks, beams and joints, each the
page's design with its headline results as solved when saved. A calculation's CFD checks are recorded under it as its
runs.

- **Saving.** Save, beside a calculator's title, asks for a project (one of the user's or a new one) and a name. The
  title row then names the project and the calculation, and Save is lit when the design has been edited since. The
  plus beside it puts the page back to a new design of no calculation.
- **The Projects page.** The projects, and the picked project's calculations: kind, name, results, when saved, and how
  many CFD checks. A calculation opens on its own page; if that page holds work no save has kept, it asks first.
  Projects and calculations are renamed and deleted here.
- **Deleting.** A deleted project or calculation is hidden, from agents too, and its name is free at once. It is
  listed under Deleted on the Projects page for 30 days and restored from there: a project comes back with
  everything in it, under `<name> (2)` if its name was taken meanwhile. After 30 days it is removed for good with
  its runs. Its files count as stored until then.
- **Organizations.** A project belongs to an organization: a company's account, or one person's own. Everyone has one
  of their own, with a first project in it. Members read and write its projects; an admin also manages members; an
  owner also makes owners, and an organization always keeps one. Projects are visible only to their organization's
  members. On a laptop the organization is named `Local`. The member operations are in `server/workspace.js`.
- **Tokens.** Each organization has a token balance and a ledger of changes, including holds for work.
  Nothing is charged yet.
- **Limits.** 100 projects to an organization, 100 calculations to a project, the newest 20 runs to a calculation,
  names of 48 characters, 200 kB of inputs. A run's case files may be deleted 30 days after it finishes (on this
  machine `CFD_KEEP` deletes them sooner); its record and results stay.

## Stress in a part (FEA)

The local server solves the stress in one solid from a STEP file: linear static, small movements, one material,
faces held perfectly still, forces and pressures spread evenly over faces, up to ten load cases. It is not on the
hosted server.

- **A part.** `POST /api/fea/parts` imports a STEP file, numbers its faces, groups them (`4 holes, Ø6.6, along z`) and
  suggests a mesh size. The newest 30 parts are kept, and any that saved work names.
- **A job.** `POST /api/fea/jobs` queues a study. One job solves at a time and never beside a CFD run. A waiting job
  tells its position, any job can be cancelled, and each mesh and solve may use 4 cores, 7 GB and 15 minutes. The job
  and its numbers are in the database. Its solved surfaces are files, kept for the newest 20 jobs. A job that a
  restart cuts short is marked failed.
- **Which stress counts.** A study solves on two meshes, the second 1.5 times finer throughout, round fillets and
  holes too. A peak has settled when the two agree within 5%. The factor is yield over the highest settled stress
  away from sharp inside corners (no real value there: it rises with every finer mesh) and from the edges of held faces.
  There is no factor when nothing settled, when a higher stress in the open has not, or when only one mesh was solved.
  Each case's notes say which, and how far from the held faces and sharp corners nothing is counted (three mesh sizes), where the highest stress is not known.

The routes are listed at the top of `server/fea/parts.js` and `server/fea/jobs.js`.

## Beam calculator

The Beam page (`/beam`) solves a straight beam of constant section in bending and shows the free-body diagram with its
reactions, and the shear force, bending moment, deflection and bending stress along the beam on one x axis, each
line's largest and smallest value marked where it is. Beside them are the factor of safety against yield, and the
stress distribution: the section shaded by its bending stress with the bending and shear stress through its depth
(at the largest moment and shear force, or at the crosshair). Under them is the hand calculation: what is given, in
one consistent set of units, then a line for each quantity with its textbook formula, the formula with the beam's
numbers in it, and the result, so the page can be checked on paper. The Fasteners page's hand calculation is the same
component (`src/components/calc/HandCalc.jsx`): the symbols, formulas, numbers, results and the equals signs between
them each line up down the tile. Between the two is the optimization: every
standard section solved under the beam's own loads, held to the design's two criteria (the required factor of
safety and a deflection limit, the length over a number; `src/lib/beam/optimize.js`) and ranked by one of three
objectives: mass; deflection for the mass (the sections that deflect less than every lighter one, since the least
deflection alone is just the largest section); or outer bounds (depth × width). It shows the best few that pass and
the nearest few that don't, each one click to use. It tries the whole catalog, so the best it names is the best
there is; like the solver, it checks no buckling. A beam with no load on it shows the loads to start from in place
of all this, beside its cross-section to scale with its mass and flexural rigidity. The inputs are in
Settings, which the page opens with when the window has room for it.

| Aspect | Options |
| --- | --- |
| Supports | Simply supported, cantilever, fixed both ends, fixed and propped, overhanging (two supports anywhere). The solver takes any list of pins and fixed ends, so continuous beams work through MCP |
| Loads | Any number of point loads, distributed loads (uniform or sloping, over any part) and moments; the beam's own weight on request |
| Section | Rectangular bar, round bar, round tube, rectangular tube, I-beam, channel, T-section, each from its own sizes; or a standard rolled I-section by name: 56 sizes of the European IPE, HEA and HEB series (`src/lib/beam/sections.js`), root fillets included |
| Material | Twenty-nine metals (structural, carbon and alloy steels, stainless steels, aluminium alloys, titanium, copper, brass, magnesium, ductile iron) with E, yield and density, or custom values. Yield is the specified minimum for the structural steel grades and a typical value for the rest |
| Units | Metric (mm, N, kN/m, N·m, MPa) or US (in, lbf, lbf/ft, lbf·ft, ksi). The design is stored metric; US is how it is shown and typed (`src/lib/beam/units.js`) |

**Method.** Euler–Bernoulli bending by the direct stiffness method (`src/engine/beam/index.js`). Nodes sit at the ends,
the supports and wherever a load starts, ends or acts, so the load between two nodes is at most a straight line. For
that the cubic beam element with consistent nodal loads gives the exact nodal deflections and slopes, and the shear,
moment, slope and deflection between nodes are integrated from each element's left end in closed form. Nothing is
approximated beyond the theory's own assumptions, and a solve takes well under a millisecond, so the page solves as it
renders with no worker. The bending stress is M·c / I at the extreme fibre; the shear stress is V·Q / (I·b), read
through the depth of the actual shape (`src/engine/beam/section.js`). The safety factor is the smaller of the yield
strength over the largest bending stress and the yield strength in shear (1/√3 of it, von Mises) over the largest
shear stress; the design names the factor it must reach (1.5 unless set), and the page marks a beam under it.

**Checks.** `test/beam.test.js` holds the solver to closed forms to rounding error (1 part in 10⁹): fourteen textbook
cases (one point or uniform load on a simple, cantilever, fixed and propped beam: Roark, Table 8.1; AISC Manual,
Table 3-23), a triangular load, couples, an overhang by statics, two equal spans by the three-moment equation,
superposition, self-weight, every section's properties and the shear stress of a bar, a round and a tube. Nine
standard sections across the three series are held to their published area, second moment and plastic modulus (within
0.3%), which checks both the catalog's sizes and the fillet geometry. The page
shows the same closed forms as the equations of a textbook case (`src/lib/beam/cases.js`).

**What it leaves out.** Small deflections, plane sections and a linear elastic material are assumed. Shear deflection,
buckling of any kind, stress concentrations and twisting are not modelled, and it is not a design-code check (no load
factors, no code limits; the safety factor is against first yield only, not fatigue or fracture). A result flags the
assumptions its design strains: bending or shear stress over yield, a beam shorter
than ten depths, a deflection over 1/20 of the length. For open shapes it also says, once, that sideways buckling of
the compression edge is unchecked.

## Fastener calculator

The Fasteners page (`/joints`) solves a bolted joint or a pinned joint, switched at the top of the page. It draws the
joint to scale (a bolted joint in section with its pressure cone, grip and engaged thread; a pinned joint along the
pin and face on, with its shear planes, the section beside the hole and the tear-out planes), and beside it the factor
of the check that governs and the joint's key numbers. Under them every way the joint can fail is a row: its demand,
its capacity, the factor between them and the factor it needs. A bolted joint also shows where the tightening torque
goes and the bolt's and the clamp's force against the axial load. Then the optimization: every single change a
designer can make to the joint (the next thread size up or down, the other pitch, the next grade, a bolt more or
fewer, the preload aimed at, a more exact way of tightening, lubricated threads, the length, the thread run to the
head, a washer; for a pin its diameter and its parts' sizes), each made alone and solved again
(`src/lib/joint/optimize.js`). A fastener has no one catalog to rank: what helps depends on the check that governs,
and a change that lifts one check can sink another, so each row gives the factor on the loads, the check that governs
and the factor at preload (the checks the bolt's own preload drives), one click to use. A change the joint can't be
solved with, or that moves neither factor, is left out. It is shown by the same ranking component as the Beam page's
lightest section (`src/components/calc/Ranking.jsx`). Last is the hand
calculation: what is given, then each formula, the formula with the joint's numbers in it, and the result.

| Aspect | Options |
| --- | --- |
| Threads | ISO metric coarse M1.6 to M36 and fine M8×1 to M36×3; Unified coarse and fine #4 to 1 in; or a custom diameter and pitch (`src/lib/joint/threads.js`) |
| Bolt grades | ISO 898-1 classes 4.6 to 12.9, stainless A2 and A4 in classes 70 and 80, SAE grades 2, 5 and 8, or custom strengths (`src/lib/joint/grades.js`) |
| Bolted joint | Two to seven plates, each with its own material and thickness. A nut clamps the full stack, or the last plate is tapped. Bolt length, standard or full thread, head bearing diameter and clearance hole. Any number of bolts sharing the loads equally |
| Tightening | To a share of the proof load, a torque or a preload, by a nut factor or by the friction in the threads and under the head, with the scatter of the way it is tightened (±5 % measured stretch to ±35 % a torque wrench on dry threads) |
| Loads | Bolted: an axial load that pulls the plates apart and a transverse load across their interfaces, shared equally or over a bolt pattern. Pinned: the load along the joint |
| Bolt pattern | A grid or a circle of bolts (any points through MCP) with the loads acting at one point, off the bolts' centre and above the joint's face: each bolt's tension and shear, drawn in plan, and the checks made on the most loaded |
| Pinned joint | A solid pin of any material or a slotted spring pin (ISO 8752, 1.5 to 20 mm), in double shear (a tongue between two ears) or single shear (two plates), with each part's thickness, width, edge distance and material, the hole's clearance and the gap |
| Materials | The beam page's twenty-nine metals, each with a tensile strength added (`src/lib/joint/materials.js`), or custom values |

The default is an M10 × 35 class 8.8 bolt through two 10 mm A36 plates. Its 26 mm of thread leaves a 9 mm shank.
With a nut, 15 mm projects past the 20 mm grip, above the model's 8 mm minimum for a full nut. With the last plate
tapped, the shank fits in the first plate, the effective grip is 15 mm, and the threads engage 10 mm. The tapped
plate's stripping factor is 1.76 (1.5 required). Both fastenings pass every check.

**Method, bolted** (`src/engine/joint/bolt.js`). Shigley's *Mechanical Engineering Design*, chapter 8: the bolt and
the plate stack are two springs. The bolt's shank and threaded length in the grip act in series, as do the plates'
30° pressure-cone frusta. With a nut, the grip covers all plates. With a tapped plate of thickness t₂, the effective
grip is h + min(t₂, d) / 2 (Table 8-7), where h is the thickness of the clamped plates and d is the bolt diameter.
The tapped plate supplies the modulus for its part of the grip. Engagement is min(L − h, t₂) for a screw of length L.
A longer screw can protrude through the plate. Of an axial load P the bolt takes C·P, with
C = k<sub>b</sub> / (k<sub>b</sub> + k<sub>m</sub>), and the plates lose the rest until they part. The
torque is T = F·(P/2π + μ<sub>t</sub>·d<sub>2</sub>/(2·cos 30°) + μ<sub>h</sub>·D<sub>m</sub>/2), the form of
ISO 16047, so the page can show how little of it stretches the bolt; a nut factor K is the same thing gathered into
one number, and one friction for both is backed out of it. The preload's scatter is carried through: yield while
tightening, bolt tension, bearing under the head and thread stripping are checked at the highest preload, separation
and slip at the lowest. With no scatter the factors are Shigley's own. A thread strips over the shear area of
FED-STD-H28 (ASME B1.1, Appendix B) at the 6g/6H limits of ISO 965-1, at 0.6 of its material's tensile strength, and
the page gives the engagement at which the screw breaks before either thread strips.

**Method, bolt pattern** (`src/engine/joint/pattern.js`). The bolts share the loads as a rigid plate would (Shigley,
section 8-12): the transverse load equally plus M<sub>z</sub>·r / Σr² at right angles to each bolt's radius from the
centroid, added as vectors; the axial load equally plus M<sub>x</sub>·y / Σy² and M<sub>y</sub>·x / Σx² from the
moments that tip the joint (the axial load off the centroid, the transverse load above the joint's face). A bolt the
moments would push on carries no tension. Every check then uses the largest tension and the largest shear, which may
be different bolts'.

**Method, pinned** (`src/engine/joint/pin.js`). Each failure against yield on its own: the pin in shear at its shear
planes and, in a clevis, in bending, M = (F/2)·(t<sub>ear</sub>/2 + gap + t<sub>tongue</sub>/4); each part in
bearing, in tension across the hole and in shear tear-out on the two planes of ASME BTH-1. A spring pin is checked
against the double shear load the standard makes it to carry.

**Safety factors.** Every check is capacity over demand. The checks on the applied loads (load factor, separation,
slip, bolt shear, stripping and every pinned check) must reach the design's required factor (1.5 unless set). The
checks the preload itself drives (yield while tightening, bolt tension, bearing under the head) must reach 1, because
the scatter is already in them. The check with the least factor against the one it needs governs.

**Checks.** `test/joint.test.js` holds the thread areas to Shigley's Tables 8-1 and 8-2 (within 0.4 %), the 6g/6H
limits of M10 to the ISO 965 tables (within 0.01 mm), the plates' stiffness to Example 8-2 (9.378 Mlbf/in) and to
the closed form for one material, and the pressure vessel of Example 8-4 to its stiffnesses, joint constant and three
safety factors (5.21 and 8.95 Mlbf/in, 0.368, 2.18, 1.16, 3.80). The scatter, the torque's parts, the shear plane,
stripping and every pinned check are held to the same formulas worked by hand, and every spring pin's load to the
standard's own rule (about 700 MPa on its tube section). A bolt pattern is held to Example 8-7 (16 kN at 425 mm on
four bolts: 21.0 kN on the near pair, 14.8 kN on the far), to equilibrium, and to the tipping loads by hand.

**What it leaves out.** Fatigue; preload lost to embedding and relaxation or changed by temperature; prying, bending
and plates too narrow for the pressure cone; gaskets; a nut's own threads (a standard nut of the bolt's class is
taken as stronger than the bolt). A bolt pattern is a rigid plate turning about the bolts' centroid: a flexible
bracket, or one that pivots on its edge, loads its far bolts more. For a pinned joint: the stress concentration at the hole,
splitting of the end on one plane, a pin's bending in single shear, press fits and contact stress in a loose hole.
Strengths are specified minimums for bolts and typical values for most materials, and a nut factor is rarely known
within 20 %. It is a designer's first check, not a design code.

## Architecture

The local server connects the calculators, agents and background jobs.

```
  Browser                                       MCP client (agent)
 ┌────────────────────────────────┐                    │
 │ React page   (src/features)    │                    │ POST /mcp
 │ zustand stores  (src/state)    │                    │ (Streamable HTTP, stateless)
 │        │ postMessage           │                    ▼
 │        ▼                       │  /api   ┌──────────────────────────────────────┐
 │ Web worker  (src/workers)      │◄───────►│ Express server  (server.js)          │
 │   engine: src/engine/thermal   │ REST,   │   /api  projects, screen, events,    │
 └────────────────────────────────┘ SSE     │         proposals, CFD jobs          │
                                            │   /mcp  tools  (server/mcp.js)       │
        the same ES modules                 │   thread pool  (server/pool.js)      │
  src/engine/thermal, src/lib/thermal ─────►│     engine: src/engine/thermal       │
                                            │   optimizer lane, CFD job queue      │
                                            └──────┬───────────────────┬───────────┘
                                                   │ Postgres          │ docker run --rm --cpus=N
                                                   ▼                   ▼
                                          data/projects       OpenFOAM container, one per run
                                          projects and        image  analysis/openfoam-build
                                          working state       volume openfoam-develop (read-only)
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
| FEA jobs | `server/fea/` | Imports a STEP part, meshes and solves it in a container on two meshes, and says which stresses settled. |
| Projects | `server/workspace.js`, `server/projects.js` | Organizations, projects, calculations and runs, and their routes. |
| Storage | `server/pg.js`, `server/store.js` | The Postgres connection and schema, and each user's working state. |

How the parts interact:

1. **Editing.** The Thermal page solves in its worker. It also sends the design to `PUT /api/screen`, so an agent
   can read what the user is looking at. The Beam and Fasteners pages send their designs to `/api/screen/beam` and
   `/api/screen/joint`.
2. **An agent's call.** Each `POST /mcp` uses a fresh MCP server instance. A heat sink solve runs on a pool thread
   and returns a report with its trust block.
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

One database holds projects and each user's working state. By default, [PGlite](https://pglite.dev) runs Postgres
inside the server process and stores it in `DATA_DIR/projects` (`data/projects` by default). In hosted mode, set
`DATABASE_URL` for Postgres or `DSQL_ENDPOINT` for Aurora DSQL. Set at most one. With both unset, hosted mode also
uses PGlite, so sign-in can be tried on a laptop.

The schema statements run in order and are recorded in `schema_version`. DSQL uses `CREATE INDEX ASYNC`. The
[project limits](#projects) keep the removal of a deleted project within DSQL's 3,000-row transaction limit (a
project holding more is removed in batches).

| Table | Holds |
| --- | --- |
| `orgs` | Organizations, and with billing each one's plan, Stripe customer and subscription, its status, interval, period end and when a cancelled one ends |
| `members` | Who is in each, and as what: owner, admin or member |
| `projects` | An organization's projects, unique by name in any case |
| `calculations` | A project's calculations: kind, name (unique in the project for its kind), inputs, results, and a version that counts its saves, so a save over someone else's newer one is refused |
| `runs` | A calculation's runs: request, result, where its files are, their size and when they may go |
| `users` | The users set up on first use in hosted mode, and the name each gives themselves |
| `screens` | The last design each user sent from each calculator page |
| `proposals` | Agents' proposals and the user's answers (newest 200 per user) |
| `jobs` | CFD checks, FEA studies and heat sink optimizations with requests, results and their organization, if known (newest 200 per user) |
| `token_ledger` | Each change to an organization's tokens, with its kind and reference |
| `token_balances` | The tokens each organization can spend |
| `stripe_events` | The Stripe events handled, so one sent again does nothing |

Working state is keyed by user. Project access is checked through `members`. The local server uses the reserved
user id `local`.

If `DATA_DIR/analysis.db` exists, local startup opens the old SQLite file for a one-time import. The old Thermal
screen, proposals and jobs go into the working store for `local`. Old saved designs are copied into a `Saved designs`
project (with a numbered suffix if needed), and any copy errors are logged. The server marks the legacy data as
moved in SQLite and closes the file. Later starts can reopen it to check the markers.

Local startup marks queued and running jobs as failed. FEA parts and solved surfaces are in `cfd/runs/fea`. CFD case files stay on disk for the newest checks only
(`CFD_KEEP`, about 80 MB each). The page can find a finished check again from its stored result. The browser also
keeps the design being edited and its saved calculation id in local storage.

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

The local server offers 29 tools and the hosted server offers 15 (`server/mcp.js`). `describe_model` gives the heat
sink settings, limits and metrics. Locally it also gives the heat sink optimization syntax. `describe_beam` and
`describe_joint` describe the other calculators.

Pass `"current"` for the user's last design on that calculator, `"default"` or a design object. `"current"` works
across server restarts. Use a default or an object if no design has been sent. Heat sink tools also accept
`"saved:<name>"` or `"saved:<project>/<name>"` when the name is shared. Agents have read-only access to saved
calculations, and only heat sinks are exposed through MCP.

| Group | Tools | Where | Notes |
| --- | --- | --- | --- |
| Model | `describe_model` | Both | Settings, choices, metrics, accuracy |
| Evaluate | `evaluate_design`, `evaluate_designs`, `sweep_setting`, `compare_fin_types` | Both | Up to 64 designs a batch and 41 values a sweep. A sweep with no values runs half to double the setting, as the page's curve. `compare_fin_types` gives this design and each type at its default sizes on one grid. `evaluate_design` also returns the hottest and coolest points, up to 16 probes and, on request, the transient run |
| Sensitivity | `sensitivity` | Both | Moves each setting a step either way (default 10%) and ranks the settings by the gain in any quantity (default the hottest source). Returns both sides' changes in every quantity and the slope per unit of the setting |
| The user's designs | `list_designs`, `current_design` | Both | List the heat sinks in the user's projects and read their last Thermal screen |
| Beam | `describe_beam`, `evaluate_beam`, `sweep_beam`, `optimize_beam` | Both | The [beam calculator](#beam-calculator), metric units only. `evaluate_beam` returns reactions, the largest moment, shear, deflection and stresses with their positions, the safety factor on yield, the textbook closed form when there is one, and values at up to 32 positions or along a diagram. `sweep_beam` solves one number setting at up to 101 values. `optimize_beam` ranks standard sections during the call by mass, deflection for the mass or outer bounds against the beam's criteria |
| Fasteners | `describe_joint`, `evaluate_joint`, `sweep_joint` | Both | The [fastener calculator](#fastener-calculator), metric units only. A joint object has `kind` `"bolt"` or `"pin"`. `evaluate_joint` returns every check with its demand, capacity, factor and the factor it needs, the check that governs and whether all pass. For a bolted joint it also returns preload and its range, torque and its split, stiffnesses, engagement needed in a tapped hole and each bolt's tension and shear in a pattern. `sweep_joint` solves one setting at up to 101 values, numbers or names |
| Heat sink optimization | `optimize_design`, `pareto_front`, `check_optimization`, `cancel_optimization` | Local | Up to 8 variables. Objectives and constraints on steady metrics, the transient run or settings. Trade-off fronts of two or three objectives |
| Proposals and pointers | `propose_design`, `check_proposal`, `show_user` | Local | Offer a design for the user to load or dismiss, or point them at part of their open Thermal page |
| CFD | `run_cfd_check`, `check_cfd` | Local | Queue a Tier 2 check and read its comparison |
| Stress in a part | `describe_fea`, `describe_part`, `run_fea`, `check_fea`, `cancel_fea` | Local | Read a STEP file into numbered faces with a picture, queue a [stress solve](#stress-in-a-part-fea) with faces named by id or by description, and read its movement, its peaks with how far to believe each, and a stress picture (`server/fea/tools.js`) |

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
| Long work is a job polled by id. The MCP transport is stateless | Finished jobs can be read after a restart | Clients poll for progress |
| One Postgres schema for projects and working state | PGlite runs without a database service | PGlite is local to one process. The schema is written for DSQL's SQL subset |
| The app container starts CFD containers through the host's Docker socket | Each CFD run is already a short-lived container; the app image stays small | The container controls the host's Docker: see [Security model](#security-model). Case files must live on a named volume, because the daemon resolves bind-mount paths on the host (`caseMount` in `server/cfd/run.js`) |
| Docker Compose, not Kubernetes | One machine and one user; a control plane would run all the time for nothing | No scheduling, scaling or rollout tooling |
| Expressions from agents go through a hand-written arithmetic parser (`server/expr.js`) | Agent text is never evaluated as code | Only arithmetic and eight functions are available |
| Reduced CFD results are committed; the raw runs are not | The validation tests rerun without CFD, and the raw runs are gigabytes | Reproducing the raw evidence means rerunning the CFD |

## Security model

In both modes, `GET /api/health` is open, `/mcp` accepts only `POST` and JSON request bodies are limited to 1 MB.

### Local mode

The local server assumes one trusted user on their own machine. It has no authentication, TLS or rate limiting.

- **Binding.** The server listens on `127.0.0.1` unless `HOST` says otherwise. In the container it listens on
  `0.0.0.0`, and Compose publishes the port on `127.0.0.1` only. Setting `HOST=0.0.0.0` outside the container, or
  removing `127.0.0.1:` from `docker-compose.yml`, exposes an unauthenticated API to the network.
- **`/api` and `/mcp`.** The `Host` header must name this machine, and an `Origin` header, when present, must name
  `localhost`, `127.0.0.1` or `[::1]` (`server/local.js`). This blocks DNS rebinding and requests from other sites'
  pages.
- **What an agent can do.** Tools cannot change the user's design or saved designs. `propose_design` shows a design
  that the user loads or dismisses, and `show_user` shows a note that the user follows or dismisses. Agents can
  queue optimizations, CFD checks and stress solves. `describe_part` opens a file by path: only a regular file whose
  own name ends in `.step` or `.stp`, that starts as a STEP file does and is under 150 MB. Every other path gets the
  same refusal, except that a STEP file over 150 MB says so. The importer and solver run on a copy in containers with no network. An optimization is capped at 2,000 solves and 900 s. Inputs are checked
  against zod schemas and the design model's limits.
- **The Docker socket.** With `/var/run/docker.sock` mounted, a process in the app container can start any container
  with any mount, so a compromise of the app is a compromise of the Docker host. The mitigations are the loopback
  binding, the unprivileged `node` user (which joins group 0 to reach the socket, since Docker Desktop makes it
  root-owned with mode 660), and CFD containers started with fixed arguments from a fixed image, with the OpenFOAM
  volume read-only. Without the socket mount everything except the CFD check works; remove the mount if the check is not
  needed.

### Hosted mode

Set `AUTH_ISSUER` and `MCP_URL` to enable hosted mode. The authorization server signs the user in. The app requires
an OAuth bearer token on `/mcp` and the protected `/api` routes. It uses the MCP SDK and `jose` to verify an unexpired
RS256 JWT against the issuer's published keys. The token must name that issuer and include the MCP URL as its audience,
a nonempty subject other than `local`, and `AUTH_SCOPE` if set. If the token has a `token_use` claim, it must be `access`.

A missing or invalid token gets `401` with a `WWW-Authenticate` header pointing to
`/.well-known/oauth-protected-resource/mcp`. That document names the authorization server. It is also served at
`/.well-known/oauth-protected-resource`. A valid token missing the required scope gets `403`.

The first authenticated MCP POST or supported API call uses the token's `sub` to set up the user as owner of a
`Personal` organization with a `First project`. The [MCP table](#mcp-interface) lists the hosted tools. Hosted, the
server serves only the built page in `dist/`, never Vite's development server.

| Hosted API route | Methods |
| --- | --- |
| `/api/auth/config` | `GET`, without a token: how the page signs in (`AUTH_CLIENT_ID`, `AUTH_DOMAIN`, the resource and the scope) |
| `/api/me` | `GET` returns `{ id, name, created }`: the token's subject, the name the user gave, and when they were set up. `PATCH` with `{ "name": ... }` sets the name, trimmed, of 1 to 48 characters; `null` or `""` clears it. `DELETE` with `{ "confirm": "delete" }` deletes the account (anything else is a 400): `{ deleted: true, signIn }`, `signIn` false if Cognito's user could not be deleted, when the same call, which a deleted account may still make, tries again; with billing on also `billing`, false if Stripe did not cancel a subscription, which the same call also tries again; a 409 names each organization the user is the only owner of while others are in it |
| `/api/orgs` | `GET`: `[{ id, name, role }]`; with billing on, each also has `plan` (`free` or `paid`), `status` (Stripe's subscription status, or `null`), `interval` (`month`, `year` or `null`), `renews` (the period's end), `ends` (when a cancelled subscription ends instead of renewing, or `null`) and `subscribed` (a live subscription) |
| `/api/orgs/:id` | `PATCH` with `{ "name": ... }` renames the organization, by the project name rules. Owners and admins only: a member gets `403`, anyone else `404`. The local server has this route too |
| `/api/tokens` | `GET` returns the balance, tokens held and newest 50 ledger entries. `org` defaults to the user's first organization. `entries` sets how many entries (at most 200); `entries=0` returns the balance alone, without reading the ledger |
| `/api/projects` | `GET`, `POST`. `GET` takes an optional `org` query parameter and defaults to the user's first organization |
| `/api/projects/:id` | `GET`, `PATCH`, `DELETE` (restorable for 30 days) |
| `/api/projects/:id/restore` | `POST` |
| `/api/projects/:id/calculations` | `POST` |
| `/api/calculations/:id` | `GET`, `PUT`, `DELETE` (restorable for 30 days) |
| `/api/calculations/:id/restore` | `POST` |
| `/api/deleted` | `GET`: what the organization (`org`, optional) can still restore |
| `/api/screen`, `/api/screen/beam`, `/api/screen/joint` | `PUT` with `{ "design": { ... } }` |
| `/api/billing/checkout` | Billing on only. `POST` with `{ org, interval: "month" \| "year" }` returns `{ url }`, a Stripe Checkout page for the paid plan. Owners and admins only: a member gets `403`, anyone else `404`; an organization on a live subscription gets `409` with `portal: true` |
| `/api/billing/portal` | Billing on only. `POST` with `{ org }` returns `{ url }`, Stripe's Customer Portal for the organization. Owners and admins only; `409` before the organization has a Stripe customer |
| `/api/stripe/webhook` | Billing on only. `POST` from Stripe, without a token, checked by its `Stripe-Signature` instead (see [Billing](#billing)) |

With a valid token, other API routes return `404`, including events, proposal replies, heat sink optimization and
CFD. There is no per-user rate limit.

With `AUTH_CLIENT_ID` and `AUTH_DOMAIN` set, the page signs in (`src/lib/auth.js`): the authorization code flow
with PKCE at `AUTH_DOMAIN`, asking for `openid email` and `AUTH_SCOPE`, with `MCP_URL` as the resource, so its access
token is one the server takes. The page keeps the access and ID tokens in memory and the refresh token in
`localStorage`, and sends the access token on every `/api` call (`src/lib/api.js`). Signed out, the calculators
work, since they solve in the browser, and the page makes no `/api` call but `/api/auth/config`: saving, Projects,
optimization and CFD show Sign in instead. Signed in, Account at the foot of the rail opens `/profile`: the email,
the user's name, Reset password (managed login's `/forgotPassword`, which comes back as a sign-in does), Sign out, and
each organization with the user's role and its token balance, renamed there by owners and admins (with
[billing](#billing) on, also its plan and the date it renews or, cancelled, ends, and for owners and admins Upgrade, with monthly or annual
picked beside it, or Billing), and Delete account, which asks for the account's email first. The local server has no sign-in and no `/profile`.

Deleting an account (`DELETE /api/me`) ends its sign-in at once: the server deletes the Cognito user
(`AdminDeleteUser`, `server/cognito.js`, tried twice more on throttling, a 5xx or a timeout) and from then on answers
the user's token, which can last up to an hour, with 401 "Account deleted" on `/api` and `/mcp`. The one call it still
takes is `DELETE /api/me` itself: if the Cognito user could not be deleted (`signIn: false`, which the profile shows as
"Sign-in not removed"), deleting the account again tries once more. It is refused while the user is the only owner of
an organization others are in. Each organization no one else is in is marked deleted with its live projects, out of
everyone's reach; the user leaves the others; the user is marked.

For 30 days support can give that work back. The person signs up again, which gives them a new subject (a deleted
Cognito user does not come back), and signs in once. The old subject is the member of the deleted organization they
name (`orgs.deleted_at` set). Then, from the repository with the hosted database's settings (`DSQL_ENDPOINT`, or
`DATABASE_URL`) and credentials that may connect to it:

```sh
node --input-type=module -e "
import { dbConfig, openPostgres } from './server/pg.js';
import { createWorkspace } from './server/workspace.js';
const ws = createWorkspace(await openPostgres(dbConfig()));
try { console.log(await ws.restoreAccount(...process.argv.slice(1))); } finally { await ws.close(); }" <old subject> <new subject>
```

The new subject becomes the owner of the organizations the deletion marked, and they and the projects it marked come
back under their names; projects deleted before stay deleted, restorable as ever. After the 30 days `purgeDeleted`
(`server/workspace.js`) removes the organizations, everything in them and the user's own rows (every job they ran,
in organizations they had left too), and clears the user's row to its id (a random subject) and dates. That row stays
for good, so the subject is refused even if its Cognito user was never deleted. Hosted, nothing runs the purge yet: it
needs a schedule.

`infra/user-pool.sh` sets up a Cognito test pool with managed login and a resource server named by `MCP_URL`.
It lets MCP clients register dynamically for the authorization-code grant. The pool allows open sign-up and
registration and has no registration rate limit. The script needs AWS CLI 2.40 or later. Its `status` command shows
the pool and registered clients, `sweep` deletes registered clients and `delete` deletes the pool and its users.
An earlier local run with a live pool verified that Claude Code could register, sign a user in and call MCP tools
(2026-11-16).

### Billing

Paid plans are per organization, since tokens are, through [Stripe](https://stripe.com) (`server/billing.js`). Billing
is on only in hosted mode with all four `STRIPE_*` variables set; a partial set stops the server at start-up. Card
details never reach the server. Upgrade on the profile opens Stripe Checkout; Billing opens Stripe's Customer Portal,
where the card, monthly or annual, cancelling and invoices are managed. The prices are set in Stripe; the tokens each
plan grants are set by `BILLING_TOKENS_*` (see [Configuration](#configuration)), with placeholder defaults. The server
calls Stripe's REST API with `fetch`, form-encoded, with an `Idempotency-Key` on each create; there is no Stripe
package.

Only Stripe's signed webhooks change a plan. The server checks the `Stripe-Signature` header itself (HMAC-SHA256 of
`<t>.<body>` with `STRIPE_WEBHOOK_SECRET`, any of its `v1` values, constant-time, within 5 minutes; otherwise `400`)
and records each event's id, so an event sent again does nothing. It handles:

| Event | Effect on the organization |
| --- | --- |
| `checkout.session.completed` | Links the Stripe customer and subscription to the organization in `client_reference_id`. If another subscription already holds the organization (two checkouts finished), the new one is cancelled at once, grants nothing, and is logged with both ids for its payment to be refunded by hand |
| `customer.subscription.created`, `.updated`, `.deleted` | The plan, status, interval, period end and, once cancelled, when it ends (`cancel_at`, else the period's end with `cancel_at_period_end`): `paid` while active, trialing or past due; `free` once unpaid, cancelled or deleted. An event older than the last one applied, an event for another subscription than the organization's own (unless that one ended), an incomplete status after a later one, and any event for an ended subscription change nothing |
| `invoice.paid` | Grants the tokens of the period the invoice starts (`BILLING_TOKENS_MONTH` or `_YEAR`), once per invoice (ledger reference `invoice:<id>`). Tokens follow money paid: only for `billing_reason` `subscription_create`, `subscription_cycle` or `subscription_update`, with `amount_paid` above 0, for the organization's own subscription, and not for a deleted organization. The period is the invoice's line that is not a proration and whose period starts within the invoice's own, so switching monthly to annual grants the year, a switch a credit pays for grants nothing, and a change within a period grants nothing. An invoice for a subscription not yet linked gets `500`, so Stripe sends it again |
| `invoice.payment_failed` | Marks an active subscription past due |

Other events get `200` and are ignored. An event whose customer no organization has (nor its `org_id` metadata) gets
`200` and is logged. An organization on the free plan gets `BILLING_TOKENS_FREE` once each calendar month (UTC),
granted when one of its members next lists their organizations (`GET /api/orgs` alone; ledger reference
`free:<YYYY-MM>`). Checkout is refused (`409`) while a subscription holds the organization. Deleting an
account cancels the subscription of each organization it deletes; if Stripe fails, the account is still deleted, the
failure is logged and the answer says `billing: false`, and the same call again retries it (one already cancelled is
not sent twice). A subscription that starts for an organization already deleted is cancelled when its event arrives.
The purge 30 days on cancels a deleted organization's subscription that still runs before removing it, and keeps the
organization if Stripe fails (`mountHosted` returns a `purgeDeleted` that does so; nothing runs it hosted yet).

To try it in Stripe's test mode:

1. Make a Stripe account and stay in test mode. Copy the secret key (`sk_test_...`) into `STRIPE_SECRET_KEY`.
2. Add a product with two recurring prices, monthly and annual, and put their ids (`price_...`) in
   `STRIPE_PRICE_MONTHLY` and `STRIPE_PRICE_ANNUAL`.
3. Turn on the Customer Portal (Settings, Billing, Customer portal), allowing payment method updates, invoice history,
   cancellation and switching between the two prices.
4. Add a webhook endpoint at `https://<domain>/api/stripe/webhook` for the six events above, and put its signing
   secret (`whsec_...`) in `STRIPE_WEBHOOK_SECRET`. Stripe cannot reach `localhost`: on a laptop, forward events with
   the Stripe CLI (`stripe listen --forward-to localhost:3100/api/stripe/webhook`, which prints its own secret) or a
   tunnel.

`server/billing.js`'s `stripeSignature` signs a body as Stripe would, for posting a test event by hand.

### AWS deployment

The CDK app in `infra/` defines three stacks in `us-east-1`.

| Stack | Resources |
| --- | --- |
| Data | An Aurora DSQL cluster with deletion protection and a private S3 files bucket. Both are retained when the stack is deleted. The bucket expires objects under `runs/` after 30 days |
| Api | The Express server in an arm64 Lambda image with the AWS Lambda Web Adapter and a function URL. The role grants `dsql:DbConnectAdmin` on the cluster so the server can sign in with IAM and create its tables, and `cognito-idp:AdminDeleteUser` on the issuer's user pool so that deleting an account deletes its sign-in. The stack also passes `FILES_BUCKET`, which the server does not use yet, and the four `STRIPE_*` variables when the deploy is given them (`-c stripeSecretKey=...` and so on, or the same names as in [Configuration](#configuration) in the deploying shell, which the synth then names on stderr), with any `BILLING_TOKENS_*` given the same way (`-c billingTokensFree=...`); they are plain environment variables, so the secret key and webhook secret are readable in the function's configuration. `npm run check` gives them placeholders and keeps the shell's own out of its templates |
| Site | The Vite build in a private S3 bucket behind CloudFront. CloudFront forwards `/mcp`, `/api/*` and the sign-in metadata to the function URL over HTTPS with caching off and the caller's `Authorization` header |

1. Choose the public hostname and get an ACM certificate for it in `us-east-1`.
2. Run `MCP_URL=https://app.example.com/mcp infra/user-pool.sh create`, using that hostname. The script writes
   `AUTH_ISSUER` and `AUTH_SCOPE` to `infra/.env.user-pool`.
3. Build the page with `npm run build` at the repository root. Install the CDK app's dependencies with `npm install`
   in `infra/`. `npm run check` there synthesizes example templates and checks the cluster, IAM and routing.
4. In `infra/`, bootstrap the CDK environment in `us-east-1` if needed. Load the pool settings with
   `. ./.env.user-pool` and set `CERTIFICATE_ARN` to the certificate's ARN. Use your hostname in the deploy command.
   The CDK scope defaults to `<MCP_URL>/tools`. Set `-c authScope=...` if the authorization server uses a different
   scope.

   ```sh
   npm run deploy -- -c domain=app.example.com -c "authIssuer=$AUTH_ISSUER" -c "certificateArn=$CERTIFICATE_ARN"
   ```

5. Point the hostname at the Site stack's `DistributionDomain` output. Connect the MCP client to `MCP_URL`.

The DSQL connection and the first deployment have yet to be tried on AWS.

## Configuration

Environment variables read by the server:

| Variable | Default | In Compose | Meaning |
| --- | --- | --- | --- |
| `PORT` | `3100` | `3100` | The listening port. In Compose it sets the published host port only |
| `HOST` | `127.0.0.1` | `0.0.0.0` | The listening address |
| `DATA_DIR` | `./data` | `/data` | The parent directory of the PGlite database (`projects/`) and any legacy import file |
| `NODE_ENV` | unset | `production` | `production` serves `dist/`. `npm start` sets it through the `--production` flag |
| `CFD_KEEP` | `5` | `5` | How many CFD case directories to keep (at least 1) |
| `FEA_IMAGE` | `analysis/fea` | unset | The image with Gmsh and CalculiX that solves the stress in a part |
| `CFD_RUNS_VOLUME` | unset | `analysis-cfd-runs` | The named volume that holds `cfd/runs` when the server runs in a container. Unset, cases are bind-mounted from their own path |
| `SOLVER_THREADS` | cores less two, from 1 to 8 | unset | The solver thread count. An override is capped at 16. The Lambda stack sets 2 |
| `AUTH_ISSUER` | unset | unset | Enables hosted mode. The issuer as given by the token's `iss` claim (Cognito uses `https://cognito-idp.<region>.amazonaws.com/<user-pool-id>`) |
| `MCP_URL` | unset | unset | Required with `AUTH_ISSUER`. The public `/mcp` URL and the audience for tokens on both `/mcp` and `/api`. Use HTTPS except when trying sign-in on `localhost` or `127.0.0.1` |
| `AUTH_JWKS_URI` | `<issuer>/.well-known/jwks.json` | unset | Where the issuer publishes its signing keys |
| `AUTH_SCOPE` | unset | unset | A scope every token must carry |
| `AUTH_CLIENT_ID` | unset | unset | Hosted mode only, and only with `AUTH_DOMAIN`. The page's own app client: public, no secret, authorization code with PKCE. Its callback URL is `<site>/auth/callback` and its sign-out URL `<site>/`. Unset, the page offers no sign-in |
| `AUTH_DOMAIN` | unset | unset | Hosted mode only, and only with `AUTH_CLIENT_ID`. Where the page sends the user to sign in: Cognito's managed login, `https://<prefix>.auth.<region>.amazoncognito.com`. Use HTTPS except on `localhost` or `127.0.0.1` |
| `DATABASE_URL` | unset | unset | Hosted mode only. A Postgres connection URL |
| `DSQL_ENDPOINT` | unset | unset | Hosted mode only. The Aurora DSQL cluster hostname. The server uses verified TLS and generates an IAM token for each new connection without a stored password |
| `DSQL_REGION` | `AWS_REGION` or region in the cluster hostname | unset | The region used to sign DSQL tokens. `DSQL_REGION` takes precedence over both defaults |
| `DSQL_USER` | `admin` | unset | The DSQL database user |
| `STRIPE_SECRET_KEY` | unset | unset | Hosted mode only; all four `STRIPE_*` or none. Turns billing on. Stripe's secret key (`sk_test_...` in test mode) |
| `STRIPE_WEBHOOK_SECRET` | unset | unset | The webhook endpoint's signing secret (`whsec_...`) |
| `STRIPE_PRICE_MONTHLY` | unset | unset | The paid plan's monthly price id (`price_...`) |
| `STRIPE_PRICE_ANNUAL` | unset | unset | The paid plan's annual price id |
| `BILLING_TOKENS_FREE` | `100` | unset | Tokens a free organization gets each calendar month. `0` grants none. Not decided yet |
| `BILLING_TOKENS_MONTH` | `2000` | unset | Tokens granted for each paid monthly period. Not decided yet |
| `BILLING_TOKENS_YEAR` | `24000` | unset | Tokens granted for each paid annual period. Not decided yet |

`.mcp.json` names port 3100; change it together with `PORT`.

Variables read by scripts only: `JOBS` (`cfd/openfoam/build.sh`, compile jobs, default 6), `ITERATIONS`
(`validation/bypass-heat.js`) and `CFL` (`validation/su2-pins-friction.js`).

Fixed names:

| Name | Kind | Holds |
| --- | --- | --- |
| `analysis-data` | Compose volume | The PGlite database and any legacy import file |
| `analysis-cfd-runs` | Compose volume | CFD case directories and FEA files, shared by the app and the solvers' containers |
| `openfoam-develop` | Docker volume | OpenFOAM's source and build |
| `analysis/openfoam-build` | Image | The OpenFOAM toolchain |
| `analysis/openfoam-gmsh` | Image | The OpenFOAM toolchain with Gmsh, for STEP imports |
| `analysis/fea` | Image | Gmsh and CalculiX |
| `analysis/su2` | Image | SU2 and gmsh |

## Repository layout

```
server.js                 Express: Vite in development, dist/ in production, /api, /mcp
server/
  mcp.js, study.js        MCP tools and the handlers behind them
  beam.js                 The beam tools' handlers
  joint.js                The fastener tools' handlers
  report.js               A solve's result as an agent reads it, with the trust block
  optimize.js, optimizer.js, expr.js   The optimization jobs, the search, the expression parser
  pool.js, solve-worker.js             The solver thread pool and its lanes
  screen.js               The page link (screen, events, proposals, pointers)
  workspace.js            Organizations, projects, calculations and runs
  pg.js, store.js         Postgres connections and schema, and each user's working state
  projects.js, library.js The projects' routes; the saved heat sinks as agents read them
  db.js                   Opens and marks the old SQLite file for import
  local.js                The local-only guard on /api and /mcp
  auth.js, hosted.js      Hosted token checks and metadata, user setup and API routes
  me.js                   The signed-in user's own record (hosted only)
  cfd/                    OpenFOAM cases (channel, half sink, duct), the runner, the comparison, the job queue
  fea/                    A STEP part's faces, mesh, stress solve and pictures; the part store and the job queue
  su2/                    The SU2 pin-cell case (validation only)
src/
  main.jsx, Pages.jsx     The entry point; pages by address, the navbar, the Settings drawer
  engine/thermal/         The solver: mesh, properties, correlations, assembly, sparse solver, Tier 0
  engine/beam/            The beam solver and the section properties
  engine/joint/           The bolted joint, a bolt pattern's shares and the pinned joint
  lib/thermal/            The design model, settings, geometry, probes and sensitivity shared by the page and the server
  lib/beam/               The beam design model, the textbook cases and the unit systems
  lib/joint/              The joint design model, threads, bolt grades, pins and the materials' tensile strengths
  lib/fea/                The FEA surface format and materials, shared by the page and the server
  lib/route.js            Which page the address names
  lib/draw/               Canvas drawing: the 3D sink, sections, the CFD pictures
  features/thermal/       The Thermal page: field views, charts, settings, the CFD check
  features/beam/          The Beam page: diagram, plots, numbers, section stresses, equations, settings
  features/joint/         The Fasteners page: the joint's drawings, numbers, checks, hand calculation, settings
  features/projects/      The Projects page
  features/profile/       The account page (hosted): the user's name, password reset, sign-out, organizations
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
  runs/                   CFD case directories and FEA files (ignored by git, except the reduced results in calibrate/*.json)
fea/calculix/             The stress solver's image
docs/                     Method, calibration, validation and measurements
infra/                    The CDK stacks, Lambda image, template checks and Cognito pool script
data/, dist/              The local database and the Vite build (both ignored by git)
Dockerfile, docker-compose.yml   The app's image and deployment
.github/workflows/ci.yml  Lint, tests, build and the image on every push and pull request
```

## Testing

`npm test` runs twenty-two files with `node:test`: 198 tests, none of which needs Docker (the FEA solver's own tests are skipped without it). Run one file at a time
(`node --test --test-concurrency=1`) the suite takes about two minutes; most of that is `test/validation.test.js`,
whose longest test takes about 54 s.

| File | Covers |
| --- | --- |
| `test/thermal.test.js` | [Verification](#verification) of the engine |
| `test/validation.test.js` | [Validation](#validation) against published results and stored CFD results |
| `test/optimizer.test.js` | The search and the expression parser on problems with known answers, without the solver |
| `test/optimize.test.js` | The optimization tools on the real solver, against every point of a lattice |
| `test/mcp.test.js` | The MCP tools through the SDK's in-memory client |
| `test/store.test.js` | Per-user working state across restarts, the legacy SQLite import, CFD case pruning and the saved heat sinks agents read |
| `test/pg.test.js` | Migrations and workspace queries over a local PGlite socket, and DSQL signing and retry behavior with simulated connections |
| `test/tokens.test.js` | Token balances, ledger entries, duplicate writes, concurrent spends and access by organization |
| `test/workspace.test.js` | Organizations and roles, projects, calculations and runs, what another organization's user reaches (nothing), deleting, restoring and removal after 30 days, and a restart |
| `test/projects-api.test.js` | The projects' routes, as the page calls them |
| `test/probe.test.js` | Probes and extremes on every fin type |
| `test/sensitivity.test.js` | The settings moved for each kind of design, their steps and limits, the ranking, and one setting's range |
| `test/local.test.js` | The local-only guard on `/api` and `/mcp` |
| `test/auth.test.js` | The hosted MCP challenge and metadata, token checks and tool list |
| `test/hosted.test.js` | First use, project and screen isolation, and available routes and tools over HTTP as two signed-in users |
| `test/billing.test.js` | Billing over HTTP with a stand-in for Stripe: the configuration, the webhook's signature, each event's effect on the plan, replays, the tokens granted once, the Checkout and portal requests and who may make them, the free plan's tokens, cancelling on account deletion, and billing off |
| `test/profileBilling.test.js` | The profile's plan column and actions for owners and members, free, paid, past due and unpaid, and the store's Upgrade, Billing and return from Checkout |
| `test/deleteAccount.test.js` | Deleting an account over HTTP: the confirm, the only owner refused, what is marked and left, the refusal on `/api` and `/mcp` on two servers, a failed Cognito deletion, the purge after 30 days (the user's row kept bare, its subject refused for good), a restore to a new account, deleting again after a failed Cognito deletion, the retries, batches inside DSQL's row limit, and the signed `AdminDeleteUser` request |
| `test/beam.test.js` | The [beam solver](#beam-calculator) against closed forms, the section properties and the US unit conversions |
| `test/beam-mcp.test.js` | The beam tools through the SDK's in-memory client |
| `test/joint.test.js` | The [joint solver](#fastener-calculator) against Shigley's tables and worked examples (the joint of Example 8-4, the bolt pattern of 8-7), ISO 965 thread limits, and the pinned joint by hand |
| `test/joint-mcp.test.js` | The fastener tools through the SDK's in-memory client |
| `test/feaParts.test.js`, `test/feaJobs.test.js` | The FEA part store, its queue, restarts and what a result may claim, with the importer and solver stood in for |
| `test/feaMcp.test.js` | The FEA tools through the SDK's client: picking faces, the paths refused, what an unconfirmed stress may claim, and with Docker the whole loop over HTTP with a restart |
| `test/feaJobsDocker.test.js` | The same on a small bracket with the real importer and solver. Skipped without their images (`FEA_IMAGE`) |
| `test/duct.test.js`, `test/foamField.test.js` | The open-sink CFD mesh definition and the OpenFOAM field reader, without running CFD |

CI (`.github/workflows/ci.yml`) runs lint, the suite and the production build on Node 24 for every push to `main` and
every pull request, and builds the Docker image.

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

Beam calculator:

- One straight beam of constant section and material. No tapered or stepped beams, axial load, springs or settling
  supports, and no frames.
- The standard sections are the European IPE, HEA and HEB series only: no American shapes (W, S, C, HSS), no
  European channels or hollow sections. Other shapes are typed from their sizes, without fillets or corner radii.
- No timber or other materials whose strength is a code design value.
- `optimize_beam` ranks standard sections. It cannot optimize a section's own sizes.

Fastener calculator:

- A bolt pattern shares its loads as a rigid plate about the bolts' centroid, with one load point; it has no pivot
  about the plate's edge, no flexible bracket, and a couple can only be given as a load at an offset. The page lays out
  grids and circles; other layouts are points given through MCP.
- No fatigue check, no loss of preload (embedding, relaxation, temperature), no prying or bending, no gaskets.
- Thread stripping leaves out the dilation of a nut and thread bending (Alexander's factors), which the required
  safety factor has to cover. Unified threads take the ISO 6g/6H tolerance formulas, which are close to 2A/2B.
- Bearing under the head is held to the member's tensile strength, a single rule where VDI 2230 has a limit for each
  material (0.8 to 1.5 times it).
- A pinned joint's parts are checked by the three textbook failures, not by the chart method of aircraft lug analysis;
  there is no hardened dowel grade (type its strengths as a custom material), no press fit and no contact stress.
- The materials' tensile strengths sit in the joint's own table beside the beam page's materials, not in one shared
  table.

Projects:

- Membership changes have no page or API route. Invitations are not built.
- MCP has no tools to list projects or save calculations.
- A calculation cannot be copied, moved to another project, or have its earlier saves read back.
- A calculation's CFD runs are counted on the Projects page but not listed; the heat sink page shows the last check of
  the design on screen, as before.

CFD check:

- Open pin sinks and flow set by a fan or pump curve are refused.
- The open-sink check does not solve heat.
- Neither patch has been submitted upstream.
- The OpenFOAM build follows a moving branch and is not pinned to a commit.

Engineering:

- No contribution guide and no changelog.
- No tests for the React components and no end-to-end test of the page.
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

## License

[MIT](LICENSE), except for the files derived from OpenFOAM (GPL-3.0-or-later) and the SU2 example case (LGPL-2.1), which
keep their own licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The license texts in `LICENSES/` are the
GNU licenses themselves and are not under MIT.
