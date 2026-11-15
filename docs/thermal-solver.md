# Heat-sink thermal solver: method selection and Tier-1 specification

Status: recommendation and implementable spec, v1. Audience: the engineer implementing the solver in plain JavaScript, and anyone judging how far the results can be trusted.

Evidence tags used throughout:

- **[V]** read from the primary source during this study (paper text or scan).
- **[B]** benchmarked numerically during this study (throwaway prototype and reference solver, not in the repo; the numbers needed to reproduce them are in this document).
- **[M]** standard textbook result written from memory and sanity-checked numerically, but not re-read in the primary source. Re-verify once during implementation (list in section 8).
- **[E]** engineering estimate or modelling choice of this spec, not a published result.

---

## 0. Decision

Build three tiers. They share one parameter set and cross-check each other.

| Tier | What | Where | Cost | Role |
|---|---|---|---|---|
| 0 | Closed-form resistance chain (Teertstra channel model + fin efficiency + Lee spreading + caloric resistance) | browser, main thread | < 1 ms | Sanity number shown next to every Tier-1 result; drives sliders while Tier 1 is running |
| 1 | **Reduced-order conjugate solver**: 3D finite-volume conduction in the base, 2D conduction sheets for plate fins (1D rods for pins and strips), streamwise-marching fluid energy equation per channel with correlation-based $h$ and $f$ | browser, Web Worker, plain JS typed arrays | steady 0.03–0.2 s, transient 0.3–2.5 s **[B]** | The interactive engine. All fields, time series, fan operating point |
| 2 | OpenFOAM `chtMultiRegionSimpleFoam` (ESI v2506/v2512, native arm64 Docker image) | container behind the Express server, async job | minutes (one channel) to hours (full sink) **[E]** | Validation of Tier 1, and the answer for cases Tier 1 flags as low-confidence (bypass, non-circular pins, transitional flow) |

The expected tiering is confirmed, with three changes to the brief:

1. **Do not use the Teertstra or published Muzychka–Yovanovich correlations as the local $h$ in Tier 1.** Teertstra's Nusselt number is referenced to the *inlet* temperature, so combining it with a marching bulk temperature double-counts fluid heating. The published Muzychka–Yovanovich combined-entry model is referenced correctly but is 5–9 % low for high-aspect channels in the range heat sinks operate in **[B]**. Section 4.4.1 gives a recalibrated composite that matches a boundary-layer reference solution within 1.5 % for $0.7 \le Pr \le 150$.
2. **Most air-cooled heat sinks are laminar inside the channels** ($Re_{D_h}$ of a few hundred to about 2000). Tier 2 should default to a laminar fluid region, not k-ω SST. SST is for $Re_{D_h} > 2300$ and for the bypass/duct flow.
3. **The bypass model is the weakest part of Tier 1** and is stated as such (±15–25 % on $R_{th}$). Unducted sinks are the main reason Tier 2 exists.

Expected accuracy is in section 5.4. Short version: Tier 1 is within about ±10 % on $R_{th}$ and ±15 % on $\Delta P$ for ducted laminar plate-fin sinks, and ±20–30 % for pins, strips and bypass.

---

## 1. Problem class

Base plate $L \times W \times t_b$ with fins on top and one or more rectangular heat sources on the underside, each behind a TIM. Forced flow of air or liquid along $x$. Outputs: solid temperature field (base, per fin, along each fin), fluid temperature per channel from inlet to outlet, time series for warm-up and pulses, $\Delta P$, flow rate, $R_{th}$, fin efficiency.

Typical numbers that drive the method choice:

| Quantity | Air sink | Liquid cold plate |
|---|---|---|
| Channel gap $s$ | 1.5–5 mm | 0.3–2 mm |
| Channel velocity | 1–8 m/s | 0.05–2 m/s |
| $Re_{D_h}$ | 300–3000 | 50–5000 |
| $Pr$ | 0.71 | 2–7 water, 10–70 glycol mix |
| Dimensionless length $x^* = L/(D_h Re\,Pr)$ | 0.005–0.1 (developing) | 0.002–0.5 |
| Fin Biot number $h t / 2k$ | $10^{-4}$–$10^{-3}$ | $10^{-3}$–$10^{-2}$ |
| Solid time constant $R_{th} C$ | 30–300 s | 1–20 s |
| Fluid residence time $L/U$ | 0.01–0.1 s | 0.05–1 s |
| Fluid / solid heat capacity | < 0.5 % | 30–100 % |

Consequences: the flow is usually laminar and developing, so entry-length correlations matter more than turbulence models. Fins are thin in the Biot sense, so a fin can be a conduction sheet. Liquid thermal capacitance is not negligible in transients.

---

## 2. Candidate approaches

### 2.1 Full 3D conjugate CFD, open source

| Code | CHT capability | Meshing | Verdict |
|---|---|---|---|
| **OpenFOAM** (ESI v2506/v2512) | `chtMultiRegionSimpleFoam` (steady), `chtMultiRegionFoam` (transient). Mature, large user base, multi-region meshes, laminar and RANS | `blockMesh` (parametric all-hex for plate fins), `snappyHexMesh`, cfMesh | **Choose for Tier 2.** Native `linux/arm64` images exist for `opencfd/openfoam-default` tags 2506 and 2512 **[V]** (Docker Hub listing), so no x86 emulation |
| SU2 | CHT via multizone; strongest in external aero | needs external mesher (gmsh) | Workable, smaller electronics-cooling community, no advantage here |
| Code_Saturne | Internal solid zones or SYRTHES coupling; good RANS | external mesher | Capable, heavier setup, weaker container and tutorial ecosystem |
| Elmer | FEM, stabilised Navier–Stokes plus heat | gmsh | Fine for conduction, slow and diffusive for convection-dominated 3D flow |
| FEniCSx + custom | Anything, if you write it | gmsh | A research project. No |

What it takes to be accurate with CHT CFD, whatever the code:

- Laminar channels: at least 10–12 cells across each fin gap, graded to the walls; 3–4 cells through each fin; streamwise grading at the leading edge; upstream length $\ge L$ and downstream $\ge 2L$ if the approach flow or bypass is modelled.
- Turbulent channels: wall-resolved ($y^+ \approx 1$) k-ω SST. Wall functions are not valid at channel $Re$ of 3000–10000.
- Convergence judged on monitored $T_{max}$ and the global energy balance, not residuals. The solid region converges slowly.

Cell counts for the reference 100 × 100 mm, 20-fin sink (gap 4.2 mm, fin 1 mm × 25 mm) **[E]**:

| Model | Cells | Use |
|---|---|---|
| One channel, half-fin symmetry, ducted | 0.1–0.3 M | Channel physics check against Tier 1 |
| Half sink (symmetry in $y$), ducted, with base and source | 1–2 M | Spreading plus channels |
| Full sink in a duct with bypass, upstream/downstream plenum | 3–6 M | Unducted validation |

Wall-clock on the M5 (10 cores, 16 GB) is in section 6.4. It is minutes to hours, which rules CFD out as the interactive engine regardless of accuracy.

### 2.2 Reduced-order conjugate model (chosen for Tier 1)

Solid conduction is solved numerically (it is linear and cheap). The fluid is reduced to a marching energy balance per channel, with heat-transfer and friction coefficients from correlations. This is the same idea as the "compact" or "detailed-fin" heat-sink objects inside FloTHERM and Icepak, resolved further.

- Runtime: 6 k–25 k unknowns, 30–200 ms steady in single-threaded JS **[B]**.
- Accuracy is set by the correlations, not the grid. Grid error is 1–2 % at the default resolution **[B]**.
- It produces every field the UX needs. A pure resistance network (Tier 0) does not.

### 2.3 Other options

| Option | Assessment |
|---|---|
| Lattice Boltzmann on WebGPU | Uniform lattice. Resolving 1 mm fins and 2–4 mm gaps needs $\Delta x \le 0.25$ mm, so 25–50 M cells for a sink with plenum. That fits in GPU memory, but the conjugate problem is stiff: solid time constants are $10^2$ s and the LBM time step is about $10^{-5}$ s, so reaching steady state needs $10^7$ steps or non-physical thermal-mass scaling. Thermal LBM boundary layers at 8–16 cells per gap are no more accurate than a laminar finite-volume solution. **No**, except possibly as a qualitative flow visualisation later |
| Porous-medium / volume-averaged (two-equation) models | A coarser version of Tier 1 with the same correlation inputs. Tier 1 supersedes it |
| Thermal network with Foster/Cauer ladder | Useful as an *output* of Tier 1 (fit $Z_{th}(t)$ once, then evaluate arbitrary power profiles by convolution). Not a solver choice. See 4.8.5 |
| Closed-form resistance chain | Kept as Tier 0 |

---

## 3. Architecture

```
UI (React, zustand)
  │  params (geometry, material, TIM, load, coolant, fan)
  ├─ Tier 0: closedForm(params)             main thread, every keystroke
  ├─ Tier 1: worker.postMessage(params)     Web Worker, plain JS, Float64Array
  │        steady  → fields, scalars, fan operating point
  │        transient → time series (+ optional field snapshots), Z_th
  └─ Tier 2: POST /api/cfd/jobs             Express → Docker (OpenFOAM), async
           → R_th, ΔP, T_max, outlet T, slices; shown as overlay on Tier-1 results
```

Tier 1 has no dependencies and no WASM. Everything is a few typed arrays. The same module must run under Node so the verification suite (section 5) runs in CI.

Suggested module split (names are suggestions): `props.js` (fluids, solids), `correlations.js`, `hydraulics.js` (ΔP, bypass, operating point), `grid.js`, `assemble.js`, `linsolve.js` (CSR, ILU(0), BiCGSTAB), `steady.js`, `transient.js`, `post.js`, `tier0.js`.

---

## 4. Tier 1 solver specification

### 4.1 Conventions and inputs

Coordinates: $x$ streamwise ($0 \ldots L$), $y$ spanwise ($0 \ldots W$), $z$ up. Base occupies $0 \le z \le t_b$; fins occupy $t_b \le z \le t_b + H$. SI units internally; temperatures in °C except where $T_K$ is written.

Inputs:

- Base: $L, W, t_b$, material.
- Fins: type, material (may differ from base), and
  - plate: count $N_f$, thickness $t$, height $H$. Gap $s = (W - N_f t)/(N_f - 1)$ with fins flush at both edges. Optional flare half-angle.
  - pin: diameter $D$ (or side, or ellipse axes), height $H$, pitches $S_L$ (streamwise), $S_T$ (spanwise), in-line or staggered.
  - offset strip: strip length $\ell$, thickness $t$, height $H$, lateral gap $s$.
- Sources: list of rectangles $(x_0, x_1, y_0, y_1)$ on $z=0$ with power $Q(t)$, TIM resistance $R''_{TIM}$ [K·m²/W], optional junction-to-case $R_{jc}$ [K/W] and lumped capacitance $C_j$ [J/K].
- Coolant: fluid, inlet temperature $T_{in}$, and either volumetric flow, approach velocity, or a fan/pump curve.
- Enclosure: ducted (shroud on fin tips and sides), or duct $W_d \times H_d$ with bypass, or free stream.

### 4.2 Unknowns and grids

Two topologies cover every fin type:

- **Sheet fins** (plate, flared): each fin is a 2D conduction sheet in $(x, z)$.
- **Post fins** (round, square, elliptical pins; offset strips): each post is a 1D conduction rod in $z$.

#### 4.2.1 Sheet-fin topology

- $x$: $N_x$ uniform cells, $\Delta x = L/N_x$. Uniform is sufficient because $h$ is cell-averaged exactly (4.4.1).
- $y$ (base only): one cell of width $t$ under each fin, $n_g$ equal cells across each gap. $N_y = N_f + (N_f-1) n_g$.
- $z$ (base): $N_{zb}$ uniform layers.
- Fin $f$: $N_x \times N_{zf}$ cells, thickness $t$ carried as a property. Cell $k=0$ is at the root.
- Fluid, channel $c$ between fins $c$ and $c+1$: $N_x \times N_\ell$ cells, where $N_\ell = N_{zf}$ (one fluid layer per fin cell height) for laminar flow. The unknown is the temperature at the **outflow face** of the cell.
- Optional lumped source nodes, one per source that has $C_j$ or is flagged isothermal.

Why layered fluid: in a tall laminar channel there is no mechanism that mixes fluid in $z$ (diffusion time across 2.5 mm of air is about 0.3 s against a residence time of 0.03 s). Fluid near the root is hotter than fluid near the tip. A single mixed bulk temperature per station over-predicts heat transfer when fin efficiency is low. The effect is small for typical sinks (0.7–0.9 % on the Teertstra geometry at $\eta_f$ = 0.75–0.85 **[B]**) but the layers cost nothing, are required for flared fins, and are exact in the isothermal-fin limit. Set $N_\ell = 1$ to reproduce classical mixed-bulk results.

Presets **[B]** (reference sink: 100 × 100 × 5 mm base, 20 fins 1 × 25 mm, 40 × 40 mm source; $R_{th,max}$ relative to the finest grid):

