# Pin fins by CFD: the periodic cell, in 2D first

Pin fins had no free measured data to check the solver against (docs/validation.md), so they are to rest on CFD. A
whole pin sink is expensive in CFD because the pins' wakes are unsteady at heat-sink Reynolds numbers; a cell of two
rows, periodic along the flow and across it, is about 25× cheaper. The question this page answers first: **does such
a cell stand in for the developed rows of a real bank?** In 2D, laminar, where both are cheap.

## The tool: SU2

OpenFOAM has periodic flow but not periodic heat transfer (the temperature rises along the flow, so it isn't
periodic as it stands). SU2 (su2code/SU2, v8.6.0) has both built in: streamwise periodicity at a set mass flow, with
the temperature's linear rise taken out and recovered for output, and conjugate heat transfer (its
`TestCases/incomp_navierstokes/streamwise_periodic` include pin arrays).

- `cfd/su2/Dockerfile`: SU2 built natively for arm64 Linux (MPI, no AD, TecIO or CGNS) with gmsh. Its own 2D
  periodic pin-array test converges to machine precision in 41 s on 2 cores; at 100 iterations it sits within 1–2% of
  SU2's stored regression values (a different rank count, compiler and mesh revision move a snapshot that early).
- Ubuntu's OpenMPI picks UCX for one-sided windows, which fails in the container on one process; `OMPI_MCA_osc=^ucx`.
- SU2's CSV volume output is its ASCII restart: the solved fields only. Temperature is h/cp + 298.15 K (its
  STD_REF_TEMP), or the recovered temperature in a periodic run; the surface CSV's recovered temperature isn't filled
  at walls, so wall temperatures come from the volume nodes on each pin.

`server/su2/pins2d.js` writes the gmsh geometry (the pins' circles in a periodic strip, refined towards them, matched
nodes on the periodic pairs) and the SU2 configuration, runs both, and reads each pin's Nusselt number (on its mean
wall temperature against the bulk temperature at its centre plane, from the energy balance) and each row's pressure
drop (between the planes midway to its neighbours). `node validation/su2-pins2d.js [Re] [staggered|inline]`.

## Staggered, D 4 mm, S_L = S_T = 2.5·D (the default design's pins), Re_D 100, air

Steady, laminar, every pin at the same heat flux. Cell: two rows, 15.7k cells, 47 s on 1 core. Bank: ten rows from a
uniform inflow, 87k cells, 163 s.

| Row | Nu, bank | ÷ cell | Žukauskas × his row factor | Δp per row, bank (Pa) | ÷ cell |
|---|---|---|---|---|---|
| 1 | 4.90 | 0.86 | 3.70 | 0.0712 | 1.46 |
| 2 | 6.07 | 1.07 | 5.09 | 0.0559 | 1.15 |
| 3 | 5.47 | 0.96 | 5.79 | 0.0518 | 1.06 |
| 4 | 5.72 | 1.01 | 5.96 | 0.0526 | 1.08 |
| 5–9 | 5.61–5.69 | 0.99–1.00 | 5.96 | 0.046–0.053, mean 0.0497 | 0.94–1.08, mean 1.02 |
| cell | 5.68 (its two pins 5.71, 5.65) | 1 | 5.79 developed | 0.0488 | 1 |

On a mesh 4× finer the cell gives Nu 5.54 (−2.5%) and 0.0479 Pa (−2%).

- **The cell stands in for the developed rows**: within 0.5% on Nu and 2% on the pressure drop per row, from row 4 on.
- **Heat transfer agrees with Žukauskas** (the solver's correlation) within 2–4%.
- **The first rows don't follow his row factors here**: 0.86 and 1.07 for rows 1 and 2, where he gives 0.64 and 0.88.
  His factors come from turbulent data at high Re; at Re 100 the solver undersells the front rows.
- **The pressure drop is half of Khan et al.'s correlation** (the solver's then; 0.101 Pa), which led to the next
  section. (An earlier version of this page also quoted Gaddis & Gnielinski at 0.078 Pa; that evaluation had its
  laminar term π too large. Correctly, 0.0355 Pa: the cell sits 37% above it.)

