// The hand calculation, as every page shows one: a tile that says what is given (each symbol's value, in one
// consistent set of units) and then works each quantity on a line of its own: its name, its symbol, the formula, the
// formula with the numbers in it, and the result. The lines share their columns, so the symbols, the formulas, the
// numbers, the results and the equals signs between them each line up down the tile.
// Set as mathematics in MathML (components/ui/math has the pieces a formula is built from).
//   title, hint   the tile's
//   units         the consistent units, as words: "N, mm, MPa"
//   given         [[the symbol as it is written, its value with its unit]]
//   lines         [{ name, lhs, formula, value }]: formula is written against s (a symbol) and x (a product) and
//                 drawn twice (ui/math draw), with symbols and with values. A line with rhs in place of formula
//                 is a relation with no numbers to put in; one without value has no result. A falsy line is left out.
//   symbols       each symbol's MathML by its key; values: each symbol's number, in the consistent units
//   state         an empty calculation keeps the symbolic formulas and reserves their readouts with dashes
import { Bento, Tile } from '../layout/Bento.jsx';
import { Ph } from '../ui/display.jsx';
import { draw } from '../ui/math.jsx';

const Equals = ({ n }) => <math className={`calc__eq calc__eq--${n}`} display="inline"><mo>=</mo></math>;

export function HandCalc({ title, hint, units, given = [], lines, symbols, values, state }) {
  const empty = state === 'empty';
  return (
    <Bento>
      <Tile className="calc" title={title} unit={units ? `in ${units}` : undefined} hint={hint} state={state}>
        {given.length > 0 && <dl className="calc__given">
          {given.map(([symbol, text], i) => <div key={i}><dt>{symbol}</dt><dd>{text ?? <Ph />}</dd></div>)}
        </dl>}
        <div className="calc__lines" role="list" aria-label="Equations" tabIndex={0}>
          {lines.filter(Boolean).map((l, i) => (
            <div className="calc__line" role="listitem" key={`${i} ${l.name}`}>
              <span className="calc__name">{l.name}</span>
              <math className="calc__lhs" display="inline" displaystyle="true">{l.lhs}</math>
              <Equals n={1} />
              <math className="calc__math" display="inline" displaystyle="true">{l.formula ? draw(l.formula, symbols) : l.rhs}</math>
              {l.formula && <><Equals n={2} />{empty
                ? <span className="calc__numbers"><Ph /></span>
                : <math className="calc__numbers" display="inline" displaystyle="true">{draw(l.formula, symbols, values)}</math>}</>}
              {(l.value || (empty && l.formula)) && <><Equals n={3} /><span className="calc__value">{l.value ?? <Ph />}</span></>}
            </div>
          ))}
        </div>
      </Tile>
    </Bento>
  );
}
