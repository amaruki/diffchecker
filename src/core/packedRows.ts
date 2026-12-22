import { cellDiff, changeKind } from "./cellDiff";
import { addTextToHash, addToHash, HASH_SEED, IdTable, isSameText } from "./idTable";
import { canonicalNumber, normalizeFormula, normalizeText, type TextFolding } from "./normalize";
import { cellFormula, cellIndex, cellRaw, cellType, rawValue, type PackedGrid } from "./pack";
import type { Steps } from "./steps";
import type { CellDiff, DiffOptions, WorkbookSide } from "./types";
import { hashCells } from "./valueHash";

/**
 * Compares rows in the packed grids themselves, without a string per row. The rules for cells are
 * here and in normalize.ts. valueHash.ts must give equal values equal hashes under these rules.
 */

/** How the rows of one sheet pair compare under the active options. A row is a position in GridRows. */
export interface RowComparison {
  /** Per row, a number that equal rows of either side share. */
  originalIds: Int32Array;
  modifiedIds: Int32Array;
  /** False when no cell of the row takes part in the comparison. */
  hasCells(side: WorkbookSide, row: number): boolean;
  /** Value of the key column, for matching rows by key; "" without one. A hidden key column still counts. */
  keyOf(side: WorkbookSide, row: number): string;
  /** Every compared cell of a row that exists on one side only. */
  addedCells(modifiedRow: number): CellDiff[];
  removedCells(originalRow: number): CellDiff[];
  /** The cells that differ between two paired rows, by ascending column. */
  changedCells(originalRow: number, modifiedRow: number): CellDiff[];
}

/** The rows of a packed grid that take part in a comparison. */
export interface GridRows {
  grid: PackedGrid;
  /** Row of the grid at each position, ascending. */
  rows: Int32Array;
}

/** Differs from every type code in valueHash.ts. */
const FORMULA_CODE = 6;

const startOf = (ends: Int32Array, i: number): number => (i === 0 ? 0 : ends[i - 1]!);
const hasFormula = (grid: PackedGrid, i: number): boolean => startOf(grid.formulaEnd, i) !== grid.formulaEnd[i];

function isSameRaw(a: PackedGrid, i: number, b: PackedGrid, j: number): boolean {
  return isSameText(a.raw, startOf(a.rawEnd, i), a.rawEnd[i]!, b.raw, startOf(b.rawEnd, j), b.rawEnd[j]!);
}

/** Each takes a few milliseconds. */
const CELLS_PER_STEP = 65_536;
const ROWS_PER_STEP = 4096;

type HashesByGrid = ReadonlyMap<PackedGrid, Int32Array>;

/** Hashing every value is most of the work of a comparison, and most option changes do not affect it. */
const foldedHashes = new WeakMap<PackedGrid, { folding: string; hashes: Int32Array }>();

/** Per cell, a hash that equal values share. */
function* hashesOf(lists: readonly GridRows[], opts: TextFolding): Steps<HashesByGrid> {
  const byGrid = new Map<PackedGrid, Int32Array>();
  const folding = `${opts.ignoreCase}:${opts.trimWhitespace}`;
  for (const { grid } of lists) {
    const isParsed = !opts.ignoreCase && !opts.trimWhitespace && grid.valueHashes?.seed === HASH_SEED;
    const cached = foldedHashes.get(grid);
    let hashes = isParsed ? grid.valueHashes!.hashes : cached?.folding === folding ? cached.hashes : null;
    if (!hashes) {
      hashes = new Int32Array(grid.cols.length);
      for (let from = 0; from < hashes.length; from += CELLS_PER_STEP) {
        hashCells(grid, opts, HASH_SEED, hashes, from, Math.min(hashes.length, from + CELLS_PER_STEP));
        yield;
      }
      foldedHashes.set(grid, { folding, hashes });
    }
    byGrid.set(grid, hashes);
  }
  return byGrid;
}

/* -------------------------------------------------------------------- rules */

interface RowRules {
  /** The first cell at or after `i` that takes part in the comparison, or `end`. */
  nextCell(grid: PackedGrid, i: number, end: number): number;
  keyOf(grid: PackedGrid, row: number): string;
  /** `i` and `j` are cells of the same column. */
  isSameCell(a: PackedGrid, i: number, b: PackedGrid, j: number): boolean;
  isSameFormula(a: PackedGrid, i: number, b: PackedGrid, j: number): boolean;
  isSameValue(a: PackedGrid, i: number, b: PackedGrid, j: number): boolean;
  isSameRow(a: PackedGrid, rowA: number, b: PackedGrid, rowB: number): boolean;
  hashRow(grid: PackedGrid, row: number): number;
}