| Preset | $N_x$ | $n_g$ | $N_{zb}$ | $N_{zf}$ | Unknowns | Steady time | $R_{th}$ vs finest |
|---|---|---|---|---|---|---|---|
| coarse (transient default) | 20 | 1 | 2 | 6 | 6 240 | 30 ms | −0.3 % |
| **medium (steady default)** | 40 | 2 | 3 | 10 | 22 560 | 0.18 s | −1.6 % |
| fine | 80 | 3 | 4 | 20 | 87 040 | 1.1 s | −0.6 % |
| reference | 160 | 4 | 6 | 30 | 279 360 | 6.5 s | 0 |

Times are Node 25 on the M5, one thread, including three property (Picard) iterations with full re-assembly. Unknown count: $N = N_x\,[N_y N_{zb} + N_f N_{zf} + (N_f - 1) N_\ell] + N_{src}$.

Source footprints must be mapped to base cells by **exact overlap area**, not cell-centre inclusion. Centre inclusion made the coarse-grid result non-monotonic in the prototype.

#### 4.2.2 Post-fin topology

- Base grid: $\Delta x = S_L/2$, $\Delta y = S_T/2$, $N_{zb}$ layers. Every post centre then sits on a cell corner, for in-line and staggered layouts alike, and its root connects to the four base-top cells around that corner.
- Post $p$: $N_{zf}$ cells, cross-section $A_c$, wetted perimeter $P$.
- Fluid: one cell per (row $r$, half-pitch column $j$), width $S_T/2$, fully mixed in $z$ ($N_\ell = 1$). Unknown is the outflow-face temperature. Each post exchanges half its heat with each of the two columns it straddles.
- Advection is straight along columns. Adjacent columns exchange an extra mixing flow per row: $\dot m_{mix} = \chi\, \dot m_{col}$ with $\chi = 0.5$ for staggered arrays (each stream tube splits around the next post) and $\chi = 0.1$ for in-line **[E]**. This only matters for non-uniform heating.
- Offset strips use the same structure with $\Delta x = \ell$, $\Delta y = (s+t)/2$, $A_c = t\ell$, $P = 2(\ell + t)$.

### 4.3 Discrete equations

Every node $P$ satisfies

$$C_P \frac{dT_P}{dt} + \sum_n G_{Pn}\,(T_P - T_n) + [\text{advection}] = S_P .$$

#### 4.3.1 Base

Standard seven-point finite volume. $G = k A/\delta$ between cell centres, harmonic mean if the conductivities differ. $C = \rho c\, \Delta x \Delta y \Delta z$. All external base faces are adiabatic except source patches and the wetted top surface.

#### 4.3.2 Sheet fin

$$G_x = \frac{k_f\, t\, \Delta z}{\Delta x}, \qquad G_z = \frac{k_f\, t\, \Delta x}{\Delta z}, \qquad C = \rho_f c_f\, t\, \Delta x\, \Delta z .$$

Root, fin cell $k=0$ to the base-top cell under the fin:

$$G_{root} = \left[\frac{\Delta z/2}{k_f\, t\, \Delta x} + \frac{\Delta z_b/2}{k_b\, t\, \Delta x}\right]^{-1}.$$

Fin side to the adjacent fluid cell (each side separately; the $t/6k$ term is the mean-to-surface resistance of a slab cooled on both faces):

$$G_{side} = \frac{\Delta x\, \Delta z}{1/h + t/(6 k_f)} .$$

Tip: adiabatic when a shroud touches the fins. Otherwise $G_{tip} = h\, t\, \Delta x$, split equally between the top fluid layers of the two adjacent channels. The outer face of the two edge fins is adiabatic when ducted flush; otherwise it is a half-channel of width equal to the side clearance.

Exposed base floor between fins, base-top cell to the lowest fluid layer:

$$G_{floor} = \frac{\Delta x\, \Delta y}{1/h + \Delta z_b/(2 k_b)} .$$

#### 4.3.3 Post fin

$G_z = k_f A_c/\Delta z$, $C = \rho_f c_f A_c \Delta z$, side conductance $h P \Delta z/2$ to each of the two neighbouring fluid columns. Root, total, then divided equally among the four base cells:

$$\frac{1}{G_{root}} = \frac{\Delta z/2}{k_f A_c} + \frac{(1-\epsilon_c)^{1.5}}{2 k_b D}, \qquad \epsilon_c = \frac{D/2}{\sqrt{S_L S_T/\pi}} .$$

The second term is the flux-tube constriction resistance of a circular contact (Yovanovich) **[M]**. For non-circular posts use $D = \sqrt{4A_c/\pi}$ here. Exposed floor area per base cell is the cell area minus its share of post footprint, with the same $h$ as the posts.

#### 4.3.4 Fluid

For fluid cell $i$ in a channel layer with mass flow $\dot m$ (for layered channels $\dot m = \dot m_{ch}\,\Delta z_\ell / H$ for straight fins):

$$C_f \frac{dT_i}{dt} + \dot m c_p\,(T_i - T_{i-1}) = \sum_w G^*_w\,(T_w - T_i) + \sum_{\ell'} G_{mix}\,(T_{\ell'} - T_i), \qquad T_{-1} = T_{in},$$

with $C_f = \rho c_p \times$ (fluid volume of the cell). $T_i$ is the temperature leaving cell $i$.

**Exponential correction.** Plain implicit upwinding drives wall heat flux with the outlet temperature and under-predicts effectiveness by a factor that depends on $N_x$. Replace each wall conductance $G_w$ of the cell by

$$G^*_w = G_w\,\frac{e^{N}-1}{N}, \qquad N = \min\!\left(\frac{\sum_w G_w}{\dot m c_p},\ 5\right).$$

With this, a cell with uniform wall temperature returns exactly $T_{out} = T_w - (T_w - T_{in}) e^{-N}$, so the $\varepsilon$–NTU solution is reproduced at any $N_x$. The matrix stays an M-matrix. Use `Math.expm1`.

**Vertical mixing between fluid layers:**

$$G_{mix} = k_{eff}\, \frac{\Delta x\, s}{\Delta z_\ell}, \qquad k_{eff} = k\left(1 + \gamma_t\, 0.035\, Re_{D_h} \sqrt{f_D/8}\; \frac{Pr}{0.9}\right),$$

where $\gamma_t$ is the turbulence blending factor of 4.4.2 (zero for laminar flow, so only molecular conduction remains) **[E]**.

#### 4.3.5 Sources and TIM

Default (isoflux): source power is applied as a uniform flux $q'' = Q/A_s$ to the base-bottom cells by overlap area. Then

$$T_{case}(x,y) = T_{base}(x,y,0) + q'' R''_{TIM}, \qquad T_j = \max T_{case} + Q R_{jc} .$$

Lumped option: one node per source with capacitance $C_j$, connected to each covered base cell by $G = A_{overlap}/R''_{TIM}$; power enters the node. Use it when the component is a copper slug or lidded package (close to isothermal) or when its thermal mass matters in a pulse. Order these nodes last.

### 4.4 Correlations

All Reynolds and Nusselt numbers in channels use the hydraulic diameter $D_h = 2 s H_c/(s + H_c)$ of one channel ($H_c$ = fin height, plus tip clearance if any) and the mean channel velocity $U$. Aspect ratio $\varepsilon = \min(s,H_c)/\max(s,H_c)$. Fluid properties at the channel's mean bulk temperature $\tfrac12 (T_{in} + \bar T_{out})$, updated in the outer iteration.

#### 4.4.1 Laminar channels, simultaneously developing flow ($Re_{D_h} < 2300$)

Fully developed values for rectangular ducts (Shah & London) **[M]**, checked at $\varepsilon=0$ and $\varepsilon=1$:

$$Nu_{fd,T} = 7.541\,(1 - 2.610\varepsilon + 4.970\varepsilon^2 - 5.119\varepsilon^3 + 2.702\varepsilon^4 - 0.548\varepsilon^5)$$

$$Nu_{fd,H} = 8.235\,(1 - 2.0421\varepsilon + 3.0853\varepsilon^2 - 2.4765\varepsilon^3 + 1.0578\varepsilon^4 - 0.1861\varepsilon^5)$$

$$(f Re)_{fd} = 24\,(1 - 1.3553\varepsilon + 1.9467\varepsilon^2 - 1.7012\varepsilon^3 + 0.9564\varepsilon^4 - 0.2537\varepsilon^5) \quad (\text{Fanning } f)$$

Mean Nusselt number from the inlet to position $x$, referenced to the local bulk temperature, with $x^* = x/(D_h Re_{D_h} Pr)$:

$$\boxed{\;Nu_m(x^*) = \left[\left(\frac{2 f(Pr)}{\sqrt{x^*}}\right)^{m} + \left(\left[C_L\left(\frac{(fRe)_{fd}}{x^*}\right)^{1/3}\right]^{n} + Nu_{fd}^{\,n}\right)^{m/n}\right]^{1/m}\;}$$

| | isothermal wall (T) | uniform flux (H) |
|---|---|---|
| $C_L$ (Lévêque, mean) | 0.6410 | 0.7755 |
| $f(Pr)$ | $0.564\,/\,[1 + (1.664\,Pr^{1/6})^{9/2}]^{2/9}$ | $0.886\,/\,[1 + (1.909\,Pr^{1/6})^{9/2}]^{2/9}$ |
| $Nu_{fd}$ | $Nu_{fd,T}(\varepsilon)$ | $Nu_{fd,H}(\varepsilon)$ |
| $n$ | 3.5 | 3.5 |
| $m$ | $0.84 + 2.47\,Pr^{0.085}$ | same |

Provenance. The three-asymptote structure (a Churchill–Usagi blend of flat-plate, Lévêque and fully developed limits) and the $f(Pr)$ functions are Muzychka & Yovanovich's **[V]**. Their published blending exponents ($n=5$, $m = 2.27 + 1.65 Pr^{1/3}$) give a mean Nusselt number 5–9 % low for parallel plates at $0.005 < x^* < 0.1$, which is where heat sinks run, even when exact fully developed values are supplied **[B]**; the authors state ±12–15 % **[V]**. Stephan's parallel-plate correlation is better (−5 to +1 % for $Pr$ 0.7–7) but degrades to −10 % at $Pr = 50$ and has no aspect-ratio dependence **[B]**. Here $n$ and $m$ are refitted, the exact Lévêque coefficients and exact fully developed values are used, and the result is checked against a boundary-layer marching solution for parallel plates (table in 5.1). Maximum deviation 1.5 % for $Pr \in \{0.7, 2, 7, 30, 100\}$, both wall conditions, $3\times10^{-4} \le x^* \le 0.3$ **[B]**. For $\varepsilon > 0.3$ the fit is not independently verified; expect ±8 %.

For the H condition, $Nu_m$ is defined as the $x$-average of the local Nusselt number, so the next formula applies to both.

**Cell-averaged coefficient.** Never evaluate a local correlation at the cell centre (the leading-edge singularity makes that 30 % low in the first cell). Use

$$\bar h_i = \frac{x_{i+1}\,h_m(x_{i+1}) - x_i\,h_m(x_i)}{x_{i+1} - x_i}, \qquad h_m(x) = Nu_m(x^*)\,\frac{k}{D_h}, \quad x_0 h_m(x_0) \equiv 0 .$$

**Wall condition.** High-conductivity fins in air are close to isothermal along $x$; liquid cold plates are closer to uniform flux. Default "auto" blends per channel **[E]**:

$$\bar h = (1-\beta)\,\bar h_T + \beta\,\bar h_H, \qquad \beta = \mathrm{clamp}\!\left(\frac{\bar T_{w,last} - \bar T_{w,first}}{T_{b,out} - T_{in}},\,0,\,1\right),$$

with $\bar T_w$ the conductance-weighted wetted-wall temperature at the first and last $x$ cells. $\beta$ is lagged in the outer iteration. Offer manual T and H. Always compute both pure cases once and report the spread as an uncertainty band: on a water cold plate it was 6 % of $R_{th}$ **[B]**.

**Property-ratio corrections** **[M]**. Liquids, laminar: $Nu \times (\mu_b/\mu_w)^{0.14}$, $f \times (\mu_w/\mu_b)^{0.58}$. Gases, laminar: none.

**Apparent friction factor** (Muzychka & Yovanovich form, with $x^+ = L/(D_h Re_{D_h})$):

$$f_{app}\,Re_{D_h} = \left[\left(\frac{3.44}{\sqrt{x^+}}\right)^2 + (fRe)_{fd}^2\right]^{1/2}.$$

Against the boundary-layer benchmark for parallel plates this is 0 to +5.5 % high **[B]** (table in 5.1).

#### 4.4.2 Transitional and turbulent channels

Blending factor $\gamma_t = \mathrm{clamp}((Re_{D_h} - 2300)/1700,\ 0,\ 1)$. Use $Nu = (1-\gamma_t) Nu_{lam} + \gamma_t Nu_{turb}$ and the same for $f$. Flag any result with $0 < \gamma_t < 1$ as low-confidence (±25 %).

