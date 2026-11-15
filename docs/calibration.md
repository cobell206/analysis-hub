# Calibrating the solver's plate-fin channels against CFD

The in-browser solver couples each wetted face of a plate-fin sink to its coolant stream through one heat transfer
coefficient from a channel correlation. Against conjugate CFD it had three faults, each isolated with CFD and fixed
from physics, with two constants fitted on half the cases and checked on the other half. Inside the calibrated range
(laminar, ducted, gap/height 0.05–0.4) it now agrees with 35 conjugate CFD channels, from air to a Pr 50 glycol, within
−3.3% to +1.2%, and with every independent reference within 1.7%.

All CFD here is OpenFOAM (our develop build, cfd/openfoam), laminar and constant-property, the single-channel case of
docs/validation.md on its 47k-cell mesh (within 0.5% of the 148k mesh on Nu), stopping on residuals of 10⁻⁶ (10⁻⁷
for h). Each channel run takes 11–16 s on the laptop.

## 1. The fully developed limit assumed four heated walls

**How it was isolated.** Channels whose solid has a conductivity of 20 000 W/m·K, so the walls are isothermal and
fin conduction drops out: what is left is the convection the correlation predicts. CFD's mean Nusselt number comes
from the coolant's energy gain and the log-mean difference to the wall (`node validation/cfd-calibrate.js iso`).

**What it showed.** The composite (spec §4.4.1) was right at short x* and 4–8% low at long x*, where the fully
developed limit dominates. That limit was Shah & London's rectangular-duct fit, which heats all four walls; a heat
sink channel heats three (the fins and the base) under an adiabatic shroud.

**The fix.** The exact fully developed Nusselt numbers for the three-wall channel: `tools/ductNu.js` solves the
cross-section's velocity and temperature (isothermal: an eigenproblem; uniform flux: a Poisson equation) by finite
volumes. It reproduces Shah & London's four-wall values within 0.3% (f·Re within 0.2%) before giving the three-wall
ones:

| r = gap / fin height | 0.05 | 0.1 | 0.2 | 0.4 | 1 | 2 | 5 |
|---|---|---|---|---|---|---|---|
| Nu_T, three walls | 6.81 | 6.19 | 5.26 | 4.19 | 3.03 | 2.59 | 2.98 |
| against the four-wall fit | ×1.03 | ×1.05 | ×1.09 | ×1.14 | ×1.02 | ×0.77 | ×0.62 |

`correlations.js` uses the table (`nuFdSink`). Against all 35 isothermal channels (air Pr 0.7, water 6, silicone 20,
water–ethylene glycol 28, water–propylene glycol 50; x* = 0.0008–0.12):

| Fully developed limit | composite / CFD, mean | range |
|---|---|---|
| Four walls (the first 16 channels) | 0.980 | 0.924–1.027 |
| **Three walls (all 35)** | **1.006** | **0.969–1.033** |

The ±3% left is the composite's own shape (slightly low at long x*, slightly high at short); nothing was fitted.

## 2. The wall condition and the uneven wall

With real solids (aluminium or copper), two more things decide the answer. The solver blends the isothermal-wall (T)
correlation toward the uniform-flux (H) one by a share β (in developing flow H is up to 25% above T). And it couples
the whole wall with one h, while a real fin is cooler at its tip than its root.

**A confound, first.** The solver corrects a liquid's h for its properties at the wall (the Pr ratio and the
viscosity ratio); the CFD has constant properties, so it can't show that effect. With the wall 10 K above the
coolant, that was 3–5% of h in water, and the first calibration (a constant β = 0.12, fitted with it on) had absorbed
it. Every comparison below runs the solver with constant properties at the CFD's temperature (`opts.constProps`).

**Splitting the error.** Splitting the base rise at the wetted wall's mean temperature showed the solver's
conduction drop (base to wall) 4–10% smaller than CFD's and its convection drop (wall to coolant) up to 7% larger:
two errors cancelling. The solver's own grid is converged (four resolutions within 1%), so this is the model.