function rowRules(opts: DiffOptions, hiddenColumns: readonly number[], valueHashes: HashesByGrid): RowRules {
  const hidden = new Set(hiddenColumns);
  const comparesFormulas = (grid: PackedGrid): boolean => opts.compareMode === "formulas" && grid.formula !== "";
  const includesAll = hidden.size === 0 && !opts.ignoreEmpty;

  /** What decides whether two values of one type are equal. A date is the same moment however it is stored. */
  const valueText = (grid: PackedGrid, i: number): string => {
    switch (cellType(grid, i)) {
      case "s":
        return normalizeText(cellRaw(grid, i), opts);
      case "n":
        return canonicalNumber(Number(cellRaw(grid, i)));
      default:
        return rawValue(grid, i);
    }
  };
  const isEmptyText = (grid: PackedGrid, i: number): boolean => {
    if (cellType(grid, i) !== "s" || hasFormula(grid, i)) return false;
    return startOf(grid.rawEnd, i) === grid.rawEnd[i] || (opts.trimWhitespace && valueText(grid, i) === "");
  };
  const isLeftOut = (grid: PackedGrid, i: number): boolean => hidden.has(grid.cols[i]!) || (opts.ignoreEmpty && isEmptyText(grid, i));
  const nextCell = (grid: PackedGrid, i: number, end: number): number => {
    if (includesAll) return i;
    let at = i;
    while (at < end && isLeftOut(grid, at)) at++;
    return at;
  };

  const formulaText = (grid: PackedGrid, i: number): string | null => {
    const formula = cellFormula(grid, i);
    return formula === null ? null : normalizeFormula(formula, opts);
  };
  const isSameFormula = (a: PackedGrid, i: number, b: PackedGrid, j: number): boolean => {
    if (!hasFormula(a, i) && !hasFormula(b, j)) return true;
    return formulaText(a, i) === formulaText(b, j);
  };

  const isSameValue = (a: PackedGrid, i: number, b: PackedGrid, j: number): boolean => {
    // Equal values have equal hashes, so most different values end here.
    if (valueHashes.get(a)![i] !== valueHashes.get(b)![j]) return false;
    if (cellType(a, i) !== cellType(b, j)) return false;
    if (a.types[i] === b.types[j] && a.date1904 === b.date1904 && isSameRaw(a, i, b, j)) return true;
    return valueText(a, i) === valueText(b, j);
  };

  const isSameCell = (a: PackedGrid, i: number, b: PackedGrid, j: number): boolean => {
    const byFormula = (comparesFormulas(a) && hasFormula(a, i)) || (comparesFormulas(b) && hasFormula(b, j));
    return byFormula ? isSameFormula(a, i, b, j) : isSameValue(a, i, b, j);
  };

  /** True when both rows store the same cells. False when they differ or are only equal after normalization. */
  const isStoredAlike = (a: PackedGrid, rowA: number, b: PackedGrid, rowB: number): boolean => {
    const startA = a.rowPtr[rowA]!;
    const startB = b.rowPtr[rowB]!;
    const count = a.rowPtr[rowA + 1]! - startA;
    if (count !== b.rowPtr[rowB + 1]! - startB || a.date1904 !== b.date1904) return false;
    if (count === 0) return true;
    const rawA = startOf(a.rawEnd, startA);
    const rawB = startOf(b.rawEnd, startB);
    for (let c = 0; c < count; c++) {
      const i = startA + c;
      const j = startB + c;
      if (a.cols[i] !== b.cols[j] || a.types[i] !== b.types[j] || a.rawEnd[i]! - rawA !== b.rawEnd[j]! - rawB) return false;
    }
    // One comparison of the joined text is far faster than one per cell.
    return a.raw.slice(rawA, a.rawEnd[startA + count - 1]) === b.raw.slice(rawB, b.rawEnd[startB + count - 1]);
  };

  return {
    nextCell,
    keyOf(grid, row) {
      const i = cellIndex(grid, row, opts.keyColumn);
      return i < 0 || (opts.ignoreEmpty && isEmptyText(grid, i)) ? "" : `${cellType(grid, i)}:${valueText(grid, i)}`;
    },
    isSameCell,
    isSameFormula,
    isSameValue,
    isSameRow(a, rowA, b, rowB) {
      if (includesAll && !comparesFormulas(a) && !comparesFormulas(b) && isStoredAlike(a, rowA, b, rowB)) return true;
      const endA = a.rowPtr[rowA + 1]!;
      const endB = b.rowPtr[rowB + 1]!;
      let i = nextCell(a, a.rowPtr[rowA]!, endA);
      let j = nextCell(b, b.rowPtr[rowB]!, endB);
      while (i < endA && j < endB) {
        if (a.cols[i] !== b.cols[j] || !isSameCell(a, i, b, j)) return false;
        i = nextCell(a, i + 1, endA);
        j = nextCell(b, j + 1, endB);
      }
      return i === endA && j === endB;
    },
    hashRow(grid, row) {
      const { cols } = grid;
      const hashes = valueHashes.get(grid)!;
      const byFormula = comparesFormulas(grid);
      const end = grid.rowPtr[row + 1]!;
      let h = HASH_SEED;
      for (let i = nextCell(grid, grid.rowPtr[row]!, end); i < end; i = nextCell(grid, i + 1, end)) {
        const formula = byFormula ? formulaText(grid, i) : null;
        h = addToHash(h, cols[i]!);
        h = formula === null ? addToHash(h, hashes[i]!) : addTextToHash(addToHash(h, FORMULA_CODE), formula, 0, formula.length);
      }
      return h;
    },
  };
}

