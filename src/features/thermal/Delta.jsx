// A change, in the sensitivity table and the fin types: signed, green when it is for the better and red for the worse
// (better: the sign that is, -1 when less is better, as for a temperature, a pressure drop or mass), or a muted 0 when
// it doesn't move. The sign says it too, for whoever can't tell the two colors apart.
export const Delta = ({ text, v, better = -1 }) => (/^[+−]/.test(text)
  ? <span className={Math.sign(v) === better ? 'delta delta--better' : 'delta delta--worse'}>{text}</span>
  : <span className="sensitivity__zero">{text}</span>);
