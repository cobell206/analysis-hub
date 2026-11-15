# Open sinks: the bypass split against measurements and CFD

An open sink sits in a duct with room around it, and air takes the easy way round. How much goes through the fins
decides the answer. The solver's two-path model (a total-pressure balance between the fins and the bypass, spec
§4.6.2) is checked here against two wind tunnel studies and against CFD of the sink in its ducts. Along the way the
CFD corrected the shrouded sink's pressure drop and an earlier reading of what the experiments' taps measure, and
found heat the solver was missing: the sink's outside, shedding to the bypass. It also found air leaking out over the
fin tips along the sink, which the solver now predicts with nothing fitted. That leakage carries heat the wind tunnels
don't show, so it sits in the spread rather than the result.

## The data

Both studies are as tabulated in R. Hossain, *Optimization of Heat Sinks with Flow Bypass Using Entropy Generation
Minimization*, MASc thesis, University of Waterloo, 2006 (Appendix C and Tables 4.1, 4.5; open access on UWSpace).
`validation/bypass.js` holds every point with its source.

| | Butterbaugh & Kang (1995) | Hossain (2006) |
|---|---|---|
| Sink | aluminium, 46 × 46 mm, 13 fins 53 mm tall, 1.27 mm thick, 2.46 mm gaps, 6 mm base | aluminium, 102 × 101 mm, 28 fins 51 mm tall, 1.0 mm thick, 2.75 mm gaps, 8 mm base |
| Ducts | shrouded; tip clearance 13–102 mm; side clearance 13–152 mm in total; one with both | four, from 3 mm clearances to 1.75× the sink's width and height |
| Duct velocity | 1–4 m/s | 1–3 m/s |
| Measured | Rth and ΔP_hs, 44 points each | Rth and ΔP_hs, 20 points each |

Rth is the mean base temperature (thermocouples on the base's upstream and downstream faces) over the inlet air, per
watt; ΔP_hs the static pressure across the sink from floor taps 5 mm before and after it. Hossain heated the whole
base; Butterbaugh & Kang's heater size isn't given. Two transcription slips in the thesis are corrected (noted in
the script).

**Both sinks have their outer fins flush with the base's edges** (28 × 1.0 + 27 × 2.75 = 102 mm; 13 × 1.27 +
12 × 2.46 = 46 mm). The solver's default even pitch leaves half a gap at each edge, which made these channels 4–8% too
narrow; the setting "Fins across the base: flush with the edges" (`fin.layout: 'edge'`) is used for both.

## CFD of the sink in its duct

`server/cfd/duct.js`: OpenFOAM's simpleFoam, k-ω SST with Spalding's wall law (the bypass and the wake are turbulent;
the channels stay laminar under it), half the duct by symmetry, a graded blockMesh box with the fins cut out, the
duct's floor at the base's top. 140–590k cells (Hossain's the larger), one to fourteen minutes a point on 2 cores,
each run stopped once its answers settle. `node validation/cfd-duct.js` runs Butterbaugh & Kang's 44 points (`--src h06`: Hossain's 20).

**The CFD reproduces the measured pressure drops** where the experiments read them, on the floor 5 mm either side:

| Ducts | CFD against the measured ΔP_hs |
|---|---|
| shrouded (4) | mean −1.1%, rms 6.3% |
| side clearance only (20) | mean −0.1%, rms 7.7% |
| tip and side (4) | mean −4.6%, rms 9.9% |
| tip clearance only (16) | −13% … +5%, except 46 × 155 mm: +47 … +59% |
| Hossain, 3 mm clearances (5) | −3 … −8% |
| Hossain, open (15) | mean −14%, rms 14%, −4 … −18% |

Butterbaugh & Kang's 1 m/s points read 0–20% low, and their tallest duct's taps are unexplained. Hossain's open ducts
read low at every speed by a similar amount, where the downstream tap sits in the wake: a steady RANS model of a
bluff body's wake typically under-predicts the suction behind it, which would do this. The shrouded sink's answers move 2% on
a mesh 1.5× finer, and not at all with the turbulence model off.

## What the taps read (a correction)

This page used to say the taps read the drop after the fins' wakes have mixed out, because the solver's mixed-out
drop matched them. The CFD says otherwise. Behind Butterbaugh & Kang's shrouded sink at 2 m/s the cross-section's mean
static pressure, from the upstream tap:

