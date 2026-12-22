import { diffSheetContents as sheetSteps, type LeftOut, type SheetContentDiff } from "../src/core/diffSheet";
import { diffWorkbooks as workbookSteps } from "../src/core/diffWorkbook";
import { GridBuilder, type PackedSheet, type PackedWorkbook } from "../src/core/pack";
import type { Steps } from "../src/core/steps";
import type { CellType, DiffOptions, WorkbookDiff } from "../src/core/types";

/** A cell as tests write it. A formula has no leading "=". */
export interface Cell {
  type: CellType;
  value: string | number | boolean;
  formula?: string;
}

/** Sparse, by 0-based column. */
export type Row = Array<Cell | undefined>;

export interface SheetData {
  name: string;
  rows: Row[];
  merges: string[];
}

export interface WorkbookData {
  fileName: string;
  sheets: SheetData[];
}

export type Literal = string | number | boolean | null | Cell;

/** A formula cell with its cached value. */
export function fx(formula: string, value: number): Cell {
  return { type: "n", value, formula };
}

function toCell(v: Literal): Cell | undefined {
  if (v === null) return undefined;
  if (typeof v === "string") return { type: "s", value: v };
  if (typeof v === "number") return { type: "n", value: v };
  if (typeof v === "boolean") return { type: "b", value: v };
  return v;
}

/** Build a SheetData from an array of arrays; null leaves a hole. */
export function sheet(name: string, aoa: Literal[][], merges: string[] = []): SheetData {
  const rows: Row[] = aoa.map((r) => {
    const row: Row = [];
    r.forEach((v, c) => {
      const cell = toCell(v);
      if (cell) row[c] = cell;
    });
    return row;
  });
  return { name, rows, merges: [...merges].sort() };
}

export function book(...sheets: SheetData[]): WorkbookData {
  return { fileName: "test.xlsx", sheets };
}

export function packSheet(s: SheetData): PackedSheet {
  const grid = new GridBuilder();
  s.rows.forEach((row, r) => {
    // Object.keys skips the holes of a wide sparse row.
    for (const c of Object.keys(row).map(Number)) {
      const cell = row[c]!;
      grid.add(r, c, cell.type === "d" ? "dateIso" : cell.type, String(cell.value), 0, cell.formula ?? "");
    }
  });
  return { name: s.name, merges: s.merges, grid: grid.finish(s.rows.length) };
}

export function packWorkbook(wb: WorkbookData): PackedWorkbook {
  return { fileName: wb.fileName, sheets: wb.sheets.map(packSheet) };
}

export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export function diffSheetContents(a: SheetData, b: SheetData, options: DiffOptions, leftOut?: LeftOut): SheetContentDiff {
  return finish(sheetSteps(packSheet(a), packSheet(b), options, leftOut));
}

export function diffWorkbooks(a: WorkbookData, b: WorkbookData, options: DiffOptions): WorkbookDiff {
  return finish(workbookSteps(packWorkbook(a), packWorkbook(b), options));
}

/** Deep copy so a test can mutate the "modified" side freely. */
export function clone<T>(x: T): T {
  return structuredClone(x);
}

export const PEOPLE: Literal[][] = [
  ["ID", "Name", "City"],
  [1, "Ada", "London"],
  [2, "Grace", "New York"],
  [3, "Alan", "Wilmslow"],
  [4, "Edsger", "Austin"],
];