Gnielinski **[M]**, $0.5 \le Pr \le 2000$, $Re \le 5\times10^6$:

$$f_D = (0.790 \ln Re - 1.64)^{-2}, \qquad Nu_\infty = \frac{(f_D/8)(Re - 1000)\,Pr}{1 + 12.7\sqrt{f_D/8}\,(Pr^{2/3} - 1)}\,K,$$

$$Nu_m(x) = Nu_\infty\left[1 + (D_h/x)^{2/3}\right],$$

cell-averaged by the same differencing rule as above. $K = (Pr/Pr_w)^{0.11}$ for liquids, $(T_{b,K}/T_{w,K})^{0.45}$ for gases.

Friction: $f_D$ above for smooth walls, evaluated at $Re^{*} = Re\,[2/3 + (11/24)\,\varepsilon(2-\varepsilon)]$ for rectangular ducts (Jones laminar-equivalent diameter) **[M]**. With roughness $e$ (machined or cast cold plates) use Haaland: $1/\sqrt{f_D} = -1.8\log_{10}[(e/3.7D_h)^{1.11} + 6.9/Re^{*}]$. Liquids: $f \times (\mu_w/\mu_b)^{0.25}$. Note $f_D = 4 f_{Fanning}$.

#### 4.4.3 Round pin banks

Geometry: $a = S_T/D$, $b = S_L/D$, diagonal pitch $S_D = \sqrt{S_L^2 + (S_T/2)^2}$. Approach velocity $U_a$ is the superficial velocity in the finned cross-section. Maximum velocity:

$$U_{max} = U_a \max\!\left(\frac{S_T}{S_T - D},\ \frac{S_T}{2(S_D - D)}\ [\text{staggered only}]\right), \qquad Re_D = \frac{\rho U_{max} D}{\mu}.$$

**Heat transfer, staggered: Žukauskas** **[M]**. $Nu_D = C\,Re_D^{\,m}\,Pr^{0.36}\,(Pr/Pr_w)^{0.25}$, valid $0.7 \le Pr \le 500$:

| Layout | $Re_D$ | $C$ | $m$ |
|---|---|---|---|
| in-line | 1–100 | 0.90 | 0.40 |
| in-line | 100–1000 | 0.52 | 0.50 |
| in-line | $10^3$–$2\times10^5$ | 0.27 | 0.63 |
| staggered | 1–500 | 1.04 | 0.40 |
| staggered | 500–1000 | 0.71 | 0.50 |
| staggered | $10^3$–$2\times10^5$ | $0.35\,(S_T/S_L)^{0.2}$ if $S_T/S_L < 2$, else 0.40 | 0.60 |

The table is discontinuous at the regime boundaries (about 27 % at $Re_D = 1000$ in-line). Blend linearly in $\ln Re_D$ over ±20 % around each boundary.

Per-row factor, derived by differencing Žukauskas' average-over-$N_L$-rows correction so that the running average reproduces his table (0.95 at 7 staggered rows):

| Row | 1 | 2 | 3 | ≥ 4 |
|---|---|---|---|---|
| in-line | 0.70 | 0.90 | 0.98 | 1.03 |
| staggered | 0.64 | 0.88 | 1.00 | 1.03 |

**Cross-check: Khan–Culham–Yovanovich** **[V]** ($Nu_D = C_1 Re_D^{1/2} Pr^{1/3}$, isothermal, $1.05 \le a, b \le 3$, laminar boundary layers, $Pr \ge 0.71$):

$$C_1 = [0.25 + e^{-0.55 b}]\,a^{0.285}\,b^{0.212}\ \ (\text{in-line}), \qquad C_1 = \frac{0.61\,a^{0.091}\,b^{0.053}}{1 - 2e^{-1.09 b}}\ \ (\text{staggered}).$$

The two disagree: for $a = b = 2$ the analytical model is about 24 % above Žukauskas for staggered arrays and 25–60 % above for in-line; for compact arrays ($1.25 \times 1.25$) Khan et al. themselves report +22 %, and agreement for wide arrays ($2.1 \times 2.1$) **[V]**. *As built (2026-11-14): no longer in the spread.* It sits above 2D periodic CFD of the bank at every settled point (6–31 % staggered, 22–101 % in-line, docs/pins.md); `opts.pin: 'khan'` keeps it.

**Heat transfer, in-line: Martin & Gnielinski, from the pressure drop** **[V]** (the generalized Lévêque equation; the KIT paper cited for the pressure drop below, eqs. 1–7):

$$Nu_D = 0.404\,Pr^{1/3}\left(x_f\,\xi\,Re_D^{\,2}\,\frac{d_h}{L}\right)^{1/3}, \qquad d_h = \left(\frac{4a}{\pi} - 1\right)D\ \ (b \ge 1), \qquad L = bD\ (\text{in-line}),\ \ cD\ (\text{staggered}),$$

with $\xi$ Gaddis & Gnielinski's for many rows (below) and $x_f = 0.5$. They fitted it to 1606 in-line and 1457 staggered measured points (best $x_f$ 0.54 and 0.46, RMS 19.5 % and 13.7 %). For $b < 1$, $d_h$ takes $4ab/\pi$ and $\xi$ is divided by $b$. Unlike Žukauskas's in-line relation it carries the pitch. Against 2D periodic CFD of an in-line cell at $Re_D$ 50 and $a = b$ = 2–3 it is within 8 %, where Žukauskas's is 23–59 % over. Their in-line data fall below it under $Re_0 \approx 500$. For staggered banks the CFD sides with Žukauskas instead (within 9 % at $Re_D$ 50–150, Martin & Gnielinski 22–37 % under). From $Re_D \approx 300$ the two agree within about 13 %. Tier 1 uses this for in-line banks and Žukauskas for staggered (`pinNuDefault`), each with the row factors above. The other relation is the uncertainty band's other end (docs/pins.md).

**Pressure drop: Gaddis & Gnielinski** **[V]** (*Int. Chem. Eng.* 25, 1985; the VDI Heat Atlas's; as printed in Martin & Gnielinski, "Calculation of heat transfer from pressure drop in tube bundles", KIT, Appendix 9.1). $\Delta P = N_L\,\xi\,\rho U_{max}^2/2$, $U_{max}$ in the narrowest section (the diagonal $c = \sqrt{(a/2)^2 + b^2}$ for staggered banks with $b < \tfrac12\sqrt{2a+1}$), $Re_D$ on it:

$$\xi_{lam} = \frac{280\pi\,[(b^{0.5} - 0.6)^2 + 0.75]}{a^{1.6}\,(4ab - \pi)\,Re_D} \quad (c^{1.6} \text{ for the diagonal case})$$

$$\xi = \xi_{lam} + \left(\frac{f_{t,i}}{Re_D^{\,0.1 b/a}} + f_{n,t}\right)\left[1 - e^{-(Re_D + 1000)/2000}\right], \quad f_{t,i} = \left[0.22 + \frac{1.2\,(1 - 0.94/b)^{0.6}}{(a - 0.85)^{1.3}}\right]10^{0.47(b/a - 1.5)} + 0.03(a-1)(b-1) \quad (\text{in-line})$$

$$\xi = \xi_{lam} + \left(\frac{f_{t,s}}{Re_D^{\,0.25}} + f_{n,t}\right)\left[1 - e^{-(Re_D + 200)/1000}\right], \quad f_{t,s} = 2.5 + \frac{1.2}{(a - 0.85)^{1.08}} + 0.4\left(\frac{b}{a} - 1\right)^3 - 0.01\left(\frac{a}{b} - 1\right)^3 \quad (\text{staggered})$$

Entry and exit: $f_{n,t} = (1/a^2)(1/N_L - 1/10)$ for fewer than ten rows (given for 5–10, extended below; $[2(c-1)/(a(a-1))]^2$ in place of $1/a^2$ in the diagonal case), 0 from ten on. Valid $1 \le Re_D \le 3.5\cdot10^5$. Check values: in-line $a=b=2$, $Re_D=10^4$: $\xi = 0.2236$; staggered $a=b=2$, $Re_D=10^3$: $\xi = 0.4708$.

*Replaced: Khan et al.'s single fit* (Khan's thesis, Waterloo 2004, eqs. 6.59–6.60, $f = K_1\,[378.6/a^{13.1/a}]/Re_D^{0.68/a^{1.29}}$ staggered). It was fitted to Žukauskas & Ulinskas's recommended relations and follows them within about 15% for $a \le 2$, but $378.6/a^{13.1/a}$ has its minimum at $a = e$ and the fit turns up beyond: at $a = b = 2.5$ (this tool's default pins) it reads 1.4–1.9× Žukauskas & Ulinskas's own relation for $Re_D$ 100–3000, and 1.8–3.2× 2D periodic CFD of the bank (docs/pins.md). Gaddis & Gnielinski there: within 5% of Žukauskas & Ulinskas at $Re_D$ 1000, 25–29% below the 2D CFD at $Re_D$ 50–150. `pinFKhan` keeps it for comparison.

**Short pins** ($H/D < 3$, common in liquid cold plates): end walls dominate and the long-tube correlations over-predict. Use Metzger et al., array-averaged over pins and end wall, staggered, $10^3 \le Re_D \le 10^4$: $Nu_D = 0.135\,Re_D^{0.69}\,(S_L/D)^{-0.34}$ **[M, lower confidence in the constants]**. Flag as low-confidence and recommend Tier 2.

**Square and elliptical pins** **[E]**: use the same correlations with $D_e = P/\pi$ for $Nu$ and the frontal width for $U_{max}$ and $Re_D$. Multiply $f$ by 1.8 for square pins face-on and by 0.5 for 2:1 to 3:1 ellipses aligned with the flow (ratios of isolated-body drag coefficients). Uncertainty ±30 %. Always flag for Tier 2.

#### 4.4.4 Offset strip fins: Manglik–Bergles **[M]**

$\alpha = s/H$, $\delta = t/\ell$, $\gamma = t/s$, $D_h = 4 s H \ell / [2(s\ell + H\ell + tH) + ts]$, $Re = G D_h/\mu$ with $G = \dot m_{ch}/(sH)$.

$$j = 0.6522\,Re^{-0.5403}\alpha^{-0.1541}\delta^{0.1499}\gamma^{-0.0678}\left[1 + 5.269\times10^{-5}\,Re^{1.340}\alpha^{0.504}\delta^{0.456}\gamma^{-1.055}\right]^{0.1}$$

$$f = 9.6243\,Re^{-0.7422}\alpha^{-0.1856}\delta^{0.3053}\gamma^{-0.2659}\left[1 + 7.669\times10^{-8}\,Re^{4.429}\alpha^{0.920}\delta^{3.767}\gamma^{0.236}\right]^{0.1}$$

$h = j\,G\,c_p\,Pr^{-2/3}$, uniform over all rows. $\Delta P = 4 f (L/D_h)\,G^2/(2\rho)$ (Fanning). Valid $120 < Re < 10^4$, $0.5 < Pr < 15$, $0.134 < \alpha < 0.997$, $0.012 < \delta < 0.048$, $0.041 < \gamma < 0.121$; ±20 %. Check value: $Re=1000$, $\alpha=0.5$, $\delta=0.03$, $\gamma=0.08$ gives $j = 0.0132$, $f = 0.0462$.

#### 4.4.5 Flared plate fins **[E]**

The gap varies with height: $s_k = s_0 + 2 z_k \tan\theta$ at fluid layer $k$. Use the layered fluid with

- flow split by the lubrication limit, $\dot m_k \propto s_k^3\, \Delta z_k$, normalised to $\dot m_{ch}$;
- layer velocity $U_k = \dot m_k/(\rho s_k \Delta z_k)$ and $h$ from 4.4.1 with $\varepsilon = 0$, $D_h = 2 s_k$;
- fin sheet length $H/\cos\theta$;
- pressure gradient from the mean-gap channel, scaled by $s_{mean}^3 H / \sum_k s_k^3 \Delta z_k$.

Uncertainty ±20 %. The benefit of flared fins is mostly bypass capture, which Tier 1 does not resolve; flag for Tier 2.

### 4.5 Properties

#### 4.5.1 Fluids

Fits to CoolProp 8.0 **[B]**; maximum fit error in brackets. $T$ in °C.

**Air**, 1 atm, −20…200 °C:

- $\rho = p/(287.05\,T_K)$, $p = 101325$ Pa unless altitude is specified (0.09 %)
- $c_p = 1005.68 + 1.4644\times10^{-2}\,T + 4.1037\times10^{-4}\,T^2$ (0.01 %)
- $k = 2.43625\times10^{-2} + 7.58689\times10^{-5}\,T - 3.26349\times10^{-8}\,T^2$ (0.09 %)
- $\mu = 1.722009\times10^{-5} + 4.952646\times10^{-8}\,T - 2.735688\times10^{-11}\,T^2$ (0.11 %)

**Water**, 0…100 °C:

- $\rho = 999.8992 + 4.848575\times10^{-2}\,T - 7.420550\times10^{-3}\,T^2 + 4.038334\times10^{-5}\,T^3 - 1.260983\times10^{-7}\,T^4$ (0.005 %)
- $c_p = 4217.592 - 2.797837\,T + 6.887724\times10^{-2}\,T^2 - 6.852378\times10^{-4}\,T^3 + 2.753453\times10^{-6}\,T^4$ (0.04 %)
- $k = 0.5565064 + 2.351449\times10^{-3}\,T - 1.520325\times10^{-5}\,T^2 + 3.802665\times10^{-8}\,T^3$ (0.14 %)
- $\mu = \exp[-10.48044 + 521.139/(T_K - 147.482)]$ (0.8 %)

**Ethylene glycol–water, 50 % by volume** (ASHRAE data), 0…100 °C, all < 0.01 %:

- $\rho = 1081.087 - 0.3384497\,T - 2.429014\times10^{-3}\,T^2$
- $c_p = 3203.401 + 3.858737\,T$
- $k = 0.3637671 + 9.052404\times10^{-4}\,T - 3.865729\times10^{-6}\,T^2$
- $\ln\mu = -4.794039 - 4.378271\times10^{-2}\,T + 3.241109\times10^{-4}\,T^2 - 1.352812\times10^{-6}\,T^3$

**Propylene glycol–water, 50 % by volume**, 0…100 °C, all < 0.01 %:

- $\rho = 1052.704 - 0.4404162\,T - 2.565976\times10^{-3}\,T^2$
- $c_p = 3454.761 + 3.858071\,T$
- $k = 0.3494207 + 7.108092\times10^{-4}\,T - 3.856223\times10^{-6}\,T^2$
- $\ln\mu = -3.974739 - 6.002584\times10^{-2}\,T + 4.118055\times10^{-4}\,T^2 - 1.265574\times10^{-6}\,T^3$

**Low-viscosity silicone dielectric fluid** (2 cSt class, CoolProp `PMS2`), 0…100 °C:

- $\rho = 875.754 - 1.02576\,T$, $c_p = 1729.317 + 2.10788\,T$, $k = 0.1146124 - 2.11212\times10^{-4}\,T$
- $\ln\mu = -6.201068 - 2.133236\times10^{-2}\,T + 8.09988\times10^{-5}\,T^2$

Spot values for unit tests:

| Fluid | $T$ | $\rho$ | $c_p$ | $k$ | $\mu$ | $Pr$ |
|---|---|---|---|---|---|---|
| Air | 25 | 1.1843 | 1006.3 | 0.02625 | 1.8448e-5 | 0.707 |
| Water | 25 | 997.05 | 4181.3 | 0.60652 | 8.900e-4 | 6.14 |
| Water | 60 | 983.20 | 4185.0 | 0.65100 | 4.660e-4 | 3.00 |
| EG 50 % vol | 20 | 1073.35 | 3280.6 | 0.38032 | 3.884e-3 | 33.5 |
| EG 50 % vol | 60 | 1052.04 | 3435.1 | 0.40417 | 1.435e-3 | 12.2 |
| PG 50 % vol | 20 | 1042.87 | 3531.9 | 0.36209 | 6.600e-3 | 64.4 |
| Silicone 2 cSt | 20 | 855.24 | 1771.5 | 0.11039 | 1.367e-3 | 21.9 |

Mineral oils, PAO and fluorinated fluids vary by product and their viscosity changes by an order of magnitude over 0–100 °C. Do not ship a generic "dielectric oil". Provide a **custom fluid** input: a table of $(T, \rho, c_p, k, \mu)$ with at least three rows, interpolated linearly in $T$ for $\rho, c_p, k$ and linearly in $\ln\mu$.

Mind the Prandtl range: glycol mixtures below about 40 °C exceed the Manglik–Bergles limit ($Pr < 15$); warn.

#### 4.5.2 Solids

Constant properties at room temperature **[M]**. Conductivity of aluminium alloys depends on temper by ±5 %; expose $k$ as editable.

| Material | $k$ [W/m·K] | $\rho$ [kg/m³] | $c$ [J/kg·K] |
|---|---|---|---|
| Al 6063-T5 (extrusions) | 209 | 2700 | 900 |
| Al 6063-T6 | 200 | 2700 | 900 |
| Al 6061-T6 | 167 | 2700 | 896 |
| Al 1100 / 1050 (skived, bonded fin) | 220 | 2710 | 904 |
| Al die-cast A380 / ADC12 | 96 | 2740 | 963 |
| Copper C110 / C101 | 390 | 8940 | 385 |
| Magnesium AZ91D | 72 | 1810 | 1050 |

TIM guidance for the input field ($R''_{TIM}$ in K·cm²/W; multiply by $10^{-4}$ for SI): solder or liquid metal 0.02–0.05, grease or phase-change 0.1–0.3, gap pad 0.5–3. Bonded or brazed fin joints: optional root contact resistance added in series with $G_{root}$.

### 4.6 Hydraulics

#### 4.6.1 Channel pressure drop (plate fins)

With $\sigma = N_c s H / A_{front}$ the free-flow area ratio of the finned frontal area:

$$\Delta P_{hs} = \left[K_c + 4 f_{app}\frac{L}{D_h} + K_e\right]\frac{\rho U^2}{2} + G^2\!\left(\frac{1}{\rho_{out}} - \frac{1}{\rho_{in}}\right),$$

$$K_c = \gamma_t\, 0.42\,(1 - \sigma^2), \qquad K_e = 1 - 2\beta\sigma + \sigma^2, \qquad \beta = 1 + (1-\gamma_t)\,0.2\sqrt{\min(1,\ x^+/0.011)} ,$$

with $\gamma_t$ the turbulent share of 4.4.2 and $x^+ = L/(D_h Re)$. *As built (docs/bypass.md):* laminar flow has no entry loss beyond $f_{app}$, which starts from a uniform profile at the channels' mouth and carries the entry's excess shear and momentum; and the exit recovers the developed profile's momentum flux $\beta\rho U^2$ ($\beta$ = 1.2 developed between plates), which makes $K_e$ negative for thin-gap sinks. Duct CFD of two shrouded sinks put the drop to the exit plane within 0–8% and the mixed-out drop within 4.5% (it had been 12–16% and 36–42% high with the coefficients as first specified).

$f_{app}$ is the Fanning apparent friction factor of 4.4.1 (laminar), or $f_D/4$ blended per 4.4.2. The last term (flow acceleration by heating, $G = \rho U$) matters only for air with large temperature rise.

This $\Delta P_{hs}$ is the drop once the jets have mixed out in a duct of the sink's face. Discharging into open air (a case, a room: `coolant.exit = 'free'`, the default) the fan sees the drop to the exit plane instead, $(1 + K_c + 4 f_{app} L/D_h)\,\rho U^2/2 - \rho U_\infty^2/2$, about half again as much for these sinks.

Note on $K_e$ (as first specified; superseded above). Simons' and Culham–Muzychka's widely copied form is $K_e = (1-\sigma^2)^2$ **[M]**; Kays & London's charts are the underlying source for both coefficients. The Borda–Carnot value $(1-\sigma)^2$ is used here because it follows from the momentum balance used for the bypass model, so the ducted case is the exact zero-bypass limit. The difference is under 0.1 velocity heads for $\sigma > 0.7$. Provide a switch (`keModel: 'borda' | 'simons'`) so Simons' published example can be reproduced. Both neglect the partial recovery of the developed-profile momentum (up to $0.4\sigma$ heads for fully developed laminar flow), so $\Delta P$ is slightly conservative.

Liquid cold plates: add user-specified port and manifold losses $K_{port}\,\rho U_{port}^2/2$ (default $K_{port} = 1.5$ total). Manifold maldistribution is not modelled.

**Channel-to-channel flow split for liquids.** Each channel sees the same $\Delta P$ but has its own viscosity. For each channel solve $\Delta P_{hs}(U_c; \mu_c) = \Delta P$ by bisection, then find the $\Delta P$ that makes $\sum_c \rho U_c s H$ equal the total flow (outer bisection). For air, use a uniform split.

#### 4.6.2 Bypass (unducted or partially ducted) **[E]**

This is a pressure-balance model in the family of Butterbaugh & Kang, Lee, and Simons & Schmidt, written so that it has the correct ducted and free-stream limits. Two parallel streams between a far-upstream station (uniform $U_\infty$) and the sink exit plane, where static pressure is assumed uniform across the duct. $A_d = W_d H_d$, $A_{ch} = N_c s H$, $A_{bp} = A_d - W(H + t_{b,exposed})$, bypass hydraulic diameter $D_{bp} = 4A_{bp}/P_{bp}$, $\sigma_{bp} = A_{bp}/A_d$.

$$\left[1 + K_c + 4 f_{app}\frac{L}{D_h}\right] U_{ch}^2 = \left[1 + 0.42(1-\sigma_{bp}^2) + f_{D,bp}\frac{L}{D_{bp}}\right] U_{bp}^2,$$

$$U_\infty A_d = U_{ch} A_{ch} + U_{bp} A_{bp} .$$

Solve for $U_{ch}$ by bisection on $(0,\ U_\infty A_d/A_{ch})$; $f_{app}$ and $f_{D,bp}$ depend on the velocities, so evaluate them inside the function. $f_{D,bp}$: $96/Re$ blended to the turbulent $f_D$ of 4.4.2.

System pressure loss seen by the fan (momentum balance for the mixing downstream of the exit plane):

$$\Delta P_{sys} = \frac{\rho U_{ch}^2}{2}\left[1 + K_c + 4 f_{app}\frac{L}{D_h}\right] + \frac{\rho U_\infty^2}{2} - \frac{\rho\,(A_{ch} U_{ch}^2 + A_{bp} U_{bp}^2)}{A_d} .$$

Limits: with $A_{bp} = 0$ this reduces exactly to 4.6.1 with $K_e = (1-\sigma)^2$. With $A_{bp} \to \infty$ (free stream) it gives $U_{ch} = U_\infty/\sqrt{1 + K_c + 4 f_{app} L/D_h}$, i.e. the approach dynamic head drives the channel flow.

Known deficiency. Measurements show that with a top bypass, air enters the fin array at close to the blocked-duct velocity and then **leaks out through the fin tips along the length** (Leonard et al. **[V]**). The model above assigns one velocity to the whole channel. Consequences: channel flow is under-predicted near the inlet and over-predicted near the outlet; $R_{th}$ error ±15–25 % for $H_d/H$ of 1.25–2; unbounded free-stream cases are worse. Mark bypass results "indicative" in the UI. Planned improvement, in order: (1) a two-stream leakage model (channel and bypass as coupled 1D streams with orifice exchange through the tip plane; the fluid equation of 4.3.4 already accepts $\dot m$ varying with $x$), validated against Leonard et al. and Jonsson & Moshfegh; (2) Tier 2.

Pin fins and strips with bypass: same two-path balance, with $U_{ch}$ the superficial velocity in the finned cross-section and the bracket on the left replaced by $[1 + N_L f\,(U_{max}/U_{ch})^2]$.

**As built** (docs/bypass.md, checked against two wind tunnel studies and CFD of both sinks in their ducts):

- *The wake's suction.* The fins exhaust into the sink's wake, below the bypass's static pressure by $C_w\,\rho U_{bp}^2/2$, which is added to the bypass's side of the balance; $C_w = 0.3$, the CFD's own split on both sinks (mean +1.8% and +0.4%; it wants about 0 in tight ducts to 0.5 in wide ones). The entry and exit losses are 4.6.1's as built; the drop a fan sees is the mixed-out drop above.
- *The outside's heat.* Faces that sit in the bypass rather than a channel (the outer plate or strip fins' outside faces beside a side clearance, with the outer fins flush with the base's edges; every tip under a tip clearance) convect to the bypass air at the inlet temperature, each with the mean over its stretch of a laminar flat plate's $h_x = 0.332\,Re_x^{1/2}Pr^{1/3}k/x$ from the sink's leading edge at $U_{bp}$. With it the solver's heat from isothermal fins is within −2 … +3.5% of duct CFD with isothermal fins at the CFD's own split; without it 3–12% short, which the measured resistances had made up with $C_w$ 0.45–0.6.
- *Leakage over the tips* (the known deficiency above; `tipLeak`, plate fins under a tip clearance). Rather than an orifice exchange through the tip plane, the open tops are taken to hold one static pressure across both streams at every plane, so the two-path balance holds plane by plane. At $x$: $(1 + K_c + 4 f_{app,x}\,x/D_h)\,U_{ch}(x)^2 = (\text{bypass loss over } x + C_w)\,U_{bp}(x)^2$, with $A_{ch}U_{ch} + A_{bp}U_{bp} = Q$. The channels' capacity rate follows $U_{ch}(x)/U_{ch}(L/2)$ cell by cell (4.3.4's fluid equation; what leaves between cells goes over the tips at the upstream cell's temperature, so energy still closes exactly). Nothing fitted. It reproduces duct CFD's share along 40 tip-clearance ducts within 0.05 of the mid-length share (0.14 at worst) and closes the heated CFD to −2.7 … +2.1%, where without it the tip ducts at 1 m/s fell 7–11% short. But the two wind tunnel studies' resistances want it left out (Hossain's rms 0.017 K/W without, 0.031 with; Butterbaugh & Kang's unchanged), and with the solver matching the CFD the tunnels' penalty for opening the duct is 1.1–2.4× the CFD's, for reasons not known. So the result leaves it out and the spread's low end has it (`opts.leak`).

