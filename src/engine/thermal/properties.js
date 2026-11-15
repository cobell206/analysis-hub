// Coolant properties against temperature T (°C, 1 atm): density rho (kg/m³), specific heat cp (J/kg·K), conductivity
// k (W/m·K), viscosity mu (Pa·s) and Pr. Fits to CoolProp 8.0 from docs/thermal-solver.md §4.5.1, each within 0.15%
// (water's viscosity 0.8%) over its range: air −20–200 °C, the liquids 0–100 °C (clamped there).
export const T0 = 273.15;

const out = (rho, cp, k, mu) => ({ rho, cp, k, mu, Pr: (mu * cp) / k });
const cl = (T, a, b) => Math.max(a, Math.min(b, T));

const air = (T) => {
  const t = cl(T, -20, 200);
  return out(101325 / (287.05 * (t + T0)), 1005.68 + 1.4644e-2 * t + 4.1037e-4 * t * t, 2.43625e-2 + 7.58689e-5 * t - 3.26349e-8 * t * t, 1.722009e-5 + 4.952646e-8 * t - 2.735688e-11 * t * t);
};
const water = (T) => {
  const t = cl(T, 0, 100);
  return out(
    999.8992 + 4.848575e-2 * t - 7.42055e-3 * t ** 2 + 4.038334e-5 * t ** 3 - 1.260983e-7 * t ** 4,
    4217.592 - 2.797837 * t + 6.887724e-2 * t ** 2 - 6.852378e-4 * t ** 3 + 2.753453e-6 * t ** 4,
    0.5565064 + 2.351449e-3 * t - 1.520325e-5 * t ** 2 + 3.802665e-8 * t ** 3,
    Math.exp(-10.48044 + 521.139 / (t + T0 - 147.482)),
  );
};
// ethylene glycol and propylene glycol, 50% by volume in water (ASHRAE)
const eg50 = (T) => {
  const t = cl(T, 0, 100);
  return out(1081.087 - 0.3384497 * t - 2.429014e-3 * t * t, 3203.401 + 3.858737 * t, 0.3637671 + 9.052404e-4 * t - 3.865729e-6 * t * t,
    Math.exp(-4.794039 - 4.378271e-2 * t + 3.241109e-4 * t * t - 1.352812e-6 * t ** 3));
};
const pg50 = (T) => {
  const t = cl(T, 0, 100);
  return out(1052.704 - 0.4404162 * t - 2.565976e-3 * t * t, 3454.761 + 3.858071 * t, 0.3494207 + 7.108092e-4 * t - 3.856223e-6 * t * t,
    Math.exp(-3.974739 - 6.002584e-2 * t + 4.118055e-4 * t * t - 1.265574e-6 * t ** 3));
};
// a low-viscosity silicone dielectric fluid, 2 cSt class (CoolProp PMS2)
const silicone = (T) => {
  const t = cl(T, 0, 100);
  return out(875.754 - 1.02576 * t, 1729.317 + 2.10788 * t, 0.1146124 - 2.11212e-4 * t, Math.exp(-6.201068 - 2.133236e-2 * t + 8.09988e-5 * t * t));
};

export const PROPS = { air, water, eg50, pg50, silicone };
export const props = (fluid, T) => PROPS[fluid](T);
