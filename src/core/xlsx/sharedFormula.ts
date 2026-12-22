import { utils } from "xlsx";

/** A cell reference such as "$B12", not part of a longer name or a function call. */
const CELL_REF = /(^|[^._A-Z0-9])(\$?)([A-Z]{1,2}|[A-W][A-Z]{2}|X[A-E][A-Z]|XF[A-D])(\$?)([1-9]\d{0,6})(?![_.(A-Za-z0-9])/g;

/** A shared formula and the cell that defines it. */
export interface SharedFormula {
  formula: string;
  row: number;
  col: number;
}

/** A cell that uses a shared formula which its own text does not define. */
export interface SharedFormulaUse {
  id: string;
  row: number;
  col: number;
}

/** The formula as a cell at (row, col) shows it. */
export type FormulaAt = (row: number, col: number) => string;

interface Reference {
  /** Text between the previous reference and this one. */
  before: string;
  /** With "$" when the column does not move. */
  colText: string;
  /** -1 when the column does not move. */
  col: number;
  rowText: string;
  /** -1 when the row does not move. */
  row: number;
}

/** Finds the references once, because one formula can serve every row of a sheet. */
export function movableFormula({ formula, row: ownRow, col: ownCol }: SharedFormula): FormulaAt {
  const references: Reference[] = [];
  let end = 0;
  for (const match of formula.matchAll(CELL_REF)) {
    const [text, before, absCol, col, absRow, row] = match as unknown as [string, string, string, string, string, string];
    references.push({
      before: formula.slice(end, match.index) + before,
      colText: absCol + col,
      col: absCol ? -1 : utils.decode_col(col),
      rowText: absRow + row,
      row: absRow ? -1 : Number(row),
    });
    end = match.index + text.length;
  }
  const rest = formula.slice(end);
  return (row, col) => {
    const rows = row - ownRow;
    const cols = col - ownCol;
    let out = "";
    for (const ref of references) {
      out += ref.before;
      out += ref.col < 0 || cols === 0 ? ref.colText : utils.encode_col(ref.col + cols);
      out += ref.row < 0 ? ref.rowText : String(ref.row + rows);
    }
    return out + rest;
  };
}

/** The shared formulas of a worksheet part, or of one block of it, by id. */
export class SharedFormulas {
  readonly defined = new Map<string, SharedFormula>();
  /** Cells whose formula is not defined before them in this text. */
  readonly unresolved: SharedFormulaUse[] = [];
  private readonly movable = new Map<string, FormulaAt>();

  define(id: string, formula: SharedFormula): void {
    this.defined.set(id, formula);
    this.movable.set(id, movableFormula(formula));
  }

  /** Undefined when no cell so far defines the id. */
  at(id: string, row: number, col: number): string | undefined {
    return this.movable.get(id)?.(row, col);
  }
}
