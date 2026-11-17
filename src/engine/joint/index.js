// The joint solver: a bolted joint (./bolt.js) or a pinned joint (./pin.js), each a set of closed forms, so a solve
// takes microseconds. Whatever the kind, the answer is a list of checks, one for each way the joint can fail:
//   { id, label, demand, capacity, unit ('N' | 'MPa'), n (capacity over demand), required, basis (what is compared) }
// required is the design's safety factor for a check on the applied loads, and 1 for a check the bolt's own preload
// drives (the tightening's scatter is already in it). The check with the least n / required governs.
import { designErrors } from '../../lib/joint/design.js';
import { solveBolt } from './bolt.js';
import { solvePin } from './pin.js';

function fail(message) { const e = new Error(message); e.expose = true; return e; }

// design: lib/joint/design. Returns the kind's own result (see each solver) with
//   checks (each with margin = n / required and ok), governing (the check that governs), ok (every check meets its
//   factor), flags (cautions about this design), unchecked (what the model leaves out).
export function solveJoint(design) {
  const errors = designErrors(design);
  if (errors.length) throw fail(errors.join(' '));
  const r = design.kind === 'bolt' ? solveBolt(design) : solvePin(design);
  for (const c of r.checks) { c.margin = c.n / c.required; c.ok = c.margin >= 1; }
  const governing = r.checks.reduce((a, c) => (c.margin < a.margin ? c : a));
  return { ...r, governing, ok: r.checks.every((c) => c.ok) };
}
