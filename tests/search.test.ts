import { describe, expect, test } from "bun:test";
import { diffSheetContents } from "../src/core/diffSheet";
import { GENERAL_FORMAT, resolveFormat } from "../src/core/format";
import { cellText, GridBuilder, packRows } from "../src/core/pack";
import { searchGrid } from "../src/core/searchGrid";
import { DEFAULT_OPTIONS } from "../src/core/types";
import { searchStops, stopAt } from "../src/ui/sheetSearch";
import { fx, type Literal, packSheet, sheet } from "./helpers";

const find = (rows: Literal[][], query: string, more: { hidden?: number[]; formulas?: boolean } = {}) => {
  const { grid } = packSheet(sheet("S", rows));
  return [...searchGrid(grid, { query, hidden: more.hidden ?? [], formulas: more.formulas ?? false })];
};

describe("searchGrid", () => {
  test("matches part of a cell in any letter case", () => {
    expect(find([["Ada", "Grace"], [null, "adamant"]], "ADA")).toEqual([0, 2]);
  });

  test("does not match across neighbouring cells", () => {
    expect(find([["ab", "cd", "bc"]], "bc")).toEqual([2]);
    expect(find([["aa", "aab"]], "aab")).toEqual([1]);
  });

  test("treats regular expression characters as text", () => {
    expect(find([["a.b", "axb", "(1+2)*[3]"]], "a.b")).toEqual([0]);
    expect(find([["a.b", "(1+2)*[3]"]], "(1+2)*[3]")).toEqual([1]);
  });

  test("skips hidden columns", () => {
    expect(find([["x", "x"], ["x"]], "x", { hidden: [0] })).toEqual([1]);
  });

  test("matches formulas only when they are shown", () => {
    expect(find([[fx("SUM(A1:A9)", 5)]], "sum")).toEqual([]);
    expect(find([[fx("SUM(A1:A9)", 5)]], "sum", { formulas: true })).toEqual([0]);
  });

  /** The per-format shortcut must never skip a cell whose shown text contains the query. */
  test("finds every substring of the shown text of formatted cells", () => {
    const codes = ["#,##0.00", "0.00", "0", "#,##0", "0.000", '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)', "0.0%", "0.00E+00", "# ?/?", "[$€-407] #,##0", "yyyy-mm-dd", "dddd, mmmm d, yyyy h:mm AM/PM", "[h]:mm:ss", '0" kg"', "@"];
    const custom = new Map(codes.map((code, i) => [200 + i, code]));
    const formats = codes.map((_, i) => resolveFormat(200 + i, custom));
    const builder = new GridBuilder([GENERAL_FORMAT, ...formats]);
    const values = [0, 1234.5, -9876.125, 45321.75, 1.005, 0.995, -0.004, 999.9995, 1234567.891];
    formats.forEach(({ isDate }, r) => {
      // Dates start at day 0, so the negative value applies to numbers only.
      values.forEach((v, c) => builder.add(r, c, isDate ? "dateSerial" : "n", String(isDate ? Math.abs(v) : v), r + 1, ""));
    });
    const grid = builder.finish(codes.length);
    const cellsByQuery = new Map<string, number[]>();
    for (let i = 0; i < grid.cols.length; i++) {
      const text = cellText(grid, i);
      for (let from = 0; from < text.length; from++) {
        const query = text.slice(from, from + 3);
        cellsByQuery.set(query, [...(cellsByQuery.get(query) ?? []), i]);
      }
    }
    for (const [query, cells] of cellsByQuery) {
      expect([...searchGrid(grid, { query, hidden: [], formulas: false })]).toEqual(expect.arrayContaining(cells));
    }
  });
});

describe("searchStops", () => {
  const a = sheet("S", [["ann", "x"], ["gone ann"], ["z", "z"]]);
  const b = sheet("S", [["ann", "ann"], ["z", "z"]]);
  const rows = packRows(diffSheetContents(a, b, DEFAULT_OPTIONS).rows);
  const [left, right] = [packSheet(a).grid, packSheet(b).grid];
  const search = { query: "ann", hidden: [], formulas: false };
  const hits = { original: searchGrid(left, search), modified: searchGrid(right, search) };

  test("lists matches row by row and counts a cell that matches on both sides once", () => {
    const visible = Int32Array.from({ length: rows.length }, (_, k) => k);
    expect([...searchStops(hits, rows, visible, left, right)].map(stopAt)).toEqual([
      { visibleRow: 0, col: 0 },
      { visibleRow: 0, col: 1 },
      { visibleRow: 1, col: 0 },
    ]);
  });

  test("leaves out rows that the filter hides", () => {
    expect([...searchStops(hits, rows, Int32Array.of(1), left, right)].map(stopAt)).toEqual([{ visibleRow: 0, col: 0 }]);
  });
});
