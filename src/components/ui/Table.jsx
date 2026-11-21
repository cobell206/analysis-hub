// The one table: .table (styles/components/table.css) in a wrap that scrolls sideways when the tile is too narrow.
// variant: one name or a list, each a .table--<name> style: readout (a label column, then numbers), numeric (every
// column right-aligned). wrap={false} leaves out the wrap (a table inside a panel of its own). Other props go on the
// <table>. reservedRows keeps space for that many rows in the wrap.
import { cx } from '../../lib/format.js';

export function Table({ variant, className, wrap = true, reservedRows, children, ...rest }) {
  const variants = [].concat(variant || []).map((v) => `table--${v}`);
  const table = <table className={cx('table', ...variants, className)} {...rest}>{children}</table>;
  return wrap ? <div className="table-wrap" style={reservedRows === undefined ? undefined : { '--rows': reservedRows }}>{table}</div> : table;
}
