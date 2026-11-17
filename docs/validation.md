# Validation

**Calibrated since (docs/calibration.md):** the tables below were measured before the solver's channel model
was calibrated against CFD. After it, the air cases here agree with CFD within 1.2%, the half sink's hottest point
within 0.3%, the cold plate within 0.7%, and Teertstra within −0.7% to +1.7%.

The solver against published results, as opposed to verification (`test/thermal.test.js`: does it solve its own
equations right). Each case has a script in `validation/` that prints its table and a test in
`test/validation.test.js` that holds it.

## E1. Teertstra et al., ducted plate-fin sink

Source: Teertstra, Yovanovich & Culham, *Journal of Electronics Manufacturing* 10(4), 2000 (spec §5.2, E1). A
ducted sink of 15 channels, s = 2.18 mm, t = 1.25 mm, L = 115 mm, H = 49 mm, k = 200 W/m·K, heated evenly over the
base, air at channel velocity 1.877 × the approach velocity U_a. Each test is reduced to a channel Nusselt number on
the mean fin-root temperature, Nu_b = Q_ch·s / (k·2LH·(T_s − T_a)), against Re_b* = (ρUs/μ)(s/L).

What we compare against: their analytical model, Nu_b = η·Nu_i, which matched their measurements with **2.1% RMS
and 6% at most** over Re_b* ≈ 10–35. The raw data points are not in hand, so the model stands in for them within that
band. Ours is reduced the same way (`node validation/teertstra.js`); "fins" counts the fins' heat only, as their
definition does, "fins + floor" adds the base between the fins.

| U_a (m/s) | Re_b* | η (model) | Nu_b, their model | Nu_b, ours (fins) | vs model | Nu_b, ours (fins + floor) | vs model |
|---|---|---|---|---|---|---|---|
| 2 | 10.1 | 0.846 | 2.062 | 2.121 | +2.9% | 2.184 | +5.9% |
| 3 | 15.2 | 0.818 | 2.463 | 2.549 | +3.5% | 2.627 | +6.6% |
| 4 | 20.3 | 0.798 | 2.751 | 2.885 | +4.9% | 2.976 | +8.2% |
| 5 | 25.4 | 0.782 | 2.981 | 3.129 | +5.0% | 3.229 | +8.3% |
| 6 | 30.4 | 0.769 | 3.174 | 3.388 | +6.7% | 3.497 | +10.2% |
| 7 | 35.5 | 0.758 | 3.343 | 3.774 | +12.9% | 3.900 | +16.7% |
| 8 | 40.6 | 0.748 | 3.494 | 4.274 | +22.3% | 4.425 | +26.7% |

(Normal grid; the fine grid differs by 0.1% or less.)

**Laminar range, U_a 2–6 m/s: +2.9% to +6.9%**, like for like. The spec's prototype, with a layered coolant, landed
+2.3% to +4.9%; the spec puts the single mixed layer we use at 0.7–0.9% high on this geometry, which accounts for
most of the difference. Stacked on their model's own 6%, ours is within about ±10% of these measurements, as the
spec expects for a ducted laminar plate sink.

**At 7–8 m/s the channel Reynolds number passes 2300** (Re_Dh ≈ 3600 and 4100) and the solver blends toward
Gnielinski, over-predicting by 13% and 22%. Their measurements stay on the laminar curve to Re_b* ≈ 35 (U_a ≈ 7 m/s):
the flow in a 115 mm channel is still developing (hydrodynamic entry length about 0.05·Re·D_h ≈ 0.75 m), and a
transition criterion of Re_Dh = 2300 belongs to developed flow. The page flags this regime as transitional (±25%), so
the answer stays inside its stated band, but the evidence says the blend starts too early for short, smooth-entry
channels. Open item: move the onset for developing channels (for example on the boundary layer's Re_x at the
outlet), checked against more data than one sink before it changes, since a fan's swirl or blunt fin edges can trip
a real sink's flow earlier than a wind tunnel's.

## CFD. The solver against OpenFOAM, one channel

Tier 2 of the spec (§6), first case: OpenFOAM v2506 `chtMultiRegionSimpleFoam` (the `opencfd/openfoam-default:2506`
image, native arm64, in Docker), laminar, on one channel of a ducted plate-fin sink heated evenly over its base:
half a fin and half a gap between symmetry planes, the base under them, a no-slip adiabatic shroud on the tips,
uniform inlet velocity. All-hex blockMesh graded to the walls and the leading edge, split into fluid and solid
(`server/cfd/channel.js`). The solver runs the same sink, heated the same way. Both use air properties near the
coolant's mean temperature. The scripts are `node validation/cfd-channel.js` and `node validation/cfd-matrix.js`.
On the local server, the page's "Check with CFD" and the MCP tool `run_cfd_check` run the same comparison on the
design on screen.

