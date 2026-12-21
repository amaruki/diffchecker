import { utils } from "xlsx";

/** A cell reference such as "$B12", not part of a longer name or a function call. */
const CELL_REF = /(^|[^._A-Z0-9])(\$?)([A-Z]{1,2}|[A-W][A-Z]{2}|X[A-E][A-Z]|XF[A-D])(\$?)([1-9]\d{0,6})(?![_.(A-Za-z0-9])/g;

/** The formula of a cell `rows` below and `cols` right of the cell that defines the shared formula. */
export function shiftFormula(formula: string, rows: number, cols: number): string {
  return formula.replace(CELL_REF, (_, before: string, absCol: string, col: string, absRow: string, row: string) => {
    const shiftedCol = absCol ? col : utils.encode_col(utils.decode_col(col) + cols);
    const shiftedRow = absRow ? row : String(Number(row) + rows);
    return `${before}${absCol}${shiftedCol}${absRow}${shiftedRow}`;
  });
}