#### 4.6.3 Fan and pump operating point

Accept either a quadratic curve $\Delta P_{fan}(Q) = \Delta P_0\,[1 - (Q/Q_{max})^2]$ or, preferably, a datasheet table $(Q_i, \Delta P_i)$ interpolated linearly (real axial-fan curves have a stall dip that a quadratic hides). $n$ identical fans in parallel: $Q \to Q/n$. In series: $\Delta P \to n\Delta P$. Speed scaling: $Q \propto N$, $\Delta P \propto N^2$. Density: $\Delta P \propto \rho/\rho_{ref}$.

Operating point: root of $g(Q) = \Delta P_{fan}(Q) - \Delta P_{sys}(Q)$ on $[0, Q_{max}]$ by bisection (40 iterations; $g$ is monotone if the fan curve is). $\Delta P_{sys}(Q)$ includes the bypass split and any user-specified system loss $K_{sys} Q^2$. With a stall dip, report all roots and choose the highest-flow one. Because viscosity depends on temperature, the operating point sits inside the outer property iteration (4.7).

Report $Q$, $\Delta P$, $U_{ch}$, bypass fraction, and pumping power $Q\,\Delta P$.

### 4.7 Steady algorithm

```
T ← T_in everywhere; fluid properties at T_in; β ← 0
repeat (outer Picard loop, at most 8):
    hydraulics: operating point → Q, U_ch (per channel for liquids), ΔP
    coefficients: h̄_i per channel and x cell (4.4), G*, mixing conductances
    assemble A (values only; the sparsity pattern is fixed) and b
    solve A T = b                     BiCGSTAB + ILU(0), warm start from previous T
    update per-channel bulk and wall temperatures, μ_w corrections, β
until max|ΔT| < 0.01 K and |ΔQ_flow/Q_flow| < 1e-4
post-process (4.9)
```

Typical: 2–3 outer iterations for air, 3–5 for liquids. For liquids under-relax the property temperatures by 0.7.

**Linear system.** One monolithic matrix for solid and fluid unknowns. Do not iterate between a solid solve and a fluid march: that block Gauss–Seidel contracts by NTU/(1+NTU) per sweep and stalls at high NTU. The matrix is an M-matrix (non-positive off-diagonals, weak diagonal dominance, strict at inlet cells), non-symmetric only through the advection terms.