**Mesh study, the default sink** (100 × 100 mm base 6 mm, 20 fins 35 × 1.2 mm, 3 m/s, 60 W, 25 °C inlet; Re_Dh 1713):

| Quantity | Solver | CFD, 47k cells | CFD, 148k cells | Solver vs CFD (148k) |
|---|---|---|---|---|
| Base underside, mean rise (°C) | 14.14 | 15.19 | 15.13 | −6.5% |
| Base underside, hottest rise (°C) | 15.06 | 16.03 | 15.97 | −5.7% |
| Coolant rise (°C) | 4.83 | 4.85 | 4.85 | −0.3% |
| Fin tip rise, mid-length (°C) | 12.27 | 13.15 | 13.09 | −6.3% |
| Fin root rise, mid-length (°C) | 13.89 | 15.04 | 14.99 | −7.3% |
| Fin tip rise, outlet end (°C) | 13.15 | 14.01 | 13.96 | −5.8% |
| Pressure drop along the channel (Pa) | 13.33 | 13.38 | 13.56 | −1.7% |

CFD converges with the mesh: 0.4% on temperatures and 1.3% on pressure drop between the two meshes (cell sizes 1.5
apart). Energy balance −0.16% and −0.19%; monitors unchanged over the last 200 iterations. **Run time on the M5: 36 s
for 47k cells, 2.1 min for 148k** (8 MPI processes, 2000–2500 iterations), against the spec's estimate of 5–20 min
for this case. The solver: 0.2 s for the whole sink.

**Matrix** (47k-cell mesh):

| Fins | Approach (m/s) | Re_Dh | Regime (solver) | Base rise, solver (°C) | Base rise, CFD (°C) | Solver vs CFD | Δp, solver (Pa) | Δp, CFD (Pa) | Solver vs CFD | CFD time |
|---|---|---|---|---|---|---|---|---|---|---|
| 20 | 1.5 | 844 | Laminar | 19.80 | 20.09 | −1.5% | 5.26 | 5.31 | −1.0% | 0.6 min |
| 30 | 3 | 1193 | Laminar | 8.83 | 8.99 | −1.8% | 35.02 | 33.87 | +3.4% | 0.6 min |
| 24 | 3 | 1435 | Laminar | 11.54 | 12.04 | −4.1% | 19.62 | 19.34 | +1.4% | 0.6 min |
| 20 | 3 | 1713 | Laminar | 14.14 | 15.19 | −6.9% | 13.33 | 13.38 | −0.3% | 0.6 min |
| 12 | 3 | 2629 | Transitional | 24.70 | 27.46 | −10.1% | 5.34 | 6.11 | −12.5% | 0.5 min |
| 20 | 6 | 3450 | Transitional | 10.55 | 11.56 | −8.8% | 28.73 | 35.16 | −18.3% | 0.5 min |

(The 24-fin row is from the MCP check; the rest from `validation/cfd-matrix.js`.)

**What it says.**

