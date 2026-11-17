// The one ranking every catalog optimization comes back as, in the browser and on the server alike (the Beam page's
// best section and optimize_beam; the Fasteners page's design changes): each candidate solved and held to the design's
// criteria, split into those that meet them all and those that don't, each side in order. The order is the search's
// own (better in server/optimizer.js, Deb's rules): a candidate that meets its criteria by its cost, one that doesn't
// by how far it falls short. A catalog is ranked whole, not searched: each candidate solves in microseconds, so the
// best that passes is the best there is. An expensive problem (a heat sink) is searched instead: server/optimizer.js.
//   candidates  what to try (standard sections, single changes to a joint)
//   evaluate    (candidate) => its row, or null to leave it out (it can't be solved, or it changes nothing):
//               { fails: [the criteria it breaks], used: the most of any criterion's allowance it takes up (1 or under
//               passes, over 1 breaks one), … }
//   cost        (row) => a number, or a list of numbers compared in turn: the lowest first
// → { passing (the best first), failing (the nearest to passing first), leftOut (the candidates evaluate dropped) }
export function rank(candidates, evaluate, { cost }) {
  const rows = [], leftOut = [];
  for (const c of candidates) { const r = evaluate(c); if (r) rows.push(r); else leftOut.push(c); }
  return {
    passing: rows.filter((r) => !r.fails.length).sort(byCost(cost)),
    failing: rows.filter((r) => r.fails.length).sort((a, b) => a.used - b.used),
    leftOut,
  };
}

// a sort's comparison of two rows by cost, a number or a list of them in turn (two infinities the same tie)
export const byCost = (cost) => (a, b) => {
  const x = [].concat(cost(a)), y = [].concat(cost(b));
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