- Storage: CSR, `Int32Array` row pointers and column indices, `Float64Array` values. About 6–7 non-zeros per row. Build the pattern once per geometry; refill values each outer iteration. (The prototype rebuilt and sorted triplets every time, and that was 30–40 % of its run time.)
- **Ordering: by $x$-slab, upstream to downstream**, all base, fin and fluid unknowns of slab $i$ before slab $i+1$. Advection then lies in the lower triangle and ILU(0) captures it exactly. Lumped source nodes last.
- Preconditioner: ILU(0), standard IKJ form on the CSR pattern.
- Solver: BiCGSTAB (van der Vorst; Saad's textbook has both algorithms), relative residual $10^{-10}$ (steady), right-hand-side norm as reference. Restart from the current iterate if $|\rho|$ or $|\omega|$ underflows.
- Measured **[B]**: 45–100 iterations at 14 k–40 k unknowns, 160–280 at 87 k–280 k. Energy balance closes to $10^{-9}$–$10^{-12}$ relative.

Rejected alternatives: banded direct LU (bandwidth is one slab, about 500–700, giving $10^{10}$ flops; seconds), Jacobi-PCG (system is not symmetric, and thin high-conductivity fins make it ill-conditioned), WASM sparse direct solvers (unnecessary dependency at this size).

### 4.8 Transient algorithm

#### 4.8.1 Scheme

**Backward Euler on the full monolithic system, including the fluid thermal capacitance.**

$$\left(\frac{C}{\Delta t} + A\right) T^{n+1} = \frac{C}{\Delta t} T^n + b^{n+1}$$

$C$ is the diagonal capacitance matrix; $A$ and $b$ are exactly the steady operator and source.

Justification:

- **Fluid capacitance is kept**, not treated as quasi-steady. For air it is negligible and harmless. For liquids the coolant in the channels holds 30–100 % as much heat as the metal, so dropping it makes cold-plate transients too fast. Including it costs one diagonal entry per fluid cell and improves diagonal dominance. When $\Delta t \gg L/U$ the scheme reduces to the quasi-steady fluid automatically; when $\Delta t < L/U$ it resolves transport with first-order upwind diffusion, which is acceptable because sub-residence-time detail is not a required output.
- **Backward Euler, not Crank–Nicolson.** Loads are steps and pulses. Crank–Nicolson is not L-stable and rings after a discontinuity at the step sizes we want. Backward Euler with an M-matrix satisfies a discrete maximum principle: no overshoot, unconditionally stable, exactly conservative per step.
- First-order accuracy is handled by step grading. Measured on the reference air sink over 600 s: junction temperature at $t = 60$ s differs by 0.07 K (0.25 % of the rise) between 200 and 800 steps **[B]**.

#### 4.8.2 Time steps

Let $\tau_b = t_b^2 \rho c/k$ (diffusion time through the base; 0.3 s for 5 mm aluminium, 0.08 s for 3 mm copper) and $\tau_{sys} = R_{th} C_{tot}$ from the steady solution and total heat capacity.

- Breakpoints: $t=0$, every discontinuity of any $Q(t)$, and $t_{end}$.
- After each breakpoint: $\Delta t_1 = 0.05\,\tau_b$, then $\Delta t_{n+1} = 1.05\,\Delta t_n$, capped at $\Delta t_{max} = \tau_{sys}/20$, and shortened to land exactly on the next breakpoint.
- A full warm-up is about 200–250 steps. Hard cap 2000 steps; if exceeded, coarsen $\Delta t_{max}$ and warn.
- Ramped loads: evaluate $b^{n+1}$ at the new time level. No breakpoints needed.

#### 4.8.3 Linear solves

Keep the steady matrix values and add $C/\Delta t$ to the stored diagonal positions each step. Re-factor ILU(0) only when $\Delta t$ exceeds the factored $\Delta t$ by more than 25 % (or shrinks at a breakpoint). Warm start from $T^n$. Tolerance $10^{-7}$ relative.

Measured **[B]**, 200 steps: 0.39 s at 6 k unknowns, 1.05 s at 13 k, 2.4 s at 23 k (10–15 BiCGSTAB iterations per step). A water cold plate at 19 k unknowns: 0.57 s. Default the transient to the coarse preset; offer medium.

Properties and $h$: for fixed flow rate they are frozen at the steady solution of the time-averaged load. If any channel's mean bulk temperature drifts more than 3 K from the value used, or the flow rate changes (fan curve with liquid viscosity, or time-varying flow), refresh coefficients and the operating point at that step.

#### 4.8.4 Load types

- **Step**: start from $T = T_{in}$ (or a supplied initial steady state).
- **Single pulse or arbitrary piecewise profile**: breakpoints at each edge.
- **Periodic**: initialise with the steady solution for the cycle-mean power, then march whole cycles until the cycle-to-cycle change of $T_{j,max}$ is below 0.05 K. Usually 2–4 cycles instead of several $\tau_{sys}$.

#### 4.8.5 Thermal impedance shortcut

For fixed flow the system is linear. Run one unit-step transient per source and store $Z_{th}(t) = (T_j(t) - T_{in})/Q$. Then for any piecewise-constant profile with steps $\Delta Q_k$ at $t_k$:

$$T_j(t) = T_{in} + \sum_{t_k \le t} \Delta Q_k\, Z_{th}(t - t_k).$$

Also fit a Foster ladder $Z_{th}(t) \approx \sum_{i=1}^{6} R_i (1 - e^{-t/\tau_i})$ with $\tau_i$ fixed, log-spaced between $\Delta t_1$ and $3\tau_{sys}$, and $R_i \ge 0$ by non-negative least squares. Export $(R_i, \tau_i)$; this is the format circuit and firmware engineers expect. This makes duty-cycle and pulse-width sliders instantaneous.

#### 4.8.6 Recorded time series

Per step: $t$; each source's $T_j$ and $T_{case,max}$; base maximum and area mean; hottest fin's root and tip temperature at the hottest $x$; maximum and minimum fin-tip temperature; fluid outlet mean, maximum, and per channel; heat leaving with the fluid $\sum \dot m c_p (T_{out} - T_{in})$; stored energy $\sum C (T - T_{in})$; cumulative energy residual. Field snapshots at up to 60 times for the scrubber (downsample, do not store all steps).

### 4.9 Outputs

| Output | Definition |
|---|---|
| $R_{th,j\text{-}in}$ | $(T_{j,max} - T_{in})/Q_{tot}$. Also per source |
| $R_{th,base}$ | $(T_{base,max} - T_{in})/Q_{tot}$ |
| Breakdown | $R_{TIM} = q'' R''_{TIM}/Q$; $R_{spread+base} = (T_{base,max} - \bar T_{root})/Q$; $R_{fin+conv} = (\bar T_{root} - \bar T_{fluid})/Q$; $R_{cal} = (\bar T_{fluid} - T_{in})/Q$, where $\bar T_{root}$ and $\bar T_{fluid}$ are conductance-weighted means. The four sum to $R_{th,base}$ plus the TIM term |
| Fin efficiency, per fin | $\eta_f = \dfrac{\sum_{i,k} G^*_{ik}(T_{fin,ik} - T_{fl,ik})}{\sum_{i,k} G^*_{ik}(T_{root,i} - T_{fl,ik})}$: actual fin heat over the heat it would shed if each column were at its own root temperature. Display beside the analytic $\tanh(mH_c)/(mH_c)$, $m = \sqrt{2\bar h/(k_f t)}$, $H_c = H + t/2$ if the tip convects. For pins $m = \sqrt{4\bar h/(k_f D)}$, $H_c = H + D/4$ |
| Overall surface efficiency | $\eta_o = 1 - (A_{fin}/A_{wet})(1 - \bar\eta_f)$ |
| Energy balance | $\lvert Q_{in} - \sum \dot m c_p (T_{out} - T_{in})\rvert / Q_{in}$. Must be below $10^{-6}$ steady. Display it; treat a failure as a solver error, not a warning |
| Hydraulics | $Q$, $U_{ch}$, $\Delta P$ split into entrance, friction, exit; $Re$; laminar/transitional/turbulent flag; bypass fraction; pumping power |
| Heat transfer | $\bar h(x)$ per channel, $Nu$, NTU, effectiveness, the T-versus-H band on $R_{th}$ |
| Fields | base $T(x,y)$ at bottom and top; each fin $T(x,z)$; each channel fluid $T(x,z)$ or $T(x)$; per-fin heat flow |
| Confidence | list of triggered validity flags (correlation range exceeded, transitional $Re$, bypass active, short pins, $Pr$ out of range, $N>5$ cells) |

### 4.10 Natural convection (nice-to-have)

Reuse the forced-convection machinery with a buoyancy-driven flow rate for vertical plate fins **[E]**: find the channel velocity $U$ at which chimney buoyancy balances channel losses,

$$g\,\beta\,\rho\,(\bar T_{fl} - T_\infty)\,L = \left[K_c + 4 f_{app}\frac{L}{D_h} + 1\right]\frac{\rho U^2}{2},$$

inside the outer iteration (bisection on $U$, one conjugate solve per trial, or a secant update per outer iteration). Add linearised radiation from the envelope surfaces. Validate against the Bar-Cohen & Rohsenow composite for isothermal vertical plates, $Nu_s = [576/El^2 + 2.873/El^{1/2}]^{-1/2}$ with $El = Ra_s\, s/L$ **[M]**. Expect ±20 %. Horizontal-base sinks in natural convection are plume problems; do not attempt them in Tier 1.

### 4.11 Tier 0 (closed-form cross-check)

Plate fins, ducted **[V]** for the channel model. With channel velocity $U$ and $Re_b^{*} = (\rho U s/\mu)(s/L)$:

$$Nu_i = \left[\left(\frac{Re_b^{*} Pr}{2}\right)^{-3} + \left(0.664\sqrt{Re_b^{*}}\,Pr^{1/3}\sqrt{1 + \frac{3.65}{\sqrt{Re_b^{*}}}}\right)^{-3}\right]^{-1/3}, \qquad h = Nu_i\,\frac{k}{s},$$

$$\eta = \frac{\tanh(mH)}{mH}, \quad m = \sqrt{\frac{2h}{k_f t}\left(1 + \frac{t}{L}\right)}, \qquad R_{fins} = \frac{1}{h\,(2 N_c L H\,\eta + N_c L s)} .$$

$h$ here is referenced to the **inlet** temperature, so $R_{fins}$ already contains the fluid heating. Do not add a caloric resistance. Valid $0.26 \le Re_b^{*} \le 175$, air.

Spreading (Lee et al.) **[M]**: $a = \sqrt{A_s/\pi}$, $b = \sqrt{A_{base}/\pi}$, $\epsilon = a/b$, $\tau = t_b/b$, $Bi = 1/(\pi k_b b R_{fins})$, $\lambda = \pi + 1/(\sqrt{\pi}\epsilon)$,

$$\Phi = \frac{\tanh(\lambda\tau) + \lambda/Bi}{1 + (\lambda/Bi)\tanh(\lambda\tau)}, \qquad \psi_{max} = \frac{\epsilon\tau}{\sqrt\pi} + \frac{(1-\epsilon)\Phi}{\sqrt\pi}, \qquad R_{base+spread} = \frac{\psi_{max}}{\sqrt\pi\,k_b\,a}.$$

$R_{th} \approx R''_{TIM}/A_s + R_{base+spread} + R_{fins}$. Centred single source only; for off-centre or multiple rectangular sources the series solution of Yovanovich, Muzychka & Culham applies, but Tier 1 already covers those cases. Show it beside Tier 1; a difference above 15 % for a centred source on a ducted plate-fin sink in the valid range indicates a bug.

---

## 5. Verification and validation

### 5.1 Analytic and numerical reference cases (must pass in CI)

| # | Case | Set-up | Pass criterion |
|---|---|---|---|
| A1 | 1D fin, convective tip | One fin, $k_b \to 10^6$, fixed $h$, $\dot m \to \infty$ so fluid stays at $T_\infty$. Compare $T(z)$ and root heat flow with $\theta/\theta_b = \dfrac{\cosh m(H-z) + (h/mk)\sinh m(H-z)}{\cosh mH + (h/mk)\sinh mH}$, $q = \sqrt{hPkA_c}\,\theta_b\,\dfrac{\sinh mH + (h/mk)\cosh mH}{\cosh mH + (h/mk)\sinh mH}$ | < 0.5 % at $N_{zf}=10$, $mH \le 2$; second-order convergence in $\Delta z$ |
| A2 | Lumped capacitance | $k \to 10^6$, fixed $h$, $\dot m \to \infty$: $T = T_\infty + QR(1 - e^{-t/RC})$ | Error at $t = RC$ below $\Delta t/(2RC)$; halves when $\Delta t$ halves |
| A3 | Energy closure | Any case | Steady imbalance < $10^{-6}$; transient $\int Q_{in}dt - \Delta E_{stored} - \int Q_{out}dt$ < $10^{-6}$ of input |
| A4 | $\varepsilon$–NTU | Isothermal walls ($k \to 10^6$), uniform $h$: outlet $\theta = e^{-NTU}$ | < $10^{-6}$ for $N_x \in \{5, 20, 80\}$ with the exponential correction; first-order error without it |
| A5 | Developing-flow limit | Isothermal parallel-plate channel ($\varepsilon \to 0$), laminar: compare $-\ln\theta_{b,out}/(4x^*)$ with the benchmark table below | < 2 % |
| A6 | Fully developed limits | Long channel: local $Nu \to 7.541$ (T), 8.235 (H) for $\varepsilon=0$; 2.98 and 3.61 for $\varepsilon = 1$; $fRe \to 24$ and 14.23 | < 0.5 % |
| A7 | Spreading | Fins replaced by uniform $h$ on the base top; centred square source; compare with Lee et al. (4.11) | < 5 % (the closed form is itself approximate for rectangles) |
| A8 | Semi-infinite early time | Uniform flux on the whole base bottom, thick base, $t \ll \tau_b$: $T_s - T_0 = 2q''\sqrt{\alpha t/\pi}/k$ | < 3 % with $N_{zb} \ge 6$; documents the early-time error of the default $N_{zb} = 3$ |
| A9 | Property fits | Spot table in 4.5.1 | 4 significant figures |
| A10 | Correlation check values | $\xi$, $f$ and $j$ check values in 4.4.3 and 4.4.4; Žukauskas on the Incropera staggered-bank example quoted by Khan et al. **[V]** ($D$ = 16.4 mm, $S_L$ = 34.3 mm, $S_T$ = 31.3 mm, 7 rows, 6 m/s air at 15 °C, tubes at 70 °C): $U_{max}$ = 12.6 m/s, $Re_D$ = 13 943, giving $\overline{Nu}_D = 87.9$, $h = 135.6$ W/m²K | < 1 % |

Benchmark for A5 **[B]**: boundary-layer marching solution, parallel plates, uniform inlet velocity and temperature, $D_h = 2s$. "T mean" is the log-mean Nusselt number; "H mean" is the $x$-average of the local value.

| $x^*$ | T mean, $Pr$=0.7 | T mean, $Pr$=7 | H mean, $Pr$=0.7 | H mean, $Pr$=7 |
|---|---|---|---|---|
| 0.0005 | 34.72 | 27.31 | 46.46 | 35.44 |
| 0.001 | 25.49 | 20.65 | 33.94 | 26.57 |
| 0.002 | 19.00 | 15.96 | 25.07 | 20.27 |
| 0.005 | 13.35 | 11.89 | 17.24 | 14.72 |
| 0.01 | 10.70 | 9.94 | 13.43 | 12.00 |
| 0.02 | 9.14 | 8.77 | 10.99 | 10.24 |
| 0.05 | 8.17 | 8.02 | 9.35 | 9.04 |
| 0.1 | 7.83 | 7.75 | 8.79 | 8.64 |
| 0.2 | 7.63 | 7.60 | 8.51 | 8.44 |

Hydraulic benchmark from the same solution, $f_{app} Re_{D_h}$ at $x^+ = L/(D_h Re)$: 110.5 (0.001), 53.0 (0.005), 40.2 (0.01), 32.4 (0.02), 27.3 (0.05), 24.84 (0.2). The formula in 4.4.1 gives 111.4, 54.3, 41.9, 34.2, 28.5, 25.2.

How the benchmark was produced, so it can be regenerated as a test fixture: boundary-layer equations between parallel plates (half channel, symmetry at the centreline), 400 wall-clustered points, implicit marching in $x$ with 0.6 % geometric step growth, pressure gradient from the global mass constraint each step, transverse velocity from continuity. It returns 7.5407, 8.2353 and $fRe$ = 24.0 in the developed limit, and is within 0.5 % of Shah & London's flat-duct $f_{app}Re$ = 111.0 at $x^+ = 0.001$ **[M]**. It neglects axial diffusion, so it applies for $Re_{D_h} \gtrsim 50$.

### 5.2 Published data

| # | Source | What to reproduce | Published numbers |
|---|---|---|---|
| E1 | Teertstra et al. 1999/2002 **[V]** | Ducted plate-fin sink: $s$ = 2.18 mm, $t$ = 1.25 mm, $L$ = 115 mm, $H$ = 49 mm, 15 channels, $k$ = 200 W/m·K; approach 2–8 m/s with channel velocity $U = 1.877\,U_a$; 100–500 W on a back-to-back pair. Plot $Nu_b = Q_{ch}\,s/[k\,2LH\,(\bar T_s - T_a)]$ against $Re_b^{*}$ | Data span $Re_b^{*} \approx 10$–35, $Nu_b \approx 1.9$–3.4, fin efficiency 0.85 → 0.75. Their model (4.11) matches the data with 2.1 % RMS, 6 % maximum. **Tier-1 prototype: +2.3 % to +4.9 % relative to their model [B]** (layered fluid, compared on mean fin-root temperature). Roughly 2 % of that is expected from the base-floor area, which their definition omits; this split is an estimate, not isolated |
| E2 | Leonard, Teertstra, Culham, Zaghlol 2002 **[V]** | Bypass. Two sinks: $H$ = 49.8 / 50.3 mm, $L$ = 127 mm, $s$ = 2.1 / 4.2 mm, $t$ = 1.2 mm, base 12.7 mm; top bypass height 0, 0.25, 0.5, 0.75, 1.0 × $H$; approach 2–8 m/s. Compare mean inter-fin velocity and $R_{th}$ | Their leakage model: 5 % RMS, 8 % maximum on velocity. They found the Jonsson–Palm physical model within 25 %. Measurement uncertainty: $R$ 1.4 %, inter-fin velocity up to 25 % |
| E3 | Jonsson & Moshfegh 2001 **[V, abstract only]** | 42 sinks: plate, strip, round and square pins, in-line and staggered; base width 52.8 mm; $H$ = 10, 15, 20 mm; $B/CB$ = 0.84, 0.53, 0.33; $H/CH$ = 1, 0.67, 0.33; duct $Re$ 2000–16500 | Their empirical correlation: about ±10 % on $R_{th}$, ±20 % on $\Delta P$ (Jonsson & Palm). The correlation constants are in the paper (IEEE Xplore); obtain it before implementing this comparison |
| E4 | Simons 2003 (two articles) **[V, text only]** | Model-to-model: 50 × 50 mm aluminium sink, $t$ = 0.5 mm, 10–30 fins, $H$ = 12.5–50 mm, at 2.5 m/s and at 0.0024 m³/s; fan matching | 10-fin 12.5 mm sink operating point 4.1 CFM (0.0019 m³/s); minimum $R_{th}$ at 23 fins; little gain above $H \approx 37$ mm. Use `keModel: 'simons'` |
| E5 | Qu & Mudawar 2002 **[M]** | Water, laminar, copper microchannel sink: 21 channels 231 µm × 713 µm, 44.8 mm long, 1 cm wide; $Re$ 139–1672; 100 and 200 W/cm² | Measured $\Delta P$ and wall temperatures agree with conventional laminar theory. Good test of liquid property variation and the T/H blend |
| E6 | Tuckerman & Pease 1981 **[M]** | Silicon microchannels about 50 µm × 300 µm, 1 cm², water | 0.09 K·cm²/W at 790 W/cm². Extreme-aspect sanity case |
| E7 | Žukauskas 1972; Khan et al. 2005 **[V]** | Tube-bank $Nu$ and $\Delta P$ for compact (1.25 × 1.25) and wide (2.1 × 2.1) banks | Table values in Khan et al.: wide bank 87.9 (Žukauskas) against 88.3 (analytical); compact 152 against 196 |
| E8 | Manglik & Bergles 1995 **[M]** | $j$ and $f$ against their tabulated cores | ±20 % |

### 5.3 Tier 1 against Tier 2

A fixed matrix of 12 cases run through both, results committed to the repo: plate-fin air ducted (3 flows), plate-fin water (laminar and turbulent), plate-fin with top bypass (2 clearances), pins in-line and staggered (air), pins (water), offset strip, one transient step. Publish the differences in the app's "accuracy" page. This is the project's actual evidence for the laptop-versus-commercial question.

### 5.4 Expected accuracy

Stated as expected deviation from a careful experiment, steady state. Experimental uncertainty itself is typically ±3–5 % on $R_{th}$ and ±5–10 % on $\Delta P$.

| Case | Tier 1 $R_{th}$ | Tier 1 $\Delta P$ | Tier 2 $R_{th}$ | Tier 2 $\Delta P$ |
|---|---|---|---|---|
| Plate fins, ducted, laminar, air | ±10 % (typically 5 %) | ±15 % | ±5–8 % | ±5–10 % |
| Plate fins, liquid, laminar | ±10 % plus T/H band | ±15 % plus manifolds | ±5–8 % | ±10 % |
| Plate fins, turbulent ($Re > 4000$) | ±15 % | ±15–20 % | ±10–15 % | ±10–20 % |
| Transitional ($2300 < Re < 4000$) | ±25 % | ±25 % | ±15–25 % | ±20 % |
| Plate fins with bypass | ±15–25 % | ±20 % | ±8–12 % | ±10–15 % |
| Round pins | ±15–20 % | ±25–30 % | ±10–15 % | ±15 % |
| Square / elliptical pins, short pins | ±30 % | ±40 % | ±10–15 % | ±15 % |
| Offset strip | ±20 % | ±20 % | ±10–15 % | ±15 % |
| Natural convection, vertical fins | ±20 % | n/a | ±10–15 % | n/a |

Transient: thermal masses are known to a few percent, so time constants inherit the steady $R_{th}$ error plus about 5 %. Early-time junction response (below $\tau_b$) depends on TIM and package details more than on the sink.

Commercial codes (Icepak, FloTHERM, 6SigmaET, COMSOL) solve the same equations as Tier 2 and land in the Tier 2 columns for a single heat sink. Published vendor and user validations are in the ±5–15 % range **[E]**. Their advantages are elsewhere (section 7).

---

## 6. Tier 2: OpenFOAM conjugate heat transfer

### 6.1 Container

- Image: `opencfd/openfoam-default:2506` (or `:2512`). Both tags publish `linux/arm64` **[V]**; pin the digest. Fallbacks with arm64 builds: `microfluidica/openfoam`, or the native macOS OpenFOAM.app build.
- Keep the case directory on a Docker **named volume**. macOS bind mounts are slow for thousands of small files.
- Give Docker Desktop at least 10 GB RAM and all cores.
- Server pattern (same as the OpenSees container in the sibling project): `POST /api/cfd/jobs` writes the case from the Tier-1 parameter set and starts the run; `GET /api/cfd/jobs/:id` returns log tail, residuals and monitored $T_{max}$; results are parsed from `postProcessing/`.

### 6.2 Case template

```
case/
  system/   controlDict  fvSchemes  fvSolution  decomposeParDict
            blockMeshDict  topoSetDict  (snappyHexMeshDict, meshQualityDict for pins)
            fluid/{fvSchemes,fvSolution}   solid/{fvSchemes,fvSolution}
  constant/ regionProperties
            fluid/{thermophysicalProperties,turbulenceProperties,g}
            solid/thermophysicalProperties
  0/        fluid/{U,T,p,p_rgh[,k,omega,nut,alphat]}   solid/{T,p}
```

- Solver: `chtMultiRegionSimpleFoam` for steady. `chtMultiRegionFoam` for the transient comparison case only.
- **Mesh, plate fins**: generate `blockMeshDict` programmatically from the same parameters as Tier 1 (all-hex, graded to the fin walls and the leading edge), mark fin and base cells with `topoSet` box selections, then `splitMeshRegions -cellZones -overwrite`. No snapping, no layers, conformal interfaces, deterministic.
- **Mesh, pins / strips / arbitrary shapes**: background `blockMesh` plus `snappyHexMesh` with the fin STL (generated by the server), 2–3 refinement levels at the surfaces, 3–5 layers on the fluid side; or cfMesh if present in the image.
- Fluid thermo: `heRhoThermo`, `pureMixture`, `sensibleEnthalpy`; air: `perfectGas`, `hConst`, `sutherland`; liquids: `rhoConst` (or `icoPolynomial`), `hConst`, `polynomial` transport using the fits of 4.5.1.
- Solid thermo: `heSolidThermo`, `constIso`, `hConst`, `rhoConst`.
- Boundary conditions:
  - Fluid–solid interface, $T$: `compressible::turbulentTemperatureCoupledBaffleMixed` on both sides (`kappaMethod fluidThermo` / `solidThermo`). TIM or bond lines via `thicknessLayers` and `kappaLayers`.
  - Heat source: source footprint as its own patch on the base underside, `externalWallHeatFluxTemperature` with `mode power` and `Q`. Remaining external solid faces `zeroGradient`.
  - Inlet: `flowRateInletVelocity` (or `fixedValue`) for `U`, `fixedValue` for `T`, `fixedFluxPressure` for `p_rgh`.
  - Outlet: `fixedValue` `p_rgh`, `inletOutlet` for `U` and `T`.
  - Walls: `noSlip`. Duct walls adiabatic.
- **Turbulence**: `laminar` when channel $Re_{D_h} < 2000$ and the approach flow is ducted. Otherwise `kOmegaSST`, wall-resolved ($y^+ \le 1$ on fins, no wall functions in the channels), inlet intensity 2–5 %. For transitional channels run laminar and SST and report both; optionally `kOmegaSSTLM`. Do not put SST with default inlet turbulence into a laminar channel: it over-predicts heat transfer.
- Numerics: `steadyState`; gradients `cellLimited Gauss linear 1`; `bounded Gauss linearUpwind` for `U` and `h`; `Gauss linear corrected` Laplacians. `p_rgh` GAMG, others PBiCGStab/DILU. Relaxation: `p_rgh` 0.7, `U` 0.5, fluid `h` 0.95, solid `h` 1.0.
- Convergence: monitors on $T_{max}$ (solid), outlet bulk $T$, inlet–outlet $\Delta p$; stop when all change by less than 0.1 % over 200 iterations **and** the heat leaving through the outlet matches the source power within 1 %.
- Parallel: `decomposePar -allRegions` (scotch), 4–8 processes, `reconstructPar -allRegions -latestTime`.
- Mesh study: every validation case at two meshes (cell size ratio 1.5). Report the difference; do not quote a Tier-2 number without it.

### 6.3 Mesh sizes

| Case | Across gap | Through fin | Fin height | Streamwise | Total |
|---|---|---|---|---|---|
| Single channel, half-fin symmetry, laminar | 12–16 | 3–4 (half) | 50–60 | 150–200 | 0.1–0.3 M |
| Half sink, ducted | 10–12 | 3 | 40–50 | 120–160 | 1–2 M |
| Full sink, duct with bypass and plenums | 8–10 | 3 | 40 | 200–250 | 3–6 M |
| Staggered pin sink, half model, snappyHexMesh | 12–16 around each pin plus layers | | | | 2–5 M |

### 6.4 Run time on this laptop **[E]**

Not measured in this study. Estimates from typical OpenFOAM throughput on Apple-silicon performance cores (order 1 s per SIMPLE iteration per million cells for incompressible flow on 8 threads), a factor of about 2 for the multi-region energy-coupled solver, and 1500–3000 iterations to converge the solid:

| Case | Cells | Estimated wall-clock | Memory |
|---|---|---|---|
| Single channel | 0.1–0.3 M | 5–20 min | < 1 GB |
| Half sink, ducted | 1–2 M | 1–3 h | 2–4 GB |
| Full sink with bypass | 3–6 M | 4–12 h (overnight) | 5–10 GB |

About 5–6 M cells is the ceiling with 16 GB. The first Tier-2 task is to measure the single-channel and half-sink cases and replace this table with real numbers.

### 6.5 What Tier 2 buys

- Real flow distribution: bypass, tip leakage, entrance separation at blunt fin edges, recirculation behind pins, manifold maldistribution in cold plates.
- Geometry outside the correlations: non-circular pins, short pins, flared and tapered fins, mixed layouts, cut-outs for clips and screws.
- Local heat-transfer coefficients instead of perimeter-averaged ones.
- An independent check of Tier 1 that does not share its correlations.

What it does not buy: better answers for a ducted laminar plate-fin sink, where both tiers are limited by how well the real boundary conditions (TIM, flatness, inlet profile, fan swirl) are known.

---

## 7. What a laptop can do, and what needs paid software

**A laptop with open tools does this well:**

- A single heat sink or cold plate, any of the fin types here, steady and transient, with a fan or pump curve. Tier 1 gives design-quality answers in under a second for ducted plate fins; Tier 2 gives CFD-grade answers in minutes to hours.
- Parameter sweeps and optimisation over thousands of designs (Tier 1 only; commercial CFD cannot do this interactively either).
- Laminar conjugate heat transfer at CFD fidelity up to about 5 M cells.
- RANS for turbulent channels and ducts at the same size.

**A laptop does this slowly or with care:**

- Full sinks with bypass at mesh-converged resolution (overnight).
- Transitional flow. No RANS model is reliable there in any code; commercial tools have the same problem with better defaults.
- Transient CFD of a warm-up (hundreds of seconds of physical time). Use Tier 1 for the time response and Tier 2 for the steady resistance.

**Paid software still earns its price for:**

- **System-level models**: a whole chassis with boards, hundreds of components, several fans, vents and cabling. This is 10–100 M cells, and the cost is in geometry handling and meshing, not physics.
- **CAD and ECAD ingestion**: automatic clean-up and meshing of imported assemblies, PCB trace and via import for board-level conductivity maps.
- **Component libraries with test pedigree**: fan models with swirl and stall, compact package models (two-resistor, DELPHI), TIM and material databases, heat pipes and vapor chambers.
- **Physics we do not have**: two-phase cooling (heat pipes, vapor chambers, boiling cold plates), radiation with view factors and solar loading in complex enclosures, Joule heating coupled to board layout, resolved rotating fans. OpenFOAM can do some of these; none is routine on 16 GB.
- **Workflow and assurance**: support, qualified releases, audit trail, design-of-experiments and optimisation front ends, HPC licensing. For a regulated product this matters more than accuracy.

**What paid software does not provide for a single heat sink: better physics.** A mesh-converged laminar or RANS conjugate solution is the same in OpenFOAM, Fluent or Icepak. The differences reported in practice come from meshing shortcuts, turbulence defaults and boundary-condition assumptions. For this problem class the limiting uncertainties are the same for everyone: TIM resistance (often ±30 %), the real fan operating point in the installed system, inlet flow non-uniformity, and transition.

---

## 8. Open items and constants to re-verify

Not blocking the Tier-1 implementation, but each should be closed before the accuracy page is published.

1. **[M] items to check once against the primary source**: Žukauskas table constants and row factors; Gnielinski and Jones; Manglik–Bergles exponents (numerically sane, check values given); Shah & London polynomials (verified at $\varepsilon = 0$ and 1); Lee et al. spreading formula; Yovanovich constriction factor; Metzger short-pin correlation (lowest confidence); Bar-Cohen & Rohsenow; Qu & Mudawar and Tuckerman & Pease dimensions; solid property table.
2. **[E] modelling choices to validate against Tier 2**: T/H blending rule; turbulent inter-layer mixing coefficient; staggered-array lateral mixing fraction $\chi$; non-circular pin multipliers; flared-fin flow split; natural-convection closure.
3. **Recalibrated laminar correlation (4.4.1)**: verified for parallel plates only. Check $\varepsilon$ = 0.25, 0.5 and 1 against Tier-2 single-channel runs or Shah & London's rectangular-duct tables.
4. **Bypass**: the leakage model is built and checked against CFD (4.6.2, as built), but the measurements don't want it; compare with E2 (Leonard et al. measured the inter-fin velocity along the sink) and E3 to find out which is right. Until then bypass results carry the "indicative" label and the leakage sits in the spread.
5. **Jonsson & Moshfegh correlation constants**: not retrievable from open sources during this study; needs the paper.
6. **Tier-2 run times** are estimates; measure them.
7. **Exit-loss convention**: done (docs/bypass.md): duct CFD replaced Borda–Carnot with the developed profile's momentum, and the laminar entry loss with none beyond $f_{app}$.

---

## 9. References

1. Teertstra, P., Yovanovich, M.M., Culham, J.R., Lemczyk, T. "Analytical forced convection modeling of plate fin heat sinks." *Proc. 15th IEEE SEMI-THERM Symposium*, San Diego, 1999, pp. 34–41. Journal version: Teertstra, P., Yovanovich, M.M., Culham, J.R., *Journal of Electronics Manufacturing* 10(4), 2000, pp. 253–261 (the validation data and figures used here are from this version).
2. Muzychka, Y.S., Yovanovich, M.M. "Laminar forced convection heat transfer in the combined entry region of non-circular ducts." *ASME Journal of Heat Transfer* 126(1), 2004, pp. 54–61.
3. Muzychka, Y.S., Yovanovich, M.M. "Laminar flow friction and heat transfer in non-circular ducts and channels: Part I – hydrodynamic problem; Part II – thermal problem." *Compact Heat Exchangers: A Festschrift on the 60th Birthday of Ramesh K. Shah*, Grenoble, 2002, pp. 123–139.
4. Shah, R.K., London, A.L. *Laminar Flow Forced Convection in Ducts*. Advances in Heat Transfer, Supplement 1. Academic Press, 1978.
5. Kays, W.M., London, A.L. *Compact Heat Exchangers*, 3rd ed. McGraw-Hill, 1984.
6. Gnielinski, V. "New equations for heat and mass transfer in turbulent pipe and channel flow." *International Chemical Engineering* 16(2), 1976, pp. 359–368. Also: Gnielinski, V. "On heat transfer in tubes." *International Journal of Heat and Mass Transfer* 63, 2013, pp. 134–140.
7. Jones, O.C. "An improvement in the calculation of turbulent friction in rectangular ducts." *ASME Journal of Fluids Engineering* 98(2), 1976, pp. 173–180.
8. Žukauskas, A. "Heat transfer from tubes in crossflow." *Advances in Heat Transfer* 8, 1972, pp. 93–160. Also: Žukauskas, A., Ulinskas, R. *Heat Transfer in Tube Banks in Crossflow*. Hemisphere, 1988.
9. Khan, W.A., Culham, J.R., Yovanovich, M.M. "Convection heat transfer from tube banks in crossflow: analytical approach." *43rd AIAA Aerospace Sciences Meeting*, Reno, 2005. Journal version: *International Journal of Heat and Mass Transfer* 49, 2006, pp. 4831–4838.
10. Khan, W.A., Culham, J.R., Yovanovich, M.M. "Optimization of pin-fin heat sinks using entropy generation minimization." *Proc. ITherm 2004*, Las Vegas, 2004; *IEEE Transactions on Components and Packaging Technologies* 28(2), 2005, pp. 247–254.
11. Khan, W.A., Culham, J.R., Yovanovich, M.M. "Modeling of cylindrical pin-fin heat sinks for electronic packaging." *IEEE Transactions on Components and Packaging Technologies* 31(3), 2008, pp. 536–545.
12. Metzger, D.E., Berry, R.A., Bronson, J.P. "Developing heat transfer in rectangular ducts with staggered arrays of short pin fins." *ASME Journal of Heat Transfer* 104(4), 1982, pp. 700–706.
13. Manglik, R.M., Bergles, A.E. "Heat transfer and pressure drop correlations for the rectangular offset strip fin compact heat exchanger." *Experimental Thermal and Fluid Science* 10(2), 1995, pp. 171–180.
14. Simons, R.E. "Estimating parallel plate-fin heat sink thermal resistance." *Electronics Cooling* 9(1), February 2003. Simons, R.E. "Estimating parallel plate-fin heat sink pressure drop." *Electronics Cooling* 9(2), May 2003.
15. Culham, J.R., Muzychka, Y.S. "Optimization of plate fin heat sinks using entropy generation minimization." *IEEE Transactions on Components and Packaging Technologies* 24(2), 2001, pp. 159–165.
16. Leonard, W., Teertstra, P., Culham, J.R., Zaghlol, A. "Characterization of heat sink flow bypass in plate fin heat sinks." IMECE2002-39556, *Proc. ASME IMECE*, New Orleans, 2002.
17. Jonsson, H., Moshfegh, B. "Modeling of the thermal and hydraulic performance of plate fin, strip fin, and pin fin heat sinks – influence of flow bypass." *IEEE Transactions on Components and Packaging Technologies* 24(2), 2001, pp. 142–149.
18. Jonsson, H., Palm, B. "Thermal and hydraulic behavior of plate fin and strip fin heat sinks under varying bypass conditions." *IEEE Transactions on Components and Packaging Technologies* 23(1), 2000, pp. 47–54.
19. Butterbaugh, M.A., Kang, S.S. "Effect of airflow bypass on the performance of heat sinks in electronic cooling." *Advances in Electronic Packaging*, ASME EEP-Vol. 10-2, 1995, pp. 843–848.
20. Simons, R.E., Schmidt, R.R. "A simple method to estimate heat sink air flow bypass." *Electronics Cooling* 3(2), May 1997.
21. Lee, S. "Optimum design and selection of heat sinks." *IEEE Transactions on Components, Packaging, and Manufacturing Technology – Part A* 18(4), 1995, pp. 812–817.
22. Lee, S., Song, S., Au, V., Moran, K.P. "Constriction/spreading resistance model for electronics packaging." *Proc. ASME/JSME Thermal Engineering Conference*, Vol. 4, 1995, pp. 199–206.
23. Yovanovich, M.M., Muzychka, Y.S., Culham, J.R. "Spreading resistance of isoflux rectangles and strips on compound flux channels." *Journal of Thermophysics and Heat Transfer* 13(4), 1999, pp. 495–500.
24. Bar-Cohen, A., Rohsenow, W.M. "Thermally optimum spacing of vertical, natural convection cooled, parallel plates." *ASME Journal of Heat Transfer* 106(1), 1984, pp. 116–123.
25. Qu, W., Mudawar, I. "Experimental and numerical study of pressure drop and heat transfer in a single-phase micro-channel heat sink." *International Journal of Heat and Mass Transfer* 45(12), 2002, pp. 2549–2565.
26. Tuckerman, D.B., Pease, R.F.W. "High-performance heat sinking for VLSI." *IEEE Electron Device Letters* 2(5), 1981, pp. 126–129.
27. Stephan, K. "Wärmeübergang und Druckabfall bei nicht ausgebildeter Laminarströmung in Rohren und in ebenen Spalten." *Chemie Ingenieur Technik* 31(12), 1959, pp. 773–778.
28. Churchill, S.W., Usagi, R. "A general expression for the correlation of rates of transfer and other phenomena." *AIChE Journal* 18(6), 1972, pp. 1121–1128.
29. Incropera, F.P., DeWitt, D.P., Bergman, T.L., Lavine, A.S. *Fundamentals of Heat and Mass Transfer*, 6th ed. Wiley, 2007.
30. Bell, I.H., Wronski, J., Quoilin, S., Lemort, V. "Pure and pseudo-pure fluid thermophysical property evaluation and the open-source thermophysical property library CoolProp." *Industrial & Engineering Chemistry Research* 53(6), 2014, pp. 2498–2508.
31. van der Vorst, H.A. "Bi-CGSTAB: a fast and smoothly converging variant of Bi-CG for the solution of nonsymmetric linear systems." *SIAM Journal on Scientific and Statistical Computing* 13(2), 1992, pp. 631–644.
32. Saad, Y. *Iterative Methods for Sparse Linear Systems*, 2nd ed. SIAM, 2003.
33. OpenCFD Ltd. *OpenFOAM v2506 / v2512 User Guide*, solvers `chtMultiRegionSimpleFoam` and `chtMultiRegionFoam`; container images `opencfd/openfoam-default` (Docker Hub).
34. Gaddis, E.S., Gnielinski, V. "Pressure drop in cross flow across tube bundles." *International Chemical Engineering* 25(1), 1985, pp. 1–15. The equations as printed in: Martin, H., Gnielinski, V. "Calculation of heat transfer from pressure drop in tube bundles." KIT (publikationen.bibliothek.kit.edu/1000034867), Appendix 9.1.
35. Khan, W.A. *Modeling of Fluid Flow and Heat Transfer for Optimization of Pin-Fin Heat Sinks.* PhD thesis, University of Waterloo, 2004 (UWSpace 10012/947): eqs. 6.59–6.60, and Žukauskas & Ulinskas's recommended tube-bank relations in Tables 2.2–2.3.

---

## 10. Implementation status (Tier 1, `src/engine/thermal`)

What the code does today against this spec. Tests are in `test/thermal.test.js` (`npm test`).

**Implemented as specified:** the conjugate network in one monolithic matrix (base 3D FV, plate fins as 2D sheets,
pins as 1D rods, coolant marched per stream), BiCGSTAB + ILU(0); the exact exponential coolant cell (written as a
cell-mean form, $\bar T = aT_{up} + (1-a)T$, $a = ((1-e^{-N})/N - e^{-N})/(1-e^{-N})$, which is algebraically the same
as $G^* = G(e^N-1)/N$ against the outflow temperature and keeps an M-matrix); the recalibrated laminar composite of
4.4.1 with per-stream T/H blending and the cell-averaging rule; the liquid property ratios; Gnielinski with the
transitional blend; for pins Žukauskas (1987 constants, ln-Re blending, per-row factors; staggered) and Martin & Gnielinski's Lévêque route (in-line), Gaddis & Gnielinski friction;
Manglik–Bergles for strips; entry and exit losses per 4.6.1 as built (no laminar entry loss, the exit profile's momentum), to the exit plane or mixed out; the two-path bypass of 4.6.2 with the wake's suction $C_w$ = 0.3 and the outside's heat to the bypass; quadratic fan
and pump curves; CoolProp property fits (air, water, EG and PG 50 %, silicone 2 cSt); the solid table; $t/6k$, $D/8k$
and half-cell floor resistances; adiabatic fin tips under a shroud; the pin-root constriction resistance; lateral
mixing between streams of pin and strip banks; fluid heat capacity in the transient; the T/H band (plates) and the
Žukauskas–Martin & Gnielinski band (pins) as extra solves; the validity flags and the expected accuracy of 5.4; Tier 0 (4.11) shown
beside the solver for a centred source on a ducted plate sink in air.

**Verification passing:** A3 (energy, to 1e-6 for every fin type in air and water), A4 (exact coolant cell at every
NTU), A5 (within 2 % of the benchmark table at Pr 0.7 and 7, T and H; friction within +6 %), A6, A9 (water viscosity
to its stated 0.8 %), A10 (Gaddis–Gnielinski $\xi$, Manglik–Bergles $j$ and $f$, the Incropera bank's $\overline{Nu}$ = 87.9), a fin
against $\tanh(mL_c)/(mL_c)$ (within 0.02), lumped capacitance (τ within 3 %, also the energy time constant $E/P$),
grid convergence (normal within 1 % of fine), Tier 0 within 15 % (it lands within 5 % for the default sink).

**Calibrated against CFD (docs/calibration.md):**

- The fully developed limit of the laminar composite is the exact three-wall value (fins and base heated, shroud
  adiabatic; `tools/ductNu.js`), not Shah & London's four-wall fit: 4–14% higher for ordinary fins, up to 40% lower
  for fins shorter than their gap. With it, the composite is within ±3% of CFD over sixteen channels (mean 0.999).
- The T/H wall-condition blend is β = 1 − exp(−(m_x·L/6.2)^0.9) from the axial parameter m_x·L, not the spec's rule,
  and h carries a conjugate factor φ = φ_FD^0.6 for the uneven wall round a real fin (φ_FD exact for fully developed
  flow, tools/ductConjugate.js). Fitted on half of 35 conjugate CFD channels (air to Pr 50); the other half within
  −3.3% to +1.2%.

**Deviations, each a choice to revisit:**

- Plate fins sit at pitch $W/N$ with a half gap at each edge (not flush at the edges); the edge half-channels are
  streams of their own against an adiabatic duct wall.
- One mixed coolant layer per stream ($N_\ell = 1$), not layers in $z$. The spec measured the layers' effect at
  0.7–0.9 % on the Teertstra geometry; needed before flared fins are added.
- Offset strips are 2D sheets over their own length (like short plate fins) with streams one base cell wide and
  lateral mixing, not 1D posts on half-pitch columns. Pin streams are also one base cell wide (finer than half a
  pitch), with the mixing scaled so the column-to-column exchange is the spec's χ.
- Transient: BDF2 on a uniform step (≤ 400 steps, 4000 cap), started by one backward Euler step, rather than graded
  backward Euler. The lumped-capacitance test showed backward Euler on a uniform step lagging by about half a step;
  BDF2 removed it. The run length is $6\tau_E$ (step), $t_{on} + 5\tau_E$ (pulse) or $5\tau_E$ + 3 periods (cycle),
  with $\tau_E = E_{stored}/P$ from the steady solution, unless the user sets it.
- Node ordering is reverse Cuthill–McKee, not by x-slab. RCM gave no fewer iterations than the natural order (base,
  fins, coolant) in a quick trial; the x-slab order, which puts the advection in the lower triangle, is not yet tried
  and is the first thing to try for transient speed (about 10 BiCGSTAB iterations per step now).
- Liquids: one flow split by stream area, not per-channel viscosity balancing (4.6.1); no port or manifold losses.
- Validation so far: docs/validation.md (Teertstra's sink; OpenFOAM mesh studies, a cold plate and the half sink),
  docs/calibration.md (35 conjugate CFD channels, fitted on half and checked on the rest), docs/bypass.md (two wind
  tunnel studies of open sinks and duct CFD of both) and docs/pins.md (2D SU2 pin cells).
- Tier 2: the single-channel case (plate fins, ducted, air or liquid, laminar) and the half sink with its real sources
  are built (`server/cfd`); the channel check runs from the page and from MCP in 5–7 s with the modified solver
  (docs/openfoam-speed.md). Measured on the M5: 47k cells 5 s, 148k cells 2.1 min and 299k cells 4.2 min at the stock
  fixed iteration counts, 17 s for the 299k half sink with SIMPLEC and the residual stop; this replaces §6.4's
  estimates for those rows.
- Tier 2, open sinks (server/cfd/duct.js, ductFields.js, ductCheck.js): the plate-fin sink in its duct with the
  clearances around it, half the width by symmetry, the flow only (simpleFoam, k-ω SST; one multi-graded blockMesh box
  with the fins cut out by topoSet and subsetMesh). The page's CFD check runs it for an open design: the share of the
  air through the fins, its velocity there and the floor-tap pressure drop against the solver, with the flow drawn from
  the side and from above (speed and streamlines; features/thermal/DuctVisuals.jsx), and in the 3D view (Show, CFD
  flow: the sink in the solver's temperatures in its duct, streamlines traced through the CFD's 3D velocity field from
  upstream through three gaps at two heights, over the tips, beside the sink, and from the wake, colored by speed on
  a second scale; a depth buffer of the sink's faces hides the parts of the lines and the duct's edges that the fins
  hide, the lines' drawn dashed; ductFields.js lines3d, lib/draw/sink3d.js). Against Butterbaugh & Kang:
  docs/bypass.md.
- The channel check's pictures (server/cfd/channelFields.js, features/thermal/CfdVisuals.jsx): the run's last fields
  (and the cell centres, which Allrun writes) put on the unit cell's grid beside the solver's on the same evenly heated
  sink: a section across the channel at 0–100% of the length (by temperature, or by the coolant's speed), the
  temperatures along the flow, and the fin up its height with the coolant across the gap.
- Transition (§4.4.2): a smooth inlet (the default) keeps a plate channel laminar until its flow has developed
  (the entry length 0.05·Re·D_h, or Re_x = 3·10⁵); a turbulent inlet blends from Re_Dh 2300 as the spec has it.
  Teertstra's data and laminar CFD both supported the change (docs/validation.md).
- Not yet: Z_th / Foster export, lumped source nodes ($C_j$, $R_{jc}$), fan-curve tables and fan multiples,
  natural convection, flared, square and elliptical pins, short-pin (Metzger) correlation, the remaining
  published-data comparisons (5.2), and Tier 2 for pins (snappyHexMesh) and transients. Built since this list was
  first written: the leakage over the tips (`tipLeak`, docs/bypass.md) and Tier 2 for the half sink, open sinks in
  their ducts and liquids (above).