- **Laminar channels: the solver's temperature rises are 1.5% to 7% below CFD**, growing with Reynolds number, and
  its pressure drop is within 3.4%. The coolant's rise agrees to 0.3% everywhere (both conserve energy). The solver
  slightly over-predicts heat transfer, as against Teertstra's measurements (+3% to +7% on Nu, E1 above): two
  independent comparisons, the same direction and size. Likely contributors, not yet separated: the laminar
  composite's fully developed limit assumes all four duct walls heated where the shroud is adiabatic, and its
  aspect-ratio dependence is verified for parallel plates only (spec §8, item 3; this channel's aspect ratio is
  0.11); the single mixed coolant layer (0.7–0.9% by the spec's estimate).
- **Re_Dh 2300–4000: the solver is 9–10% low on temperature and 12–18% low on pressure drop** against laminar CFD.
  The solver blends toward fully developed turbulent correlations from Re_Dh 2300, and in a short channel that loses
  the developing flow's large entrance pressure drop. Laminar CFD can't say whether the real flow stays laminar, but
  Teertstra's measurements did, to Re_Dh ≈ 3600. Both point the same way: for short channels with a smooth inlet the
  transition blend starts too early. Not changed yet: a fan's swirl or blunt fin edges can trip a real sink's flow
  earlier, so the fix (an onset that depends on how far the flow has developed, with an inlet-turbulence choice)
  needs data with a turbulent inlet too. Until then the page flags this range ±25%.
- Every difference is inside the solver's stated expected error (±10% laminar, ±25% transitional).

### A liquid cold plate

`node validation/cfd-liquid.js`: a copper cold plate (base 100 × 100 × 3 mm, 50 plate fins 5 × 0.5 mm, 1.5 mm
gaps), water at 25 °C and 2 L/min, 300 W over the base; Re_Dh 235, Pr ≈ 6. The solver picks the uniform-flux wall
condition (β = 1), as the spec expects for a cold plate.

| Quantity | Solver | CFD, 47k cells | CFD, 148k cells | Solver vs CFD |
|---|---|---|---|---|
| Base underside, mean rise (°C) | 4.678 | 4.838 | 4.809 | −2.7% |
| Base underside, hottest rise (°C) | 6.041 | 6.172 | 6.135 | −1.5% |
| Coolant rise (°C) | 2.160 | 2.159 | 2.159 | 0.0% |
| Fin tip rise, mid-length (°C) | 4.054 | 4.003 | 3.988 | +1.7% |
| Fin root rise, mid-length (°C) | 4.611 | 4.706 | 4.682 | −1.5% |
| Fin tip rise, outlet end (°C) | 5.149 | 5.167 | 5.150 | −0.0% |
| Pressure drop along the channel (Pa) | 53.90 | 54.70 | 55.15 | −2.3% |

Mesh-converged within 0.6%, energy balance −0.02%, 0.5 and 2.1 min. **Within 3% everywhere**: the laminar
composite, the uniform-flux branch and the liquid property ratios hold up at Pr 6.

### The whole sink with its real source: spreading

`node validation/cfd-sink.js`: the default plate-fin sink with its 30 × 30 mm, 60 W source in the middle (no
interface material, so both see the same base), half of it in OpenFOAM with a symmetry plane down the middle
(`server/cfd/halfsink.js`: a block edge at every fin face and source edge, the source a patch of its own).

| Quantity | Solver | CFD, 299k cells | CFD, 979k cells | Solver vs CFD (979k) |
|---|---|---|---|---|
| Source surface, hottest rise (°C) | 21.03 | 22.02 | 21.89 | −3.9% |
| Source surface, mean rise (°C) | 19.55 | 20.50 | 20.36 | −4.0% |
| Coolant rise (°C) | 4.83 | 4.85 | 4.85 | −0.4% |
| Pressure drop along the channels (Pa) | 13.33 | 13.58 | 14.16 | −5.9% |

Temperatures mesh-converged within 0.7% (pressure drop 4.1%, the leading edges). Energy balance −0.14%. The
299k-cell run took 4.2 min for its fixed 3000 iterations; the 979k-cell run was stopped at iteration 960 with its
monitors unchanged for 200 iterations (5.9 min to there). **The solver is within 4% of CFD on the hottest source**,
closer than on the channel alone: its base conduction and spreading are exact finite volumes, and the channel
bias (−6%) is diluted by the spreading rise it gets right. Its 11k unknowns took 0.23 s.

**Not covered yet by CFD:** pins and strips (snappyHexMesh), open sinks with bypass (the duct and plenums around the
sink; checked against wind tunnel measurements instead, docs/bypass.md), and a transient case.

### Offset strip fins

**One channel** (`server/cfd/channel.js`, strips): the cell runs from one fin's middle plane to the half-pitch line,
which holds half of that fin's strip in the even rows and half of the next fin's in the odd rows (each odd row half a
pitch across), symmetry planes on both sides. One block per row, three bands across, each block solid or fluid by
whose strip it holds: all hex, conformal, cells fine at each strip's leading edge, where its boundary layer starts
again. The default strip sink (100 × 100 mm base 6 mm, 20 fins 30 × 0.5 mm in 7 rows of 14.3 mm, 3 m/s, 60 W,
25 °C inlet; Re_Dh 1595, transitional), heated evenly:

| Quantity | Solver | CFD, 60k cells | CFD, 191k cells | Solver vs CFD (191k) |
|---|---|---|---|---|
| Base underside, mean rise (°C) | 13.50 | 13.48 | 13.50 | −0.0% |
| Base underside, hottest rise (°C) | 14.20 | 14.51 | 14.54 | −2.4% |
| Coolant rise (°C) | 5.65 | 5.66 | 5.66 | −0.3% |
| Fin tip rise, mid-length (°C) | 9.46 | 9.26 | 9.32 | +1.5% |
| Fin root rise, mid-length (°C) | 12.71 | 13.13 | 13.22 | −3.9% |
| Fin tip rise, outlet end (°C) | 10.74 | 10.94 | 11.02 | −2.5% |
| Pressure drop along the channel (Pa) | 14.96 | 13.30 | 13.64 | +9.6% |

14 s and 62 s on 2 cores; each settled by its residual targets in about 250 iterations, the laminar solve steady at
this Re. Manglik & Bergles' j and f hold here: every temperature within 4%, the pressure drop 10% high, inside the
solver's ±20% for strips. (A first mesh fine at each strip's trailing edge instead read the drop at
15.9 Pa: the leading edge is where the resolution matters.)

