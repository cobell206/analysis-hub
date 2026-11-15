// How the thermal page writes times, flows and pressures.
import { fmt } from '../../lib/format.js';

// 45 s, 2:30, 1:05:00
export function timeText(t) {
  if (!Number.isFinite(t)) return '–';
  if (t < 60) return `${fmt(t, t < 10 ? 1 : 0)} s`;
  const s = Math.round(t), h = Math.floor(s / 3600), mi = Math.floor((s % 3600) / 60), se = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(mi)}:${two(se)}` : `${mi}:${two(se)}`;
}

const CFM = 4.719474e-4, LPM = 1 / 60000;
// a volume flow (m³/s) in the coolant's own unit: CFM for air, L/min for liquids
export const flowOut = (q, liquid) => (liquid ? q / LPM : q / CFM);
export const flowIn = (v, liquid) => (liquid ? v * LPM : v * CFM);
export const flowUnit = (liquid) => (liquid ? 'L/min' : 'CFM');
// a pressure (Pa) in Pa, or kPa from 2 kPa up (a liquid cold plate's usual range); `at` picks the unit from a
// different pressure (a chart's largest), so a chart and its numbers share one
export const dpUnit = (p) => (Math.abs(p) >= 2000 ? 'kPa' : 'Pa');
export const dpOut = (p, at = p) => (dpUnit(at) === 'kPa' ? p / 1000 : p);
export function dpText(p, at = p) {
  const v = dpOut(p, at), u = dpUnit(at);
  return `${fmt(v, u === 'kPa' ? 2 : v < 10 ? 1 : 0)} ${u}`;
}