| Where | Drop (Pa) |
|---|---|
| The fins' exit plane | 12.8 |
| The downstream tap, 5 mm on | 12.1 |
| 20 mm on | 10.4 |
| 80 mm on (mixed out; the drag on the fins over the duct's area: 8.7) | 9.0 |

**The taps read the drop to the exit plane, less 3–6%.** The jets leave the channels with a developed laminar profile
(the CFD's momentum flux 1.19× a uniform jet's), and mixing them out recovers a third of the drop, 80 mm downstream.
The solver's old mixed-out drop matched the taps by two errors cancelling: its fin path's loss was 15% too high, and
its exit recovery too small.

**Behind an open sink the downstream tap sits in the sink's wake**, at its base pressure: the taps read 2–4× the drop
a fan sees once the streams have mixed. They test the wake, not the fan's load.

## The fin path's loss, fixed

Duct CFD of two shrouded sinks (Butterbaugh & Kang's, σ 0.64; the page's default sink, σ 0.76; Re_Dh 480–1900), set
against the solver's (1 + K_c + friction)·½ρU²:

- **Entry: no loss of its own in laminar flow.** The apparent friction (Shah's, which the solver uses) starts from a
  uniform profile at the channels' mouth and already carries the entrance's excess shear and the profile's growing
  momentum. Beyond it the CFD leaves −0.1 … 0 at Re_Dh 960–1900 (−0.2 at 480). K_c = 0.42(1 − σ²), a turbulent
  sudden contraction's, now enters with the turbulent share only. The friction itself was already checked against
  laminar channel CFD within 2% (docs/validation.md).
- **Exit: the profile's momentum.** Mixing out in a duct of the sink's face recovers ρ(βσU² − σ²U²), so
  K_e = 1 − 2βσ + σ², with β the jets' momentum flux over a uniform jet's: 1 + 0.2·√(x⁺/0.011) for laminar flow
  between plates (1.2 developed; the CFD's 1.19 and 1.16 against this 1.19 and 1.18), 1 turbulent. At β = 1 this is
  Borda–Carnot's (1 − σ)²; for these sinks it is now negative.

| Shrouded sink | CFD | Solver before | Solver now |
|---|---|---|---|
| B&K, to the exit plane, 1 / 2 / 3 / 4 m/s (Pa) | 4.46 / 12.61 / 24.19 / 38.94 | +15 / +16 / +15 / +15% | +8 / +4 / +2 / 0% |
| B&K, mixed out, 2 m/s | 8.72 (drag) | +36% | +4% |
| Default sink, to the exit plane, 3 m/s | 16.88 | +12% | +2% |
| Default sink, mixed out, 3 m/s | 10.92 (drag) | +42% | +4.5% |
| B&K's taps against the solver's exit drop | | +8 … +25% | +1 … +10% |

**Which drop the fan sees depends on what follows the sink**, so a ducted sink now says (`coolant.exit`, "After the
sink"): *into open air* (the default: a case, a room, a plenum; the jets' head is lost and the fan works against the
drop to the exit plane) or *a duct carries on* at the sink's face (they mix out and recover a third of it). An open
sink is in a duct by definition: the mixed-out drop.

## The split

The two-path balance gives both streams the same exit pressure; without more it sent 85–95% of the air round a sink
with wide clearances, where the measured pressure drops and resistances say far less. Behind a bluff block the pressure
falls below the stream's (its base pressure), and the fins exhaust into that wake. With the fins' exit C_w·½ρU_b²
lower:

  (1 + K_c + friction)·½ρU² = (bypass loss + C_w)·½ρU_b²

**What the CFD says about the split.** Solved point by point for the share of the duct's air through the fins at
mid-length, C_w runs from below zero in the tightest ducts (6.5 mm beside the sink, or 13 mm over it; Hossain's 3 mm
all round) to 0.2–0.5 in the widest, and falls with speed. On average: 0.3 on Butterbaugh & Kang's 40 open points,
0.31 on Hossain's 20, two sinks a factor of two apart in width.

The measured resistances used to want more: 0.45 (Butterbaugh & Kang) and 0.6 (Hossain), compared as each open
duct's Rth less the tightest duct's at the same speed, so whatever the setup adds (such as the heater's spreading)
cancels. The page used C_w 0.5 between the two, and said that the measurements wanted more heat out of an open sink
than the solver's channels gave. They did, and the next section finds where it goes.

### The outside's heat

Duct CFD with heat (`validation/bypass-heat.js`): the fins and the base's top held at one temperature, a passive
temperature carried by the flow, so the heat the air takes away is the sink's conductance for infinitely conductive
fins. The solver is run the same way (conductivity 10⁶ W/m·K) and set to the CFD's own split (C_w solved per point),
so what's left is heat transfer, not the split; each study's shrouded duct at the same speed is the reference (there
solver and CFD agree within 1–2%). Butterbaugh & Kang's sink and Hossain's widest duct, the CFD's conductance over the
solver's, adding the outside's heat and then the leakage over the tips (next section):

| Duct | V (m/s) | Clearance | C_w for the CFD's split | Solver's channels only | With the outside's heat | And the leakage over the tips |
|---|---|---|---|---|---|---|
| 46 × 91 | 2 | tip 38 mm | 0.25 | +2.8% | +2.4% | −0.1% |
| 46 × 91 | 1 | tip 38 mm | 0.46 | +7.8% | +6.9% | +0.7% |
| 59 × 53 | 2 | side 6.5 mm a side | −0.18 | +5.4% | −1.9% | −1.9% |
| 148 × 53 | 2 | side 51 mm | 0.25 | +6.3% | −1.5% | −1.5% |
| 148 × 53 | 1 | side 51 mm | 0.49 | +13.3% | +2.1% | +2.1% |
| 198 × 53 | 2 | side 76 mm | 0.40 | +6.4% | −1.4% | −1.4% |
| 198 × 53 | 1 | side 76 mm | 0.72 | +10.3% | −0.6% | −0.6% |
| 97 × 78 | 3 | both | 0.18 | +9.1% | +1.1% | −1.7% |
| 97 × 78 | 2 | both | 0.26 | +12.3% | +3.5% | −1.1% |
| 97 × 78 | 1 | both | 0.46 | +24.1% | +10.5% | −2.7% |
| 46 × 155 | 3 | tip 102 mm | 0.63 | +1.0% | +0.8% | −1.7% |
| 46 × 155 | 2 | tip 102 mm | 0.76 | +3.8% | +3.4% | −0.6% |
| 46 × 155 | 1 | tip 102 mm | 1.07 | +12.0% | +10.9% | +0.1% |
| Hossain's, 178 × 89 | 2 | both | 0.33 | +11.8% | +9.9% | −1.3% |
| Hossain's, 178 × 89 | 1 | both | 0.52 | +47.2% | +37.1% | −1.3% |

(1 m/s, and Hossain's: 3000 iterations; every point's conductance moves less than 0.5% over its last 200. Hossain's
178 × 89 mm at 1 m/s took 7000: at 4000 it was still rising 0.9% per 200 iterations, a slow steady approach, and it
settled 2.4% higher. Its reference, the 108 × 54 mm duct at 1 m/s, has 82.2% of the air through the fins in the CFD;
the solver reaches 84.9% at most with C_w held to −1 or above, and is taken there, which moves its conductance by about
1%. Below about −1.2 the bypass's loss over a short stretch goes negative and the leakage model starves the channels'
front.)

**The outer fins' outside faces.** With a side clearance, the outer fins' outside faces stand in the bypass, and the
solver had given them no channel and so no heat. Now every face that sits in the bypass rather than a channel (those
outside faces, and every tip under a tip clearance) convects to the bypass air at the inlet temperature, as a laminar
flat plate from the sink's leading edge at the bypass velocity (`bypassH`; mean of h_x = 0.332·Re_x^½·Pr^⅓·k/x over
each face's stretch). Nothing is fitted (`BYPASS.outside` = 1): it brings the side ducts from 5–6% short to within
2%, and the doubly open duct from 12% to 3.5%. A plate's h runs a little high there, as expected, where the bypass
separates at the sink's front corner.

That left the tip ducts at 1 m/s 7–11% short, and the ducts open over and beside the sink at 1 m/s 10% (B&K's 97 × 78)
and 37% (Hossain's 178 × 89, 38 mm each way, 11% of the air through the fins).

### Leakage over the tips

With a tip clearance the fins' share falls along the sink (46 × 155 mm at 1 m/s: 22% of the duct's air at the front,
15% at the back; Hossain's 178 × 89 mm at 1 m/s: 1.6× the mid-length share at the front, 0.7× at the back). The air
leaves over the tips into the bypass. With side clearance only it doesn't: the outer fins wall the channels in. The
front of the channels carries more air than the split's single velocity, and in a slow channel, where the air between
the fins comes close to their temperature, that front air is what carries the heat. Fed the CFD's own profile, the
solver's heat at the CFD's split comes within −1.6 … +1.4% at every tip point (from +11%).

**The model** (`tipLeak`): over the channels' open tops the two streams share one static pressure at every plane, so
the split's balance holds plane by plane. At x, the channels' loss from the upstream total pressure (entry and friction
over [0, x]) equals the bypass's over the same stretch, wake term included. Friction mounts along the channels, so
their share falls. The profile is taken relative to its mid-length value, where the split itself stands. Nothing is
fitted. Against the CFD's share along 40 tip-clearance ducts (flow-only runs, both studies, 10–90% of the length):

- Hossain's 101 mm sink: within 0.044 of the mid-length share everywhere, the fall from front to back within 12%.
- Butterbaugh & Kang's: within 0.04 for the tip ducts up to 91 mm. The tallest (46 × 155) and the duct open over and
  beside it (97 × 78) fall 1.2–1.6× the CFD's (0.14 at worst). The shortest clearance (46 × 66) falls about 0.6× the CFD's.

The solver then sheds the CFD's heat at its split within −2.7 … +2.1% at all 15 settled points (the last column above).

**The measurements don't want it.** As each open duct's Rth less the tightest duct's at the same speed (C_w 0.3):

| | Butterbaugh & Kang (40) | Hossain (15) |
|---|---|---|
| Without the leakage | rms 0.028 K/W, mean −0.018 | rms 0.029, mean −0.008 |
| With it | rms 0.040, mean −0.030 (46 × 155 at 1 m/s −0.156) | rms 0.041, mean −0.033 |

As absolute Rth less one setup offset per study (taking the heater's unknown spreading as a constant resistance, which
doesn't lean on each speed's tightest duct): Butterbaugh & Kang rms 0.028 without, 0.027 with (neutral); Hossain
0.017 without, 0.031 with. No C_w recovers it: with the leakage, Hossain stays at a mean of −0.025 K/W or below for
every C_w from 0.1 to 0.4.

So the CFD and the wind tunnels disagree, and not because of the solver. With the solver matching the CFD's heat (fins
of real conductivity barely change it), the CFD's penalty for opening the duct (ΔRth) is 1.1–2.4× smaller than measured,
the most at low speed with wide clearances: B&K 46 × 155 at 1 m/s 0.19 K/W against 0.46 measured; 198 × 53 at 1 m/s
0.36 against 0.55; Hossain 178 × 89 at 2 m/s 0.045 against 0.09, at 1 m/s 0.14 against 0.24. The solver without the leakage
matched the measurements because two things cancel. At low speed in wide ducts its split puts less air through the
fins than the CFD's (C_w 0.3 against the 0.5–1.07 the CFD wants), and it misses the leakage's heat. Both lower the heat
the way the wind tunnels' did.

What makes the tunnels' open ducts worse than the CFD's isn't known. Candidates: the approach flow (the CFD's inlet is
uniform, with 1% turbulence); steady RANS of a bluff body's wake at Re_H 3000–15 000; buoyancy at 1 m/s (the sink 35–60 K
above the air; unmodelled in both); the setups' heat losses. The CFD's floor taps read 4–18% under Hossain's in the open
ducts, so its wake suction is if anything too weak, which would put too little air through the fins, not too much.

**What the solver does**: the result follows the measurements (no leakage), and the spread's low end has the leakage
(the CFD's physics) in it. On Hossain's 178 × 89 at 1 m/s that's 0.420–0.547 K/W about 0.547 (measured 0.51); on B&K's
46 × 155 at 1 m/s 0.999–1.138 (1.16). `solveSteady(d, { leak: true })` turns it on.

### C_w = 0.3

With the outside's heat in, the measured resistances want what the CFD's flow wants:

| C_w | Split against CFD, B&K (40) | Hossain (20) | ΔRth against measured, B&K (40) | Hossain (15) |
|---|---|---|---|---|
| 0.5 without the outside (before) | +6.3%, rms 8.8% | +4.7%, rms 5.7% | rms 0.024 K/W | 0.030 |
| 0.5 | +6.3%, rms 8.8% | +4.8%, rms 5.7% | 0.042 | 0.028 |
| 0.4 | +4.1%, rms 7.7% | +2.7%, rms 4.4% | 0.034 | 0.028 |
| **0.3** | **+1.8%, rms 7.4%** | **+0.4%, rms 4.3%** | **0.028** | **0.029** |
| 0.2 | −0.7%, rms 7.9% | −1.9%, rms 5.7% | 0.025 | 0.032 |

(The data are to ±0.005 K/W.) At 0.3 the split matches the CFD on both sinks on average, and the measured ΔRth are
as well fitted as before (B&K mean −0.018 K/W, −0.053 … +0.046; Hossain mean −0.008, −0.055 … +0.063). One constant for the flow and
the heat, where the page had two that disagreed. The worst split points are the widest ducts at 1 m/s (B&K 46 × 155
−22%, 198 × 53 −17%; Hossain 178 × 89 −10%), which want C_w near 0.5–1.

**Pressure drop of an open sink.** The solver's drop once the streams have mixed (what a fan sees), against the CFD's
drag on the fins over the duct's area, at C_w 0.3:

- Butterbaugh & Kang (5 open points, 3 m/s but 198 × 53 at 2): 46 × 91 −9%, 59 × 53 −27%, 148 × 53 +13%, 97 × 78 +14%,
  198 × 53 +3%. Tight side clearances low, wide ones high.
- Hossain (20): mean +3%, rms 12%, −13 … +28%. High at speed in the wider ducts: 178 × 89 from −12% at 1 m/s to +28%
  at 3. The solver's drag there grows about as U^1.8, the CFD's as U^1.5.

So within about 20% typically, 28% at worst (it was 37% at C_w 0.5). Its drop to the fins' exit (with the wake's
suction) against the taps in the wake: Butterbaugh & Kang mean +2%, rms 19%; Hossain mean −3%, rms 18%, −31 … +24%.

## The absolute level

Against the absolute measurements the solver reads about 11% low on Rth (too optimistic): Butterbaugh & Kang mean
−10.9% (rms 12.0%), Hossain −10.9% (rms 12.2%), every point shrouded and open (−9.3% and −10.1% before the outside's
heat; the shrouded points don't move).

- **Butterbaugh & Kang:** a near-constant offset at every speed, shrouded or not, points to a conduction resistance
  in their setup, most likely a heater smaller than the base. Hossain's model of their test carries an extra ~0.1 K/W
  too, so he probably had the heater size from their paper. We don't.
- **Hossain:** the thesis gives two geometries for his sink (Appendix C: 1.0 mm fins and 2.75 mm gaps; Table 3.1:
  1.2 mm and 2.25 mm). Only the first spans the 102 mm base with flush fins, and it is the one used. This page used
  to say his pressure drops sat 35–45% above the solver's; that compared his taps with the solver's old mixed-out
  drop. CFD of his ducts with the first geometry reproduces his taps within 3–8% in the tightest duct, and the
  solver's drop to the fins' exit (with the wake's suction) matches his taps, mean −3%, rms 18% (above). So
  the geometry used is consistent with his pressure drops; the second one's narrower gaps would raise them by more than
  half.

For the shrouded case the solver agrees with Teertstra's measured sink (within 2%) and with CFD (within 1%), so the
offset is most likely in what these setups add, not in the fins. Until that's pinned down, the page treats an open
sink's absolute level as ±20% and says so.

## Not covered

- Why the wind tunnels' open ducts lose more than the CFD's (above): the leakage over the tips is left in the spread
  until that's known. The split's own trend with speed: the CFD wants C_w from about 0 in the tightest ducts to 1 in
  the tallest at 1 m/s, which one constant can't follow.
- Leakage over the tips for pin and strip fins: not modelled (their channels aren't walled in either way).
- The outside's heat for pins, and for sinks whose outer fins sit in from the base's edges (the even-pitch layout's
  half channels are taken as channels): only tips are moved to the bypass for those.
- Pin and strip fins in bypass: the wake term applies, but it was fitted on plate fins.
- Turbulent channels: the entry loss and the exit profile follow the turbulent share, but the CFD points are all
  laminar (Re_Dh ≤ 1900).

## Files

`validation/bypass.js` (the data, the CFD reference drops, `node validation/bypass.js`),
`validation/cfd-duct.js` (the CFD sweep), `validation/bypass-cfd.js` (the CFD against the solver and the C_w fit),
`validation/bypass-heat.js` (the heated duct CFD against the solver at the CFD's split),
`server/cfd/duct.js` and `ductFields.js` (the case, its taps, drag, split, heat and pictures),
`cfd/runs/calibrate/duct-bk-base.json`, `duct-h06-base.json` and `duct-heat.json` (the CFD's results, kept so the
checks rerun without CFD), `src/engine/thermal/correlations.js` (`BYPASS`, `split`, `plateCore`, `bypassH`,
`tipLeak`), `src/engine/thermal/assemble.js` (the outside's faces, `out`), `src/engine/thermal/index.js` (`opts.leak`,
the spread), `test/validation.test.js` (the open ducts' resistances against the measurements, their split, mixed-out
drop, heat and share along the sink against the CFD, the shrouded drops against CFD and the taps).