**In an open duct** (`server/cfd/duct.js`, strips: the box's lines on both rows' fin faces and every row's ends, each
strip cut out as its own box). The same sink with 5 mm side and tip clearances, flow only:

| Quantity | Solver | CFD k-ω SST, 704k (8 cells a strip) | SST, 1.03M (16 a strip) | Laminar, 1.03M | Solver vs SST 1.03M |
|---|---|---|---|---|---|
| Share of the air through the fins (%) | 72.7 | 71.3 | 71.3 | 70.3 | +2.0% |
| Velocity between the fins, mid-length (m/s) | 3.11 | 3.03 | 3.03 | 2.99 | +2.5% |
| Pressure drop, floor 5 mm before to after (Pa) | 14.27 | 9.46 | 9.38 | 8.95 | +52% |
| Pressure drop, mixed out (Pa) | 11.21 | 7.08 | 6.99 | 6.78 | +60% |

276 s, 439 s and 265 s on 2 cores. The split holds. The pressure drop doesn't, and not for the CFD's want of cells or
its turbulence model: doubling the cells along each strip moves it 1%, laminar 5%. Nor is the strips' friction the
cause: the enclosed channel above agrees within 10% inlet to outlet, and once the momentum the developing profile
takes up there (about 0.2·ρU², not drag) is set aside, the channel's drag and the duct's agree within about 8%. So the
gap is in how the solver turns an open sink's split into its pressure drop (the exit-plane and mixed-out forms,
`split` in engine/thermal/correlations.js), which for plates reads +34% and +17% on the default open sink. Open: no
measured open strip sink to settle it; until then the CFD check flags it on the page.

### Pin fins

**One column of half-pin cells** (`server/cfd/pinMesh.js`, `channel.js`): from the line through a row's pin centres
to the line half a pitch across, symmetry planes on both (in line, every pin on the first; staggered, the odd rows' on
the second), the base under them and the shroud on the tips, heated evenly. Each cell is ten blocks: an O-grid of
four fluid blocks around the half pin, fine at its wall, and six solid inside; mirrored or without a pin the cell
keeps the same splits on its edges, so the bank is all hex and conformal. The default pin sinks (10 × 10 pins 4 mm,
35 mm tall, on the default base, 3 m/s, 60 W; Re_D 1266), staggered:

| Quantity | Solver | CFD laminar, 136k | CFD k-ω SST, 136k | Solver vs SST |
|---|---|---|---|---|
| Base underside, mean rise (°C) | 12.94 | 13.87 | 13.93 | −7.1% |
| Base underside, hottest rise (°C) | 13.49 | 14.35 | 14.42 | −6.5% |
| Coolant rise (°C) | 4.83 | 4.83 | 4.84 | −0.0% |
| Pin tip rise, mid-length (°C) | 9.42 | 10.00 | 10.12 | −6.9% |
| Pin root rise, mid-length (°C) | 12.20 | 13.49 | 13.57 | −10.1% |
| Pin tip rise, outlet end (°C) | 10.35 | 10.54 | 10.60 | −2.4% |
| Pressure drop along the cell (Pa) | 62.39 | 84.51 | 80.93 | −22.9% |

226 s and 200 s on 2 cores, energy balance −0.4%. Laminar and SST agree within 1% on the temperatures: the symmetry
planes through the pins hold each wake steady and symmetric, so the turbulence model adds little; SST settles more
cleanly (its last 200 iterations move 0.13% against laminar's 0.65%), and the check uses it. The CFD runs 6–10%
hotter than the solver (the solver's Žukauskas Nu about 15% above the cell's h), inside its ±15–20% for pins, and
reads the drop 23% above Gaddis & Gnielinski's, inside its ±25–30%. Part of that is the base and the shroud, whose friction a tube-bank
correlation leaves out; the 2D cell of docs/pins.md (no end walls) read the friction 39% under at this Re. A steady,
symmetric cell can't have the shedding a real bank has at Re_D ~1300, so for pins the check is evidence, not a verdict.

On a mesh three times finer (416k cells, 704 s) the CFD's rises move 1–2% and its drop 0.5%, so the 136k mesh the
check uses stands. **In line**, the same pins (Re_D 1266, k-ω SST, 136k, 242 s): the CFD runs 23–28% hotter than the
solver on the base and the pins and reads the drop 16% above it. That isn't taken as the solver's error: a steady,
symmetric cell holds each pin's wake still and shields the pin behind it, where a real in-line bank at this Re sheds
and mixes (the reason the solver moved to Martin & Gnielinski's Lévêque route, docs/pins.md); in line, the cell
understates the heat transfer more than staggered. The pin check is evidence for staggered banks and a lower bound
for in-line ones; a time-accurate 3D cell would settle it, at hours a run.
