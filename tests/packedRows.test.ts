import { describe, expect, test } from "bun:test";
import { diffWorkbooks } from "../src/core/diffWorkbook";
import { IdTable } from "../src/core/idTable";
import { GENERAL_FORMAT } from "../src/core/format";
import { cellIndex, GridBuilder, readCell, type PackedGrid, type StoredType } from "../src/core/pack";
import { comparePackedRows } from "../src/core/packedRows";
import { DEFAULT_OPTIONS, type CompareMode, type DiffOptions } from "../src/core/types";
import { finish } from "./helpers";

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

/** The rules for one cell in their plainest form: equal cells give equal text, and null takes no part. */
function plainCell(grid: PackedGrid, row: number, col: number, opts: DiffOptions): { value: string; formula: string | null; compared: string } | null {
  const i = cellIndex(grid, row, col);
  if (i < 0) return null;
  const cell = readCell(grid, i);
  const fold = (text: string, toCase: (s: string) => string) => {
    const trimmed = opts.trimWhitespace ? text.trim() : text;
    return opts.ignoreCase ? toCase(trimmed) : trimmed;
  };
  const text = cell.type === "s" ? fold(cell.raw, (s) => s.toLowerCase()) : cell.type === "n" ? String(Number(Number(cell.raw).toPrecision(15))) : cell.raw;
  if (opts.ignoreEmpty && cell.type === "s" && text === "" && cell.formula === null) return null;
  const value = `${cell.type}:${text}`;
  const formula = cell.formula === null ? null : fold(cell.formula, (s) => s.toUpperCase());
  return { value, formula, compared: opts.compareMode === "formulas" && formula !== null ? `=${formula}` : value };
}

describe("comparePackedRows", () => {
  test("follows the plain cell rules under every option", () => {
    let changed = 0;
    for (let seed = 0; seed < 16; seed++) {
      const next = random(seed + 1000);
      const hidden = seed % 2 === 0 ? [] : [2];
      const original = { grid: randomGrid(next, false), rows: Int32Array.from({ length: 42 }, (_, r) => r).filter((r) => seed % 5 !== 0 || r % 7 !== 0) };
      const modified = { grid: randomGrid(next, seed % 3 === 0), rows: Int32Array.from({ length: 42 }, (_, r) => r) };
      for (const compareMode of ["values", "formulas"] satisfies CompareMode[]) {
        for (let flags = 0; flags < 8; flags++) {
          const opts: DiffOptions = {
            ...DEFAULT_OPTIONS,
            compareMode,
            keyColumn: seed % 4,
            ignoreEmpty: (flags & 1) !== 0,
            ignoreCase: (flags & 2) !== 0,
            trimWhitespace: (flags & 4) !== 0,
          };
          const comparison = finish(comparePackedRows(original, modified, opts, hidden));
          const plainRows = ({ grid, rows }: typeof original) =>
            Array.from(rows, (r) => [0, 1, 2, 3].map((c) => (hidden.includes(c) ? null : plainCell(grid, r, c, opts))));
          const a = plainRows(original);
          const b = plainRows(modified);

          const idOfText = new Map<string, number>();
          const plainIds = (rows: typeof a) => rows.map((row) => {
            const text = JSON.stringify(row.map((cell) => cell?.compared ?? null));
            if (!idOfText.has(text)) idOfText.set(text, idOfText.size);
            return idOfText.get(text)!;
          });
          expect([...comparison.originalIds]).toEqual(plainIds(a));
          expect([...comparison.modifiedIds]).toEqual(plainIds(b));

          for (const [side, list, rows] of [["original", original, a], ["modified", modified, b]] as const) {
            const oneSided = side === "original" ? comparison.removedCells : comparison.addedCells;
            const found = rows.map((_, r) => ({ hasCells: comparison.hasCells(side, r), key: comparison.keyOf(side, r), cols: oneSided(r).map(({ col }) => col) }));
            expect(found).toEqual(rows.map((row, r) => ({
              hasCells: row.some((cell) => cell !== null),
              key: plainCell(list.grid, list.rows[r]!, opts.keyColumn, opts)?.value ?? "",
              cols: row.flatMap((cell, col) => (cell ? [col] : [])),
            })));
          }
          const expected = a.map((row, r) =>
            row.flatMap((x, col) => {
              const y = b[r]![col]!;
              if (x === null && y === null) return [];
              if (x === null) return [{ col, status: "added" }];
              if (y === null) return [{ col, status: "removed" }];
              if (x.compared === y.compared) return [];
              return [{ col, status: "changed", kind: x.formula === y.formula ? "value" : x.value === y.value ? "formula" : "both" }];
            }),
          );
          expect(a.map((_, r) => comparison.changedCells(r, r)) as unknown[]).toEqual(expected);
          changed += expected.flat().length;
        }
      }
    }
    expect(changed).toBeGreaterThan(1000);
  });
});

test("a renamed sheet is found by its rows, and an unrelated one is not", () => {
  for (let seed = 0; seed < 10; seed++) {
    const next = random(seed + 5000);
    const kept = randomGrid(next, false);
    const other = new GridBuilder();
    for (let r = 0; r < 40; r++) other.add(r, 0, "s", `other ${r}`, 0, "");
    const book = (name: string, extra: string) => ({
      fileName: "t.xlsx",
      sheets: [{ name, merges: [], grid: kept }, ...(extra ? [{ name: extra, merges: [], grid: other.finish() }] : [])],
    });
    const diff = finish(diffWorkbooks(book("Old", ""), book("New", "Extra"), DEFAULT_OPTIONS));
    expect(diff.sheets.map(({ status, origName, modName }) => [status, origName, modName])).toEqual([["renamed", "Old", "New"], ["added", null, "Extra"]]);
  }
});

test("IdTable keeps items apart when every hash is equal", () => {
  const items = ["a", "b", "a", "c", "b"];
  const table = new IdTable(items.length, (x, y) => items[x] === items[y]);
  expect(items.map((_, i) => table.id(7, i))).toEqual([0, 1, 0, 2, 1]);
  expect(table.size).toBe(3);
});
