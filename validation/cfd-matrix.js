// Tier 1 against Tier 2 over a small matrix of the channel case (docs/validation.md): airflow and fin count, base
// mesh (within 0.4% of the fine one on the default case). Needs Docker. `node validation/cfd-matrix.js`
import { runCfd, tier1 } from './cfd-channel.js';

const CASES = [{ N: 20, U: 1.5 }, { N: 20, U: 3 }, { N: 20, U: 6 }, { N: 12, U: 3 }, { N: 30, U: 3 }];
const rows = [];
for (const c of CASES) {
  const t = tier1(c), r = await runCfd('base', c, `matrix-N${c.N}-U${c.U}`);
  rows.push({ c, t, r });
}
console.log('\n| Fins | Approach (m/s) | Re_Dh | Regime (Tier 1) | Base rise, Tier 1 | Base rise, CFD | Tier 1 vs CFD | Δp, Tier 1 | Δp, CFD | Tier 1 vs CFD | CFD minutes |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const { c, t, r } of rows) {
  const a = t.Tbottom - t.Tin, b = r.Tbottom - t.Tin;
  console.log(`| ${c.N} | ${c.U} | ${t.Re.toFixed(0)} | ${t.regime} | ${a.toFixed(2)} | ${b.toFixed(2)} | ${((a / b - 1) * 100).toFixed(1)}% | ${t.dp.toFixed(2)} | ${r.dp.toFixed(2)} | ${((t.dp / r.dp - 1) * 100).toFixed(1)}% | ${r.minutes.toFixed(1)} |`);
}