/** Per list of rows and position, a number that equal rows of every list share. */
function* idsOfRows(lists: readonly GridRows[], rules: RowRules): Steps<Int32Array[]> {
  const total = lists.reduce((sum, { rows }) => sum + rows.length, 0);
  // One numbering for the rows of all lists, in order.
  const listOf = new Uint32Array(total);
  const rowOf = new Int32Array(total);
  const table = new IdTable(total, (x, y) => rules.isSameRow(lists[listOf[x]!]!.grid, rowOf[x]!, lists[listOf[y]!]!.grid, rowOf[y]!));
  const result: Int32Array[] = [];
  let item = 0;
  for (const [list, { grid, rows }] of lists.entries()) {
    const ids = new Int32Array(rows.length);
    for (let from = 0; from < ids.length; from += ROWS_PER_STEP) {
      const to = Math.min(ids.length, from + ROWS_PER_STEP);
      for (let r = from; r < to; r++, item++) {
        listOf[item] = list;
        rowOf[item] = rows[r]!;
        ids[r] = table.id(rules.hashRow(grid, rows[r]!), item);
      }
      yield;
    }
    result.push(ids);
  }
  return result;
}

/** Per list, the ids of its rows that hold at least one compared cell. */
export function* filledRowIds(lists: readonly GridRows[], opts: DiffOptions): Steps<Array<Set<number>>> {
  const rules = rowRules(opts, [], yield* hashesOf(lists, opts));
  return (yield* idsOfRows(lists, rules)).map((ids, list) => {
    const { grid, rows } = lists[list]!;
    const filled = new Set<number>();
    for (let r = 0; r < ids.length; r++) {
      const end = grid.rowPtr[rows[r]! + 1]!;
      if (rules.nextCell(grid, grid.rowPtr[rows[r]!]!, end) < end) filled.add(ids[r]!);
    }
    return filled;
  });
}

const NO_ROWS = new Int32Array(0);

/** `hiddenColumns` take no part. Null is a sheet that does not exist, so it has no rows. */
export function* comparePackedRows(
  original: GridRows | null,
  modified: GridRows | null,
  opts: DiffOptions,
  hiddenColumns: readonly number[],
): Steps<RowComparison> {
  const present = [original, modified].filter((list) => list !== null);
  const rules = rowRules(opts, hiddenColumns, yield* hashesOf(present, opts));
  const { nextCell, isSameCell, isSameFormula, isSameValue } = rules;
  const ids = yield* idsOfRows(present, rules);

  const listOf = (side: WorkbookSide): GridRows => (side === "original" ? original : modified)!;
  const cellsOf = ({ grid, rows }: GridRows, position: number, status: "added" | "removed"): CellDiff[] => {
    const cells: CellDiff[] = [];
    const row = rows[position]!;
    const end = grid.rowPtr[row + 1]!;
    for (let i = nextCell(grid, grid.rowPtr[row]!, end); i < end; i = nextCell(grid, i + 1, end)) cells.push(cellDiff(grid.cols[i]!, status));
    return cells;
  };

  return {
    originalIds: original ? ids[0]! : NO_ROWS,
    modifiedIds: modified ? ids[ids.length - 1]! : NO_ROWS,
    keyOf(side, position) {
      const { grid, rows } = listOf(side);
      return rules.keyOf(grid, rows[position]!);
    },
    hasCells(side, position) {
      const { grid, rows } = listOf(side);
      const row = rows[position]!;
      const end = grid.rowPtr[row + 1]!;
      return nextCell(grid, grid.rowPtr[row]!, end) < end;
    },
    addedCells: (position) => cellsOf(modified!, position, "added"),
    removedCells: (position) => cellsOf(original!, position, "removed"),
    changedCells(positionA, positionB) {
      const a = original!.grid;
      const b = modified!.grid;
      const rowA = original!.rows[positionA]!;
      const rowB = modified!.rows[positionB]!;
      const cells: CellDiff[] = [];
      const endA = a.rowPtr[rowA + 1]!;
      const endB = b.rowPtr[rowB + 1]!;
      let i = nextCell(a, a.rowPtr[rowA]!, endA);
      let j = nextCell(b, b.rowPtr[rowB]!, endB);
      while (i < endA || j < endB) {
        const colA = i < endA ? a.cols[i]! : Infinity;
        const colB = j < endB ? b.cols[j]! : Infinity;
        if (colA < colB) cells.push(cellDiff(colA, "removed"));
        else if (colB < colA) cells.push(cellDiff(colB, "added"));
        else if (!isSameCell(a, i, b, j)) cells.push(cellDiff(colA, "changed", changeKind(!isSameFormula(a, i, b, j), !isSameValue(a, i, b, j))));
        if (colA <= colB) i = nextCell(a, i + 1, endA);
        if (colB <= colA) j = nextCell(b, j + 1, endB);
      }
      return cells;
    },
  };
}