## The pin bank's friction: Khan et al.'s fit replaced

Khan's single fit (his thesis, Waterloo 2004, eqs. 6.59–6.60; the solver's pin friction until now) was built from
Žukauskas & Ulinskas's recommended relations for banks of many rows, which the same thesis tabulates (Tables 2.2–2.3).
Set against those relations, staggered, S_L = S_T = a·D:

| a = b | Re_D 100 | 300 | 1000 | 3000 |
|---|---|---|---|---|
| 1.25 | 1.06 | 1.22 | 1.04 | 0.93 |
| 1.5 | 0.96 | 1.03 | 0.85 | 0.88 |
| 2.0 | 1.06 | 1.05 | 1.10 | 1.13 |
| **2.5** | **1.40** | **1.77** | **1.88** | **1.79** |

(Khan's ξ over Žukauskas & Ulinskas's.) The fit is good to a = 2 and then turns up: its 378.6/a^(13.1/a) has a
minimum at a = e, and at the pitch of this tool's default pins it reads nearly twice the data it was fitted to.

**Gaddis & Gnielinski** (1985; the VDI Heat Atlas's correlation; equations as printed by Martin & Gnielinski, KIT,
open access) replaces it in the solver (`pinF`; Khan's kept as `pinFKhan`). It covers any pitch, in-line and
staggered, Re_D 1 to 3.5·10⁵, with a term for the entry and exit of banks of fewer than ten rows, and its authors
checked it against about 3000 measured points. At a = b = 2.5 it is within 5% of Žukauskas & Ulinskas at Re_D 1000,
22% above at 3000 and 33% below at 300; the two compilations differ by up to a factor of two at low Re and tight
pitches, which is the honest spread of tube-bank friction data.

**Against the 2D cell** (steady, Re ≤ 150; time-accurate at 1000, below), staggered:

| a = b | Re_D | ξ, cell | Gaddis–Gnielinski | Khan et al. | Nu, cell | Žukauskas |
|---|---|---|---|---|---|---|
| 2.5 | 50 | 0.793 | 0.584 (cell +36%) | 1.420 (cell −44%) | 4.76 | 4.38 (+8.5%) |
| 2.5 | 100 | 0.579 | 0.421 (+37%) | 1.196 (−52%) | 5.68 | 5.78 (−1.8%) |
| 2.5 | 150 | 0.531 | 0.376 (+41%) | 1.089 (−51%) | 6.88 | 6.80 (+1.2%) |
| 3.0 | 100 | 0.454 | 0.342 (+33%) | 1.468 (−69%) | 5.26 | 5.78 (−9.1%) |
| 2.5 | 1129 | 0.256 | 0.420 (−39%) | 0.727 (−65%) | 16.9 | 21.0 (−19%) |

The cell sits between the two compilations at low Re and below both at Re_D ~1000, where the two agree within 5% and
the cell can't stand in for them (below); Khan's fit is 2–3× the cell throughout.
For the default pin sink (staggered, 2.5·D, ten rows) the solver's pressure drop falls by 40% at 3 m/s (from about
105 to 62 Pa) and by 59% at 1 m/s. Žukauskas's Nu holds against the cell within 2% at a = 2.5 for Re_D 100–150.

## Re_D ~1000, time-accurate

The wakes shed, so SU2's dual time stepping: 100 steps a shedding period (Strouhal 0.2), 20 inner iterations each,
4000 steps, averaged over the last 2500 (about 25 periods). 107k cells, 6.4 hours on 1 core. The pressure drop over
the cell is held at 5.5 Pa (KIND_STREAMWISE_PERIODIC= PRESSURE_DROP) and the flow finds its own Reynolds number from
the mean mass flow: Re_D 1129, the mass flow steady within ±7% (one standard deviation).