**The uneven wall, exactly.** `tools/ductConjugate.js` solves the fully developed conjugate cross-section (the
fluid's velocity and temperature, the fin and base by conduction, the wall shared) and the solver's assumption on
the same solid (one h). The exact solution runs hotter: by 1–2% for air fins, 4–18% for water fins of efficiency
0.9–0.5, double at efficiency 0.19. Giving the one-h model the corners' low local h recovers only part of that; the
rest is the coolant redistributing heat across the channel. The factor on h that closes the gap, φ_FD, depends only
on r and the fin parameter mH = H·√(2h/(k_s·t)) (fin and base thickness move it by under 0.003), so the solver
carries it as a table.

**The wall condition.** With the composite's own error on each channel taken out (its isothermal run) and φ_FD
applied, the β that matches CFD follows one parameter across air and liquids: how well the solid evens out the wall
along the flow against the coolant taking heat off it,

  m_x·L = L·√(h̄_T·P_wet / (k_s·A_solid)), per channel: A_solid = (s + t)·t_b + t·H, P_wet = 2H + s

| m_x·L | under 1 | about 2 | about 5 | 8 and above |
|---|---|---|---|---|
| β that matches | 0.14–0.16 | 0.25–0.4 | 0.6–0.85 | 0.8–0.95 |

Air sinks sit at m_x·L 0.7–2 (their aluminium evens out a weak h: close to an isothermal wall); liquid cold plates at
3–12 (a strong h the solid can't keep up with: close to uniform flux). The spec's rule for β, the wall's computed
rise over the coolant's, gave 1.0 for every liquid and rose with Re in air where the CFD's fell.

**The fit.** Two forms, three constants, by grid search on the fitting half (air at r 0.05 and 0.2, water at r 0.1,
every other liquid-sweep channel), air and liquids weighted equally (`node validation/conjugate-fit.js`):

  β = 1 − exp(−(m_x·L / 6.2)^0.9)          φ = φ_FD^0.6

The exponent 0.6 says the developing flow pays less than the fully developed one for the uneven wall; φ_FD taken at
the developing flow's own (higher) h over-corrects by up to 18% and was rejected.

| Model, base rise against CFD | air, fit (6) | air, check (6) | liquids, fit (12) | liquids, check (11) |
|---|---|---|---|---|
| Isothermal wall only | rms 1.8%, 0…+2.4 | rms 1.5%, +0.2…+2.3 | rms 5.5%, −3.1…+9.7 | rms 6.4%, −0.1…+9.3 |
| The spec's rule | rms 4.3%, −9.2…+1.0 | rms 6.0%, −11.5…+0.2 | rms 7.3%, −9.3…−5.5 | rms 6.9%, −9.5…−5.5 |
| First calibration (β 0.12) | rms 0.6%, −0.5…+1.2 | rms 1.4%, −2.5…+0.5 | rms 4.0%, −4.0…+7.4 | rms 4.6%, −1.2…+7.1 |
| **Now** | **rms 0.9%, −1.7…+1.0** | **rms 1.8%, −3.3…+0.3** | **rms 0.9%, −2.3…+0.5** | **rms 0.7%, −1.4…+1.2** |

The worst channel, air at r 0.4 and Re 1600 (−3.3%), is the composite's own error: it reads 2.8% high there with the
wall held isothermal.

## 3. On everything not used to fit it

`node validation/calibration-check.js`, temperature rises against CFD (constant properties, as CFD has them), and heat
transfer against Teertstra et al.'s model (within 2.1% RMS of their measurements):

| Reference | Spec | First calibration | Now |
|---|---|---|---|
| CFD, air channel, 20 fins, 3 m/s (148k cells) | −6.5% | −0.1% | −1.2% |
| CFD, air, 20 fins, 1.5 m/s | −1.3% | −0.2% | −0.8% |
| CFD, air, 30 fins, 3 m/s | −1.7% | +0.3% | −0.6% |
| CFD, air, 24 fins, 3 m/s | −4.1% | 0.0% | −1.0% |
| CFD, half sink, hottest point of the 30 mm source (979k cells) | −3.9% | +0.4% | −0.3% |
| CFD, water cold plate (148k cells) | −2.1% | +5.9% | +0.7% |
| Teertstra et al., 2–8 m/s | +2.9% to +8.7% | −2.3% to +1.4% | −0.7% to +1.7% |

## The range, and what the page says

Calibrated: laminar, ducted plate fins, gap/height 0.05–0.4, mH up to 2, m_x·L up to 12, Pr up to 50. Inside it the
page gives ±5% as the expected error against an experiment (the CFD agreement plus the ±3–5% an experiment carries);
outside it, a caution and ±10%. The spread on the page is the blend moved ±0.15.

Not calibrated: turbulent and transitional channels, open (unducted) sinks, low fins wider apart than they are tall
(φ_FD exceeds 1 there and is capped at 1), pin and strip fins, and the liquid property corrections themselves (they
come from the correlations' literature; checking them needs variable-property CFD).

## Tests

`test/validation.test.js`: the duct solver against Shah & London and the three-wall table; the conjugate table against
the exact solve; the four air channels within 2% and the cold plate within 3% of their CFD; Teertstra within ±4% at
every speed.

## Files

| | |
|---|---|
| `validation/cfd-calibrate.js` | The CFD sweeps: `iso\|real [base\|fine] [filter\|-] [matrix\|liquids]` |
| `validation/conjugate-fit.js` | The fit and the per-channel check |
| `validation/calibration-check.js` | The independent references |
| `tools/ductNu.js`, `tools/ductConjugate.js` | The exact cross-section solves (`ductConjugate.js table` rebuilds φ_FD) |
| `cfd/runs/calibrate/*.json` | The CFD results (the runs themselves are gitignored) |
