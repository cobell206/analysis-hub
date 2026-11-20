// Places a CAD bounding box and the surrounding duct in the same axes for the viewer and case builder.

export const AXES = Object.freeze(['+x', '-x', '+y', '-y', '+z', '-z']);
const MARGINS = ['up', 'down', 'side', 'top'];
const AXIS = /^([+-]?)([xyz])$/i;
const AXIS_ERROR = 'Use x, y or z with an optional sign for flow and up.';
const PARALLEL_ERROR = 'Use different axes for flow and up.';
const MARGIN_ERROR = 'Use positive duct margins in mm.';

export function axesProblem(flow, up) {
  const x = AXIS.exec(flow), z = AXIS.exec(up);
  if (!x || !z) return AXIS_ERROR;
  return x[2].toLowerCase() === z[2].toLowerCase() ? PARALLEL_ERROR : null;
}

export function validSetup(setup) {
  if (!setup || typeof setup !== 'object' || Array.isArray(setup)) return 'Set up the duct first.';
  const { physics = 'heat', flow, up, mount, U, W, margins, fidelity } = setup;
  if (typeof flow !== 'string' || typeof up !== 'string') return AXIS_ERROR;
  const axes = axesProblem(flow, up);
  if (axes) return axes;
  if (!['floor', 'float'].includes(mount)) return 'Use floor or float for mount.';
  if (!Number.isFinite(U) || U <= 0) return 'Use a positive inlet speed.';
  if (!['heat', 'drag'].includes(physics)) return 'Use heat or drag for physics.';
  if (physics === 'heat' && (!Number.isFinite(W) || W < 0)) return 'Use non-negative heater power.';
  if (margins !== undefined && (!margins || typeof margins !== 'object' || Array.isArray(margins)
      || MARGINS.some((key) => Object.hasOwn(margins, key) && !(Number.isFinite(margins[key]) && margins[key] > 0)))) {
    return MARGIN_ERROR;
  }
  if (!['draft', 'standard', 'fine'].includes(fidelity)) return 'Choose draft, standard or fine.';
  return null;
}

export function placement(bounds, setup = {}) {
  // The case builder also supports an explicit floor cut, half ducts and flow-only cases.
  const { flow = 'x', up = 'z', mount = 'floor', half = false, solid = true } = setup;
  const drag = setup.physics === 'drag';
  const problem = axesProblem(flow, up);
  if (problem) throw new Error(problem);
  if (!['floor', 'float'].includes(mount)) throw new Error('Use floor or float for mount.');
  const axis = (s) => {
    const [, sign, letter] = AXIS.exec(s);
    return [...'xyz'].map((c) => c === letter.toLowerCase() ? (sign === '-' ? -1 : 1) : 0);
  };
  const x = axis(flow), z = axis(up), y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0]];
  const rows = [x, y, z], { lo, hi } = bounds;
  const centre = lo.map((v, i) => v + (hi[i] - v) / 2);
  const dimensions = rows.map((row) => { const k = row.findIndex(Boolean); return hi[k] - lo[k]; });
  if (!dimensions.every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error('The STL must enclose a nonzero volume.');
  }
  const [length, width, height] = dimensions;
  // Drag: walls far enough that the part blocks about 1% of the duct. Slow flow round a small part (Re under
  // 2,000, air at 25 °C) feels the inlet and the walls from much further: a sphere at Re 95 read 6% high in the
  // short duct and 0.7% high in this long one.
  // The inlet and outlet stand off by the part's frontal size, not only its length: a 100 mm cube at 15 m/s read 15%
  // high with the inlet 2 and the outlet 3.5 cube sides away, and 3% high at 6 and 12.
  const creeping = drag && Number.isFinite(setup.U) && setup.U * length * 1e-3 / 1.58e-5 < 2000;
  const size = Math.max(length, width, height), frontal = Math.max(width, height);
  const clearance = Math.ceil(creeping ? 10 * size : Math.max(2 * length, 4 * frontal));
  const defaults = drag ? { up: Math.ceil(creeping ? 10 * size : Math.max(2 * length, 6 * frontal)),
    down: Math.ceil(creeping ? 15 * size : Math.max(3.5 * length, 12 * frontal)), side: clearance, top: clearance }
    : { up: Math.ceil(length), down: Math.ceil(2 * length), side: Math.ceil(width / 2), top: Math.ceil(height / 2) };
  const margins = { ...defaults, ...setup.margins };
  if (!MARGINS.every((key) => Number.isFinite(margins[key]) && margins[key] > 0)) throw new Error(MARGIN_ERROR);
  // Keep the floor inside the part by the same shallow cut at every fidelity.
  const floor = mount === 'floor', sink = floor ? (drag ? 1 : setup.sink ?? Math.min(0.25, height / 20)) : 0;
  if (floor && (!Number.isFinite(sink) || sink < 0 || (solid && sink === 0) || sink >= height)) {
    throw new Error(`Set the floor cut to a ${solid ? 'positive' : 'non-negative'} depth smaller than the part height.`);
  }
  const box = {
    lo: [-length / 2 - margins.up, !drag && half ? 0 : -width / 2 - margins.side, -height / 2 + (floor ? sink : -margins.top)],
    hi: [length / 2 + margins.down, width / 2 + margins.side, height / 2 + margins.top],
  };
  return { rows, centre, dimensions, margins, sink, box };
}

export function toDuct({ rows, centre }, p) {
  return rows.map((row) => {
    const k = row.findIndex(Boolean);
    return row[k] > 0 ? p[k] - centre[k] : centre[k] - p[k];
  });
}
