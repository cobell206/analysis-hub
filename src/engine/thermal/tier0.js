// Tier 0: the closed-form resistance chain (docs/thermal-solver.md §4.11), for a ducted plate-fin sink in air with one
// source centred on the base: Teertstra's channel model (h against the inlet temperature, so the coolant's rise is
// already in it), the fin efficiency, Lee et al.'s spreading resistance, and the interface. A check beside the
// solver: in its range they agree within about 15% for a centred source, more than that means a bug.
import { MATERIALS, finPitch } from '../../lib/thermal/design.js';
import { props } from './properties.js';

const MM = 1e-3, CFM = 4.719474e-4;

export function closedForm(d) {
  const f = d.fin, c = d.coolant, src = d.sources;
  if (f.type !== 'plate' || c.fluid !== 'air' || c.duct !== 'ducted' || src.length !== 1) return null;
  if (c.spec !== 'velocity' && c.spec !== 'flow') return null;
  const s0 = src[0];
  if (Math.abs(s0.x - d.base.L / 2) > 1 || Math.abs(s0.y - d.base.W / 2) > 1) return null;
  const pr = props('air', c.Tin), k = MATERIALS[d.material].k;
  // Nc channels of gap s: N with an even pitch (the edges' half gaps counted as one), N − 1 with the outer fins flush
  const fp = finPitch(d), L = d.base.L * MM, W = d.base.W * MM, H = f.H * MM, t = f.t * MM, s = fp.gap * MM, Nc = fp.channels;
  const Q = c.spec === 'velocity' ? c.U * W * H : c.Q * CFM, U = Q / (Nc * s * H);
  const ReS = ((pr.rho * U * s) / pr.mu) * (s / L);
  const Nu = ((ReS * pr.Pr) / 2) ** -3 + (0.664 * Math.sqrt(ReS) * pr.Pr ** (1 / 3) * Math.sqrt(1 + 3.65 / Math.sqrt(ReS))) ** -3;
  const h = (Nu ** (-1 / 3) * pr.k) / s;
  const m = Math.sqrt(((2 * h) / (k * t)) * (1 + t / L)), eta = Math.tanh(m * H) / (m * H);
  const Rfins = 1 / (h * (2 * Nc * L * H * eta + Nc * L * s));
  // spreading from a centred source into the base (Lee et al.)
  const As = s0.w * s0.l * MM * MM, a = Math.sqrt(As / Math.PI), b = Math.sqrt((L * W) / Math.PI), ep = a / b, tau = (d.base.t * MM) / b;
  const Bi = 1 / (Math.PI * k * b * Rfins), lam = Math.PI + 1 / (Math.sqrt(Math.PI) * ep);
  const Phi = (Math.tanh(lam * tau) + lam / Bi) / (1 + (lam / Bi) * Math.tanh(lam * tau));
  const psi = (ep * tau) / Math.sqrt(Math.PI) + ((1 - ep) * Phi) / Math.sqrt(Math.PI);
  const Rspread = psi / (Math.sqrt(Math.PI) * k * a), Rtim = (d.tim * 1e-4) / As;
  return { Rth: Rtim + Rspread + Rfins, Rfins, Rspread, Rtim, h, eta, ReS, valid: ReS >= 0.26 && ReS <= 175 };
}
