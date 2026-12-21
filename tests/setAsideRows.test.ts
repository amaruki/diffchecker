import { describe, expect, test } from "bun:test";
import { diffWorkbooks } from "../src/core/diffWorkbook";
import { packRows } from "../src/core/pack";
import { replaceSetAsideRows, setAsideRowsOf, swapSetAsideSides } from "../src/core/setAsideRows";
import { DEFAULT_OPTIONS, type DiffOptions, type RowMatching } from "../src/core/types";
import { NO_ROWS_SELECTED, selectRow } from "../src/ui/rowSelection";
import { book, type Literal, sheet } from "./helpers";

const without = (original: number[], modified: number[], more: Partial<DiffOptions> = {}): DiffOptions => ({
  ...DEFAULT_OPTIONS,
  ...more,
  setAsideRows: [
    { side: "original", sheet: "S", rows: original },
    { side: "modified", sheet: "S", rows: modified },
  ],
});
const compare = (a: Literal[][], b: Literal[][], options: DiffOptions, merges: [string[], string[]] = [[], []]) =>
  diffWorkbooks(book(sheet("S", a, merges[0])), book(sheet("S", b, merges[1])), options);

const WITH_EXTRA: Literal[][] = [["a", 1], ["extra", 9], ["b", 2], ["c", 3]];
const PLAIN: Literal[][] = [["a", 1], ["b", 2], ["c", 3]];

describe("comparison with rows set aside", () => {
  test("rows below an extra row match again when rows match by number", () => {
    expect(compare(WITH_EXTRA, PLAIN, { ...DEFAULT_OPTIONS, rowMatching: "index" }).totals).toMatchObject({ changedRows: 2, removedRows: 1 });
    const d = compare(WITH_EXTRA, PLAIN, without([1], [], { rowMatching: "index" }));
    expect(d.identical).toBe(true);
    expect(d.sheets[0]!.rows.map(({ orig, mod }) => [orig, mod])).toEqual([[0, 0], [2, 1], [3, 2]]);
  });

  test.each<RowMatching>(["aligned", "index", "key"])("rows leave both sides and keep their row numbers: %s", (rowMatching) => {
    const d = compare([["x", 0], ...PLAIN], [["y", 5], ["a", 1], ["b", 7], ["c", 3]], without([0], [0], { rowMatching }));
    expect(d.totals).toMatchObject({ addedRows: 0, removedRows: 0, changedRows: 1 });
    expect(d.sheets[0]!.rows.map(({ orig, mod }) => [orig, mod])).toEqual([[1, 1], [2, 2], [3, 3]]);
  });

  test("a merge is ignored only when it covers set-aside rows alone", () => {
    const d = compare(PLAIN, PLAIN, without([], [1]), [[], ["A2:B2", "A2:A3"]]);
    expect(d.sheets[0]!.mergesAdded).toEqual(["A2:A3"]);
  });

  test("a sheet can have every row set aside", () => {
    const d = compare(PLAIN, PLAIN, without([0, 1, 2], [0, 1, 2]));
    expect(d.sheets[0]!.rows).toEqual([]);
    expect(d.identical).toBe(true);
  });
});

describe("rows set aside per file and sheet", () => {
  test("replacing rows changes one side of one sheet", () => {
    const list = replaceSetAsideRows(replaceSetAsideRows([], "original", "S", [1]), "modified", "S", [4]);
    const next = replaceSetAsideRows(list, "original", "S", []);
    expect(setAsideRowsOf(next, "original", "S")).toEqual([]);
    expect(setAsideRowsOf(next, "modified", "S")).toEqual([4]);
  });

  test("rows follow their file when the files are swapped", () => {
    const swapped = swapSetAsideSides([{ side: "original", sheet: "Old", rows: [2] }]);
    expect(swapped).toEqual([{ side: "modified", sheet: "Old", rows: [2] }]);
  });
});

describe("selectRow", () => {
  // Aligned rows: 0 = both, 1 = original only, 2 = modified only, 3 and 4 = both.
  const rows = packRows(
    [[0, 0], [1, -1], [-1, 1], [2, 2], [3, 3]].map(([orig, mod]) => ({ orig: orig!, mod: mod!, status: "same" as const })),
  );
  const all = Int32Array.of(0, 1, 2, 3, 4);

  test("a second click on a row removes it", () => {
    const once = selectRow(NO_ROWS_SELECTED, rows, all, "original", 3, false);
    expect([...once.rows.original]).toEqual([2]);
    expect(selectRow(once, rows, all, "original", 3, false).rows.original.size).toBe(0);
  });

  test("a range takes the visible rows that exist on that side, in either direction", () => {
    const down = selectRow(selectRow(NO_ROWS_SELECTED, rows, all, "original", 0, false), rows, all, "original", 4, true);
    expect([...down.rows.original].sort()).toEqual([0, 1, 2, 3]);
    const up = selectRow(selectRow(NO_ROWS_SELECTED, rows, all, "modified", 4, false), rows, Int32Array.of(0, 2, 4), "modified", 0, true);
    expect([...up.rows.modified].sort()).toEqual([0, 1, 3]);
  });

  test("each side keeps its own rows, and an absent row cannot be selected", () => {
    const left = selectRow(NO_ROWS_SELECTED, rows, all, "original", 0, false);
    const both = selectRow(left, rows, all, "modified", 3, true);
    expect([[...both.rows.original], [...both.rows.modified]]).toEqual([[0], [2]]);
    expect(selectRow(both, rows, all, "modified", 1, false)).toBe(both);
  });
});