| | Re_D | ξ | Nu (the two pins) |
|---|---|---|---|
| the cell, pressure drop held | 1129 | 0.256 | 16.9 (16.8, 17.0) |
| Gaddis & Gnielinski | 1129 | 0.420 (cell −39%) | |
| Žukauskas | 1129 | | 21.0 (cell −19%) |
| the cell, mass flow held (the first run) | ~950 | 0.318 | 16.6 |

The first run held the mass flow instead, and SU2's controller, which adjusts the driving pressure drop once per
inner iteration, let it swing by ±34% about a mean 5% low; the pulsing raised the mean drop, as expected (drag is
non-linear in the velocity). Its numbers are kept in cfd/runs/calibrate/su2-pins-cell.json, marked provisional.

**What it says.** At Re_D ~1000 Gaddis & Gnielinski and Žukauskas & Ulinskas, two compilations of measured banks,
agree on the friction within 5%, and Žukauskas's Nu is the textbook relation for this range. The cell reads 39%
under on the friction and 19% under on Nu. The likely reason is the cell: it is 2D and laminar, and in a real bank
at this Re the wakes are three-dimensional and turbulent, and every row past the first sits in the turbulence of
the rows ahead. That turbulence is what lifts an inner row's Nu above the first row's (Žukauskas's row factors) and
what adds to the drop. A 2D laminar cell has none of it. So the solver keeps both correlations here, and the cell
is evidence only at Re_D ≤ 150, where the flow is steady and 2D.

That leaves the range the default pin sink actually works in, Re_D 400–1300 between 1 and 3 m/s, resting on the
measured compilations alone (Re_D 410, 840 and 1270 at 1, 2 and 3 m/s). At 1000 and above they agree; toward 300
they part (Gaddis & Gnielinski 33% under Žukauskas & Ulinskas at a = 2.5, 5% at 1000), so at 1 m/s the pin sink's
pressure drop is uncertain by roughly a quarter.

## In-line pins, and which relation gives Nu

The in-line cell is one pin, periodic both ways. It had diverged at every CFL tried; the cause was SU2's mass-flow
controller, not the CFL. Started at 1 Pa, about 30× the drop it needed, it overshot past zero, and once the flow
reversed it ran away. The cell now starts the controller at Gaddis & Gnielinski's drop (`dp0`). Steady runs settle
to Re_D 50. At Re_D 100–150 they stall instead (rms[P] −5.1 to −5.6 after 4000 iterations, the mass flow swinging
±1.5% over ~2000 iterations, the energy residual not falling), so the flow is likely unsteady there. Those points are
kept, marked provisional.

| a = b | Re_D | ξ, cell | Gaddis–Gnielinski | Nu, cell | Martin & Gnielinski | Žukauskas |
|---|---|---|---|---|---|---|
| 2.5 | 20 | 0.813 | 0.935 (cell −13%) | 2.60 | 1.97 (−24%) | 2.63 (+1%) |
| 2.5 | 30 | 0.563 | 0.665 (−15%) | 2.62 | 2.30 (−12%) | 3.09 (+18%) |
| 2.0 | 50 | 0.595 | 0.791 (−25%) | 3.08 | 3.29 (+7%) | 3.79 (+23%) |
| 2.5 | 50 | 0.356 | 0.448 (−20%) | 2.64 | 2.83 (+7%) | 3.79 (+44%) |
| 3.0 | 50 | 0.251 | 0.313 (−20%) | 2.39 | 2.58 (+8%) | 3.79 (+59%) |

(Nu columns: each relation and how far it sits from the cell.) **Martin & Gnielinski** is the route from the pressure
drop in their KIT paper, the generalized Lévêque equation: Nu_D = 0.404·Pr^⅓·(x_f·ξ·Re_D²·d_h/L)^⅓, with ξ Gaddis &
Gnielinski's, d_h = (4a/π − 1)·D, L the longitudinal pitch in line (the diagonal staggered) and x_f = 0.5, the share
of the drop that is friction. They fitted x_f to 1606 measured in-line and 1457 staggered points: 0.54 and 0.46, RMS
19.5% and 13.7%. A single 0.5 hardly changes either.

- **The in-line cell's Nu falls with the pitch and barely moves with Re**: 3.08, 2.64 and 2.39 at a = 2, 2.5 and 3,
  and 2.60–2.64 from Re_D 20 to 50. Each pin sits 1–2 D behind the one ahead, inside its wake, and the air runs
  between the columns of pins.
- **Žukauskas's in-line relation has no pitch** and rises as Re^0.4: at Re_D 50 it is 23–59% over the cell.
- **Martin & Gnielinski's has the pitch**, through the friction and d_h/L, and is within 8% of the cell at Re_D 50 at
  all three. Below 50 the cell levels off (the flow between the columns developed), which neither relation has.
- **Their measured in-line data say the same.** Below Re₀ ~500 the data fall under even their relation, and they give
  the same reason: "the inline bundles tend to be parallel channels" at low Re.
- **Staggered, it goes the other way.** The cell agrees with Žukauskas within 9% at Re_D 50–150, where Martin &
  Gnielinski's reads 22–37% under it.
- **From Re_D ~300 the two agree**: in line, Martin & Gnielinski 6–13% under Žukauskas at a = 2–2.5; staggered,
  within 9%. At 2.5: 0.87, 0.91 and 0.88 of Žukauskas in line at Re_D 300, 1000 and 3000; 0.93, 1.00 and 1.09
  staggered.

**What the solver does**: in-line pins take Nu from Martin & Gnielinski, staggered pins from Žukauskas
(`pinNuDefault`; `nuLeveque`), each with Žukauskas's row factors. The other relation is the spread's other end, so the
band is 'Žukauskas to Martin & Gnielinski'. On the default sink with in-line pins, Rth rises 8% at 0.5 m/s (0.974 to
1.050 K/W), 5% at 1 m/s (0.653 to 0.689) and 9% at 3 m/s (0.358 to 0.389). Staggered is unchanged. Its spread at 1–3
m/s is now about 1%, because the two relations agree there; the ±15–20% expected accuracy for pins is separate.

**Khan et al.'s Nu leaves the spread.** It was the optimistic end, but it sits above the cell at every settled
point: 6–31% staggered and 22–101% in line. `solveSteady(d, { pin: 'khan' })` keeps it for comparison.

The row factors on Martin & Gnielinski's relation are a choice: their data are bank means over 2–15 rows, so the
factors take about 2% more off a 10-row sink than the data would.

## Next

- A 3D cell, between the base and the shroud, where the end walls add to both Nu and the drop, and where the wakes
  can go turbulent. A resolved 3D cell at Re_D 1000 is tens of times the 2D cell's cells and would run for days on
  the two cores this is allowed; a URANS cell (k-ω SST) is cheaper but would be modelling the very turbulence in
  question. More 2D laminar points (Re_D 300, 1500) wouldn't help, for the reason above.
- The pin sinks' spread covers Nu only (Žukauskas to Martin & Gnielinski). Under a fan or pump the friction's uncertainty
  also moves the operating point; Žukauskas & Ulinskas's friction relations, the other side of it, are tabulated at
  only a few pitches, so there is no general alternative to put in the band yet.
- In-line pins at Re_D 100–200, time-accurate at a held pressure drop: they don't settle steady, and the flow is
  still 2D and laminar there, so the cell is still evidence. Staggered pitches of 2·D and less:
  the two-row cell then puts a pin on its periodic boundary (it needs S_T/2 > D), so it needs a cell cut through
  the pins.
- The pins conducting (SU2's conjugate zones), against the solver's fin efficiency.
