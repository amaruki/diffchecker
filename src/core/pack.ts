/**
 * Compact, transferable encodings of parsed sheets and diff results.
 *
 * Why: structuredClone of 600k cell objects (50k rows × 12 cols) costs ~2 s in V8,
 * and half of that lands on the main thread. These encodings use typed arrays
 * (transferred, zero-copy) plus one concatenated string per field, so the
 * main thread receives a 50k-row sheet in milliseconds.
 *
 * Layout is CSR (compressed sparse row): cells of row r occupy indexes
 * rowPtr[r] .. rowPtr[r+1]-1, sorted by column.
 */
import { displayDate, displayNumber, displayText, GENERAL_FORMAT, msToSerial, serialToMs, type CellFormat } from "./format";
import type { AlignedRow, Cell, CellStatus, CellType, ChangeKind, Row, RowSource, RowStatus, SheetDiff, WorkbookData, WorkbookDiff } from "./types";

/* ------------------------------------------------------------------- grids */

export interface PackedGrid {
  rowCount: number;
  colCount: number;
  rowPtr: Int32Array;
  cols: Int32Array;
  /** Index into STORED_TYPES. */
  types: Uint8Array;
  /** Index into `formats`. */
  formatIds: Uint16Array;
  /** Number formats of the workbook; display text is computed from them when a cell is read. */
  formats: readonly CellFormat[];
  date1904: boolean;
  /** End offset of each cell's raw value in `raw`; the start is the previous end (or 0). */
  rawEnd: Int32Array;
  raw: string;
  /** Empty slice = no formula. */
  formulaEnd: Int32Array;
  formula: string;
  /** Hash of each cell's exact value, when the parser already computed it. Valid only with the same seed. */
  valueHashes?: { seed: number; hashes: Int32Array };
}

export interface PackedSheet {
  name: string;
  merges: string[];
  grid: PackedGrid;
}

export interface PackedWorkbook {
  fileName: string;
  sheets: PackedSheet[];
}

/**
 * How a raw value is stored. Dates keep their source form, a day count (`dateSerial`) or
 * ISO 8601 text (`dateIso`), because converting either one loses precision.
 */
export type StoredType = "s" | "n" | "b" | "e" | "dateSerial" | "dateIso";
export const STORED_TYPES: readonly StoredType[] = ["s", "n", "b", "e", "dateSerial", "dateIso"];

export const TYPE_INDEX: Record<StoredType, number> = { s: 0, n: 1, b: 2, e: 3, dateSerial: 4, dateIso: 5 };

/** Strings joined at a time while building; keeps the number of live small strings low. */
const JOIN_BATCH = 16_384;

/** Append-only Int32Array that doubles its capacity when full. */
class Int32List {
  length = 0;
  private data = new Int32Array(1024);

  push(value: number): void {
    if (this.length === this.data.length) {
      const grown = new Int32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = value;
  }

  toArray(): Int32Array<ArrayBuffer> {
    return this.data.slice(0, this.length);
  }
}

/** One concatenated string plus the end offset of every slice. */
class TextColumn {
  readonly ends = new Int32List();
  private readonly joined: string[] = [];
  private batch: string[] = [];
  private length = 0;

  push(value: string): void {
    if (value !== "") {
      this.length += value.length;
      this.batch.push(value);
      if (this.batch.length === JOIN_BATCH) this.flush();
    }
    this.ends.push(this.length);
  }

  toString(): string {
    this.flush();
    return this.joined.join("");
  }

  private flush(): void {
    this.joined.push(this.batch.join(""));
    this.batch = [];
  }
}

/** Receives the cells of a sheet in ascending (row, col) order. `formula` is "" for a constant cell. */
export interface CellSink {
  add(row: number, col: number, type: StoredType, raw: string, formatId: number, formula: string): void;
  finish(): PackedGrid;
}

/** Builds a PackedGrid cell by cell, so a parser never holds an object per cell. */
export class GridBuilder implements CellSink {
  private readonly rowPtr = new Int32List();
  private readonly cols = new Int32List();
  private readonly types = new Int32List();
  private readonly formatIds = new Int32List();
  private readonly raw = new TextColumn();
  private readonly formula = new TextColumn();
  private colCount = 0;

  constructor(
    private readonly formats: readonly CellFormat[] = [GENERAL_FORMAT],
    private readonly date1904 = false,
  ) {}

  add(row: number, col: number, type: StoredType, raw: string, formatId: number, formula: string): void {
    while (this.rowPtr.length <= row) this.rowPtr.push(this.cols.length);
    this.cols.push(col);
    this.types.push(TYPE_INDEX[type]);
    this.formatIds.push(formatId);
    this.raw.push(raw);
    this.formula.push(formula);
    if (col >= this.colCount) this.colCount = col + 1;
  }

