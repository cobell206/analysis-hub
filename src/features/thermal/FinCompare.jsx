// Fin types side by side: each type at its own default sizes on this base, with this coolant, flow and heat load,
// solved steady on the coarse grid. A quick way to see which kind of fin suits the flow before tuning one. The type
// itself is picked in Settings, Heat sink.
import { Section, Tile } from '../../components/layout/Bento.jsx';
import { Status } from '../../components/ui/display.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { FIN_TYPES, FLUIDS } from '../../lib/thermal/design.js';
import { fmt } from '../../lib/format.js';
import { dpText, flowOut, flowUnit } from './format.js';
import { FinTypeIcon } from './FinTypeIcon.jsx';

export function FinCompare({ compare, stale, design }) {
  const liquid = FLUIDS[design.coolant.fluid].liquid, lim = design.limit;
  const best = compare?.length ? Math.min(...compare.filter((c) => c.ok).map((c) => c.Rth)) : null;
  return (
    <Section id="th-compare" className={stale ? 'is-stale' : undefined} title="Fin types" hint="Each type at its default sizes on this base, coolant and heat load, solved on the coarse grid. To switch, pick a type in Settings, Heat sink.">
      <Tile flush>
        <Table variant={['readout', 'numeric']} aria-label="Fin types compared">
          <thead><tr><th scope="col">Fin type</th><th scope="col">Hottest source</th><th scope="col">Thermal resistance</th><th scope="col">Pressure drop</th><th scope="col">Flow through</th><th scope="col">Mass</th></tr></thead>
          <tbody>
            {FIN_TYPES.map((ft) => {
              const c = compare?.find((x) => x.type === ft.value), cur = design.fin.type === ft.value;
              const state = c?.ok ? (c.Tpeak > lim ? 'crit' : lim - c.Tpeak < 5 ? 'warn' : 'good') : null;
              return (
                <tr key={ft.value} className={cur ? 'is-current' : undefined} aria-current={cur || undefined}>
                  <th scope="row"><span className="fin-compare__name"><FinTypeIcon type={ft.value} />{ft.label}{cur && <span className="fin-compare__tag">current</span>}</span></th>
                  <td>{c?.ok ? <><Status state={state} size="sm" label={state === 'crit' ? 'over the limit' : state === 'warn' ? 'near the limit' : 'within the limit'} /> {fmt(c.Tpeak, 1)} °C</> : c ? c.error : '…'}</td>
                  <td>{c?.ok ? <>{c.Rth === best && <span className="fin-compare__tag">lowest</span>}{fmt(c.Rth, 3)} K/W</> : '…'}</td>
                  <td>{c?.ok ? dpText(c.dp) : '…'}</td>
                  <td>{c?.ok ? `${fmt(flowOut(c.Qfins, liquid), liquid ? 2 : 1)} ${flowUnit(liquid)}` : '…'}</td>
                  <td>{c?.ok ? `${fmt(c.mass * 1000, 0)} g` : '…'}</td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Tile>
    </Section>
  );
}
