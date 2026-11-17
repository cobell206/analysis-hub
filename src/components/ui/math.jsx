// A hand calculation set as mathematics (MathML, which browsers draw themselves): the pieces a formula is built from,
// a formula drawn with its symbols and again with their numbers, and one line of the calculation (its name, the
// formula, the formula with the numbers in it, the result). The look is the .calc styles the Beam page's own hand
// calculation uses.
import { createElement as h } from 'react';

// a row, an identifier (with a subscript), a number, an operator, a fraction, a power, a root, parentheses
export const row = (...c) => h('mrow', null, ...c);
export const mi = (s) => h('mi', null, s);
export const mn = (s) => h('mn', null, String(s));
export const mo = (s) => h('mo', null, s);
export const sub = (a, b) => h('msub', null, mi(a), h('mtext', null, b));
export const frac = (a, b) => h('mfrac', null, a, b);
export const pow = (a, n) => h('msup', null, a, typeof n === 'object' ? n : mn(n));
export const sqrt = (a) => h('msqrt', null, a);
export const par = (...c) => row(mo('('), ...c, mo(')'));

// a number as a hand calculation writes it: four figures, thousands apart, a power of ten past a million
const group = (t) => t.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const plain = (v) => { const [whole, part] = String(+v.toPrecision(4)).split('.'); return part ? `${group(whole)}.${part}` : group(whole); };
const sci = (v) => { const e = Math.floor(Math.log10(Math.abs(v))); return [String(+(v / 10 ** e).toPrecision(3)), e]; };
const big = (v) => v !== 0 && (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3);
const SUPER = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export const numberMath = (v) => { if (!big(v)) return mn(plain(v)); const [m, e] = sci(v); return row(mn(m), mo('×'), pow(mn(10), mn(e < 0 ? `−${-e}` : e))); };
export const numberText = (v) => { if (!big(v)) return plain(v); const [m, e] = sci(v); return `${m} × 10${[...String(e)].map((ch) => SUPER[ch]).join('')}`; };

// A formula is written once, against s (a symbol) and x (a product), and drawn twice: with the symbols themselves
// (symbols: each one's MathML by its key) and their product as letters side by side, then with each symbol's number
// (values) and a × between the factors.
export const draw = (formula, symbols, values) => formula(values
  ? { s: (k) => numberMath(values[k]), x: (...f) => row(...f.flatMap((e, i) => (i ? [mo('×'), e] : [e]))) }
  : { s: (k) => symbols[k], x: (...f) => row(...f) });

// One quantity on one line: its name, its formula, the formula with the numbers in it, and the result.
export const CalcLine = ({ name, lhs, formula, symbols, values, value }) => (
  <div className="calc__line">
    <span className="calc__name">{name}</span>
    <div className="calc__work">
      <math className="calc__math" display="inline" displaystyle="true">{row(lhs, mo('='), draw(formula, symbols))}</math>
      <math className="calc__numbers" display="inline" displaystyle="true">{row(mo('='), draw(formula, symbols, values))}</math>
      {value && <span className="calc__value">{value}</span>}
    </div>
  </div>
);
