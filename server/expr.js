// Arithmetic on named quantities, for the optimizer's cost and limits (server/optimize.js): "Rth", "Rth * mass",
// "fin.N * fin.t / base.W", "max(dp, 10) ^ 0.5". A hand-written parser to a tree of closures: numbers, names (a metric
// id or a setting path), + − * / ^, parentheses and a few functions. Nothing is ever handed to eval or Function, so
// an agent's text can only do arithmetic.
const bad = (message) => Object.assign(new Error(message), { expose: true });

const FUNCTIONS = { min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt, exp: Math.exp, log: Math.log, log10: Math.log10, pow: Math.pow };
const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*(?:\.\w+)*)|([-+*/^(),]))/y;

// text → { text, names (those it reads), value(lookup) }; lookup(name) gives each name's number.
export function compile(text) {
  if (typeof text !== 'string' || !text.trim()) throw bad('An expression is text, e.g. "Rth" or "Rth * mass".');
  if (text.length > 200) throw bad('An expression is at most 200 characters.');
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex, m = TOKEN.exec(text);
    if (!m) { if (!text.slice(at).trim()) break; throw bad(`Can't read "${text}" at "${text.slice(at).trim().slice(0, 12)}": numbers, names, + - * / ^, parentheses and ${Object.keys(FUNCTIONS).join(', ')}.`); }
    tokens.push(m[1] !== undefined ? { num: +m[1] } : m[2] !== undefined ? { name: m[2] } : { op: m[3] });
  }
  let i = 0;
  const names = new Set(), peek = () => tokens[i]?.op, eat = (op) => { if (peek() !== op) throw bad(`"${text}": expected ${op}.`); i++; };
  const sum = () => {
    let a = product();
    for (let op = peek(); op === '+' || op === '-'; op = peek()) { i++; const l = a, r = product(); a = op === '+' ? (g) => l(g) + r(g) : (g) => l(g) - r(g); }
    return a;
  };
  const product = () => {
    let a = unary();
    for (let op = peek(); op === '*' || op === '/'; op = peek()) { i++; const l = a, r = unary(); a = op === '*' ? (g) => l(g) * r(g) : (g) => l(g) / r(g); }
    return a;
  };
  const unary = () => {
    if (peek() === '-') { i++; const a = unary(); return (g) => -a(g); }
    if (peek() === '+') { i++; return unary(); }
    const a = atom();
    // right to left, and tighter than a leading minus on its left: -a^2 is -(a^2), a^-b is a^(-b)
    if (peek() === '^') { i++; const b = unary(); return (g) => a(g) ** b(g); }
    return a;
  };
  const atom = () => {
    const t = tokens[i++];
    if (!t) throw bad(`"${text}" ends early.`);
    if (t.num !== undefined) return () => t.num;
    if (t.op === '(') { const a = sum(); eat(')'); return a; }
    if (t.name === undefined) throw bad(`"${text}": ${t.op} is out of place.`);
    if (peek() === '(') {
      const fn = Object.hasOwn(FUNCTIONS, t.name) && FUNCTIONS[t.name];
      if (!fn) throw bad(`"${text}": no function ${t.name}; there are ${Object.keys(FUNCTIONS).join(', ')}.`);
      i++;
      const args = [sum()];
      while (peek() === ',') { i++; args.push(sum()); }
      eat(')');
      return (g) => fn(...args.map((a) => a(g)));
    }
    names.add(t.name);
    return (g) => g(t.name);
  };
  const root = sum();
  if (i < tokens.length) throw bad(`"${text}": ${tokens[i].op ?? tokens[i].name ?? tokens[i].num} is out of place.`);
  return { text: text.trim(), names: [...names], value: (lookup) => root(lookup) };
}
