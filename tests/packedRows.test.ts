import { describe, expect, test } from "bun:test";
import { diffSheetContents } from "../src/core/diffSheet";
import { matchSheets } from "../src/core/diffWorkbook";
import { IdTable } from "../src/core/idTable";
import { GENERAL_FORMAT } from "../src/core/format";
import { GridBuilder, viewWorkbook, type PackedGrid, type StoredType } from "../src/core/pack";
import { DEFAULT_OPTIONS, type CompareMode, type DiffOptions, type RowMatching, type SheetData } from "../src/core/types";

/** Repeatable pseudo-random integers (mulberry32). */
function random(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** Values that are easy to confuse: float noise, one moment stored in two ways, empty text, equal text of other types. */
const VALUES: ReadonlyArray<readonly [StoredType, string]> = [
  ["n", "0.3"],
  ["n", "0.30000000000000004"],
  ["n", "0.30000000000000010"],
  ["n", "5"],
  ["n", "1e+21"],
  ["s", "5"],
  ["s", ""],
  ["s", "Text"],
  ["s", "  "],
  ["s", "text "],
  ["b", "true"],
  ["b", "false"],
  ["e", "#N/A"],
  ["dateSerial", "45352"],
  ["dateSerial", "45352.000000000001"],
  ["dateSerial", "43890"],
  ["dateIso", "2024-03-01T00:00:00.000Z"],
  ["dateIso", "not a date"],
];
const FORMULAS = ["", "", "", "A1+1", "a1+1", "A1+1 "];

function randomGrid(next: (below: number) => number, date1904: boolean): PackedGrid {
  const grid = new GridBuilder([GENERAL_FORMAT], date1904);
  for (let r = 0; r < 40; r++) {
    // Few distinct rows, so that many rows are equal, on both sides and within one.
    const row = random(next(12));
    for (let c = 0; c < 4; c++) {
      if (row(4) === 0) continue;
      const [type, raw] = VALUES[(row(VALUES.length) + (next(15) === 0 ? 1 : 0)) % VALUES.length]!;
      grid.add(r, c, type, raw, 0, FORMULAS[row(FORMULAS.length)]!);
    }
  }
  return grid.finish(42);
}

const asSheet = (grid: PackedGrid): SheetData => viewWorkbook({ fileName: "t.xlsx", sheets: [{ name: "S", merges: [], grid }] }).sheets[0]!;
/** The same rows without the grid, which makes the engine compare signatures. */
const withoutGrid = (s: SheetData): SheetData => ({ ...s, rows: { length: s.rows.length, at: (r) => s.rows.at(r) } });

describe("comparePackedRows", () => {
  test("finds the same renamed sheets as the signature comparison", () => {
    for (let seed = 0; seed < 40; seed++) {
      const next = random(seed + 5000);
      const grid = randomGrid(next, false);
      const named = (g: PackedGrid, name: string): SheetData => ({ ...asSheet(g), name });
      const a = [named(grid, "Old"), named(randomGrid(next, false), "Other")];
      const b = [named(randomGrid(next, false), "X"), named(seed % 2 === 0 ? grid : randomGrid(next, false), "New")];
      expect(matchSheets(a, b, DEFAULT_OPTIONS)).toEqual(matchSheets(a.map(withoutGrid), b.map(withoutGrid), DEFAULT_OPTIONS));
    }
  });

  test("gives the same result as the signature comparison under every option", () => {
    let changed = 0;
    for (let seed = 0; seed < 16; seed++) {
      const next = random(seed + 1000);
      const a = asSheet(randomGrid(next, false));
      const b = asSheet(randomGrid(next, seed % 3 === 0));
      for (const rowMatching of ["aligned", "index", "key"] satisfies RowMatching[]) {
        for (const compareMode of ["values", "formulas"] satisfies CompareMode[]) {
          for (let flags = 0; flags < 8; flags++) {
            const options: DiffOptions = {
              ...DEFAULT_OPTIONS,
              rowMatching,
              compareMode,
              keyColumn: 1,
              ignoreEmpty: (flags & 1) !== 0,
              ignoreCase: (flags & 2) !== 0,
              trimWhitespace: (flags & 4) !== 0,
            };
            const leftOut = {
              columns: seed % 2 === 0 ? [] : [2],
              originalRows: seed % 5 === 0 ? [0, 7, 8] : [],
              modifiedRows: seed % 7 === 0 ? [3, 41] : [],
            };
            const packed = diffSheetContents(a, b, options, leftOut);
            expect(packed).toEqual(diffSheetContents(withoutGrid(a), withoutGrid(b), options, leftOut));
            changed += packed.counts.changedCells;
          }
        }
      }
      expect(diffSheetContents(a, null, DEFAULT_OPTIONS)).toEqual(diffSheetContents(withoutGrid(a), null, DEFAULT_OPTIONS));
    }
    expect(changed).toBeGreaterThan(1000);
  });
});

test("IdTable keeps items apart when every hash is equal", () => {
  const items = ["a", "b", "a", "c", "b"];
  const table = new IdTable(items.length, (x, y) => items[x] === items[y]);
  expect(items.map((_, i) => table.id(7, i))).toEqual([0, 1, 0, 2, 1]);
  expect(table.size).toBe(3);
});