  /** `rowCount` keeps trailing empty rows; by default the grid ends at the last row with a cell. */
  finish(rowCount = this.rowPtr.length): PackedGrid {
    while (this.rowPtr.length <= rowCount) this.rowPtr.push(this.cols.length);
    return {
      rowCount,
      colCount: this.colCount,
      rowPtr: this.rowPtr.toArray(),
      cols: this.cols.toArray(),
      types: new Uint8Array(this.types.toArray()),
      formatIds: new Uint16Array(this.formatIds.toArray()),
      formats: this.formats,
      date1904: this.date1904,
      rawEnd: this.raw.ends.toArray(),
      raw: this.raw.toString(),
      formulaEnd: this.formula.ends.toArray(),
      formula: this.formula.toString(),
    };
  }
}

/** Joins grids of consecutive row ranges of one sheet. `firstRow` is the row of the sheet at row 0 of the grid. */
export function joinGrids(parts: ReadonlyArray<{ firstRow: number; grid: PackedGrid }>): PackedGrid {
  const grids = parts.map((p) => p.grid);
  const total = (lengthOf: (grid: PackedGrid) => number): number => grids.reduce((sum, grid) => sum + lengthOf(grid), 0);
  const cellCount = total((g) => g.cols.length);
  const rowCount = parts.reduce((max, { firstRow, grid }) => (grid.rowCount > 0 ? firstRow + grid.rowCount : max), 0);
  const seed = grids[0]!.valueHashes?.seed;
  const joined = {
    rowPtr: new Int32Array(rowCount + 1),
    cols: new Int32Array(cellCount),
    types: new Uint8Array(cellCount),
    formatIds: new Uint16Array(cellCount),
    rawEnd: new Int32Array(cellCount),
    formulaEnd: new Int32Array(cellCount),
    hashes: new Int32Array(cellCount),
  };
  let cells = 0;
  let rows = 0;
  let rawChars = 0;
  let formulaChars = 0;
  for (const { firstRow, grid } of parts) {
    joined.cols.set(grid.cols, cells);
    joined.types.set(grid.types, cells);
    joined.formatIds.set(grid.formatIds, cells);
    if (grid.valueHashes) joined.hashes.set(grid.valueHashes.hashes, cells);
    for (let i = 0; i < grid.cols.length; i++) {
      joined.rawEnd[cells + i] = grid.rawEnd[i]! + rawChars;
      joined.formulaEnd[cells + i] = grid.formulaEnd[i]! + formulaChars;
    }
    if (grid.rowCount > 0) {
      while (rows < firstRow) joined.rowPtr[rows++] = cells;
      for (let r = 0; r < grid.rowCount; r++) joined.rowPtr[rows++] = grid.rowPtr[r]! + cells;
    }
    cells += grid.cols.length;
    rawChars += grid.raw.length;
    formulaChars += grid.formula.length;
  }
  joined.rowPtr[rowCount] = cells;
  const { hashes, ...arrays } = joined;
  const { formats, date1904 } = grids[0]!;
  return {
    ...arrays,
    rowCount,
    colCount: grids.reduce((max, g) => Math.max(max, g.colCount), 0),
    formats,
    date1904,
    raw: grids.map((g) => g.raw).join(""),
    formula: grids.map((g) => g.formula).join(""),
    ...(seed !== undefined && grids.every((g) => g.valueHashes?.seed === seed) && { valueHashes: { seed, hashes } }),
  };
}

/** The grid with other formulas in some cells, by cell index. */
export function withFormulas(grid: PackedGrid, formulas: ReadonlyMap<number, string>): PackedGrid {
  const column = new TextColumn();
  for (let i = 0; i < grid.cols.length; i++) column.push(formulas.get(i) ?? cellFormula(grid, i) ?? "");
  return { ...grid, formulaEnd: column.ends.toArray(), formula: column.toString() };
}

function decodeCell(grid: PackedGrid, i: number): Cell {
  const { type, raw } = readRaw(grid, i);
  const value = type === "n" ? Number(raw) : type === "b" ? raw === "true" : raw;
  const formula = cellFormula(grid, i);
  return formula === null ? { type, value } : { type, value, formula };
}

/** Rows of a packed grid as the diff engine reads them. Each access decodes one row, which the caller drops after use. */
function packedRows(grid: PackedGrid): RowSource {
  return {
    length: grid.rowCount,
    grid,
    at(r) {
      if (r < 0 || r >= grid.rowCount) return undefined;
      const row: Row = [];
      for (let i = grid.rowPtr[r]!; i < grid.rowPtr[r + 1]!; i++) row[grid.cols[i]!] = decodeCell(grid, i);
      return row;
    },
  };
}

/** One cell of a row source. Decodes only that cell when the rows are packed. */
export function cellAt(rows: RowSource, row: number, col: number): Cell | undefined {
  if (!rows.grid) return rows.at(row)?.[col];
  const i = cellIndex(rows.grid, row, col);
  return i < 0 ? undefined : decodeCell(rows.grid, i);
}

/** A packed workbook in the shape the diff engine reads. Shares the packed data. */
export function viewWorkbook(wb: PackedWorkbook): WorkbookData {
  return {
    fileName: wb.fileName,
    sheets: wb.sheets.map(({ name, merges, grid }) => ({ name, merges, colCount: grid.colCount, rows: packedRows(grid) })),
  };
}

/** A copy with its own typed arrays, for transfer to another thread while the source stays usable. */
export function copyWorkbook(wb: PackedWorkbook): PackedWorkbook {
  return {
    fileName: wb.fileName,
    // The hashes serve only the comparison, which keeps the source.
    sheets: wb.sheets.map(({ name, merges, grid: { valueHashes: _, ...grid } }) => ({
      name,
      merges,
      grid: {
        ...grid,
        rowPtr: grid.rowPtr.slice(),
        cols: grid.cols.slice(),
        types: grid.types.slice(),
        formatIds: grid.formatIds.slice(),
        rawEnd: grid.rawEnd.slice(),
        formulaEnd: grid.formulaEnd.slice(),
      },
    })),
  };
}

/** Index of the cell at (row, col), or -1. Binary search within the row. */
export function cellIndex(grid: PackedGrid, row: number, col: number): number {
  if (row < 0 || row >= grid.rowCount) return -1;
  let lo = grid.rowPtr[row]!;
  let hi = grid.rowPtr[row + 1]! - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = grid.cols[mid]!;
    if (c === col) return mid;
    if (c < col) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

const slice = (s: string, ends: Int32Array, i: number): string => s.slice(i === 0 ? 0 : ends[i - 1]!, ends[i]!);

export interface CellView {
  type: CellType;
  text: string;
  raw: string;
  formula: string | null;
}

export const CELL_TYPE: Record<StoredType, CellType> = { s: "s", n: "n", b: "b", e: "e", dateSerial: "d", dateIso: "d" };

function readRaw(grid: PackedGrid, i: number): { type: CellType; raw: string } {
  const stored = STORED_TYPES[grid.types[i]!]!;
  const raw = slice(grid.raw, grid.rawEnd, i);
  return { type: CELL_TYPE[stored], raw: stored === "dateSerial" ? new Date(serialToMs(Number(raw), grid.date1904)).toISOString() : raw };
}

export function cellType(grid: PackedGrid, i: number): CellType {
  return CELL_TYPE[STORED_TYPES[grid.types[i]!]!];
}

/** Raw value as the comparison and the cell details show it: a date is ISO 8601 text, however it is stored. */
export function rawValue(grid: PackedGrid, i: number): string {
  return readRaw(grid, i).raw;
}

export function readCell(grid: PackedGrid, i: number): CellView {
  return { ...readRaw(grid, i), text: cellText(grid, i), formula: cellFormula(grid, i) };
}

export function cellRaw(grid: PackedGrid, i: number): string {
  return slice(grid.raw, grid.rawEnd, i);
}

export function isDateSerial(grid: PackedGrid, i: number): boolean {
  return STORED_TYPES[grid.types[i]!] === "dateSerial";
}

/** Numbers and dates, which spreadsheet programs align to the right of a cell. */
export function isNumeric(grid: PackedGrid, i: number): boolean {
  const type = cellType(grid, i);
  return type === "n" || type === "d";
}

/** True when a number format can make the display text differ from the raw value. */
export function hasFormattedText(grid: PackedGrid, i: number): boolean {
  const type = STORED_TYPES[grid.types[i]!]!;
  if (type === "e") return false;
  if (type === "dateSerial" || type === "dateIso") return true;
  const format = grid.formats[grid.formatIds[i]!] ?? GENERAL_FORMAT;
  return type === "n" ? format.code !== GENERAL_FORMAT.code : format.affectsText;
}

/** Text as Excel would display it, with the number format applied. */
export function cellText(grid: PackedGrid, i: number): string {
  const raw = slice(grid.raw, grid.rawEnd, i);
  const format = grid.formats[grid.formatIds[i]!] ?? GENERAL_FORMAT;
  switch (STORED_TYPES[grid.types[i]!]!) {
    case "s":
      return displayText(raw, format);
    case "n":
      return displayNumber(Number(raw), format, grid.date1904);
    case "b":
      return displayText(raw === "true" ? "TRUE" : "FALSE", format);
    case "e":
      return raw;
    case "dateSerial":
      return displayDate(Number(raw), format, grid.date1904);
    case "dateIso": {
      const ms = Date.parse(raw);
      return Number.isNaN(ms) ? raw : displayDate(msToSerial(ms, grid.date1904), format, grid.date1904);
    }
  }
}

export function cellFormula(grid: PackedGrid, i: number): string | null {
  const f = slice(grid.formula, grid.formulaEnd, i);
  return f === "" ? null : f;
}

/* ------------------------------------------------------------- diff result */

export const ROW_STATUS: readonly RowStatus[] = ["same", "added", "removed", "changed"];

/** 0 = no difference. Codes 3..5 are "changed" with the change kind. */
export const CellCode = {
  None: 0,
  Added: 1,
  Removed: 2,
  ChangedValue: 3,
  ChangedFormula: 4,
  ChangedBoth: 5,
} as const;
export type CellCode = (typeof CellCode)[keyof typeof CellCode];

function encodeCell(status: CellStatus, kind: ChangeKind | undefined): CellCode {
  if (status === "added") return CellCode.Added;
  if (status === "removed") return CellCode.Removed;
  if (kind === "formula") return CellCode.ChangedFormula;
  if (kind === "both") return CellCode.ChangedBoth;
  return CellCode.ChangedValue;
}

export interface PackedRows {
  length: number;
  orig: Int32Array;
  mod: Int32Array;
  /** Index into ROW_STATUS. */
  status: Uint8Array;
  cellPtr: Int32Array;
  cellCol: Int32Array;
  cellCode: Uint8Array;
}

export type PackedSheetDiff = Omit<SheetDiff, "rows"> & { rows: PackedRows };
export type PackedWorkbookDiff = Omit<WorkbookDiff, "sheets"> & { sheets: PackedSheetDiff[] };

export function packRows(rows: AlignedRow[]): PackedRows {
  let nCells = 0;
  for (const r of rows) nCells += r.cells?.length ?? 0;
  const out: PackedRows = {
    length: rows.length,
    orig: new Int32Array(rows.length),
    mod: new Int32Array(rows.length),
    status: new Uint8Array(rows.length),
    cellPtr: new Int32Array(rows.length + 1),
    cellCol: new Int32Array(nCells),
    cellCode: new Uint8Array(nCells),
  };
  let k = 0;
  rows.forEach((r, i) => {
    out.orig[i] = r.orig;
    out.mod[i] = r.mod;
    out.status[i] = ROW_STATUS.indexOf(r.status);
    out.cellPtr[i] = k;
    for (const c of r.cells ?? []) {
      out.cellCol[k] = c.col;
      out.cellCode[k] = encodeCell(c.status, c.kind);
      k++;
    }
  });
  out.cellPtr[rows.length] = k;
  return out;
}

export function packWorkbookDiff(diff: WorkbookDiff): PackedWorkbookDiff {
  return { ...diff, sheets: diff.sheets.map((s) => ({ ...s, rows: packRows(s.rows) })) };
}

/** Difference code of the cell at (aligned row, col). Rows hold few diff cells, so a scan is fine. */
export function cellCodeAt(rows: PackedRows, row: number, col: number): CellCode {
  const end = rows.cellPtr[row + 1]!;
  for (let k = rows.cellPtr[row]!; k < end; k++) {
    const c = rows.cellCol[k]!;
    if (c === col) return rows.cellCode[k]! as CellCode;
    if (c > col) break;
  }
  return CellCode.None;
}

/* ---------------------------------------------------------------- transfer */

export function gridTransferables({ rowPtr, cols, types, formatIds, rawEnd, formulaEnd, valueHashes }: PackedGrid): ArrayBuffer[] {
  const arrays = [rowPtr, cols, types, formatIds, rawEnd, formulaEnd, ...(valueHashes ? [valueHashes.hashes] : [])];
  return arrays.map((a) => a.buffer as ArrayBuffer);
}

export function workbookTransferables(wb: PackedWorkbook): ArrayBuffer[] {
  return wb.sheets.flatMap((s) => gridTransferables(s.grid));
}

export function diffTransferables(diff: PackedWorkbookDiff): ArrayBuffer[] {
  return diff.sheets.flatMap((s) =>
    [s.rows.orig, s.rows.mod, s.rows.status, s.rows.cellPtr, s.rows.cellCol, s.rows.cellCode].map(
      (a) => a.buffer as ArrayBuffer,
    ),
  );
}
