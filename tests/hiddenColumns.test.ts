import { describe, expect, test } from "bun:test";
import { diffWorkbooks } from "../src/core/diffWorkbook";
import { hiddenColumnsOf, setHiddenColumns } from "../src/core/hiddenColumns";
import { DEFAULT_OPTIONS, type DiffOptions } from "../src/core/types";
import { book, clone, PEOPLE, sheet } from "./helpers";

const hide = (columns: number[], more: Partial<DiffOptions> = {}): DiffOptions => ({
  ...DEFAULT_OPTIONS,
  ...more,
  hiddenColumns: [{ sheet: "S", columns }],
});

describe("comparison with hidden columns", () => {
  test("differences in a hidden column are ignored", () => {
    const changed = clone(PEOPLE);
    changed[1]![2] = "Paris";
    const [a, b] = [book(sheet("S", PEOPLE)), book(sheet("S", changed))];
    expect(diffWorkbooks(a, b, DEFAULT_OPTIONS).identical).toBe(false);
    expect(diffWorkbooks(a, b, hide([2])).identical).toBe(true);
    expect(diffWorkbooks(a, b, hide([1])).totals.changedCells).toBe(1);
  });

  test("showing only the unique column reports the added and removed ids", () => {
    const ids = (list: number[], city: string) => sheet("S", list.map((id) => [id, `name ${id}`, city]));
    const d = diffWorkbooks(book(ids([1, 2, 3, 4, 5], "Rome")), book(ids([1, 3, 4, 5, 6], "Oslo")), hide([1, 2]));
    expect(d.totals).toMatchObject({ addedRows: 1, removedRows: 1, changedRows: 0, addedCells: 1, removedCells: 1 });
  });

  test("a hidden key column still matches rows", () => {
    const a = book(sheet("S", [["k1", "x"], ["k2", "y"]]));
    const b = book(sheet("S", [["k2", "y"], ["k1", "changed"]]));
    const d = diffWorkbooks(a, b, hide([0], { rowMatching: "key", keyColumn: 0 }));
    expect(d.totals).toMatchObject({ addedRows: 0, removedRows: 0, changedRows: 1, changedCells: 1 });
  });

  test("only the named sheet is affected", () => {
    const a = book(sheet("S", [["a", 1]]), sheet("T", [["a", 1]]));
    const b = book(sheet("S", [["a", 2]]), sheet("T", [["a", 2]]));
    expect(diffWorkbooks(a, b, hide([1])).sheets.map((s) => s.identical)).toEqual([true, false]);
  });

  test("a merge is ignored only when it covers hidden columns alone", () => {
    const rows = [["a", "b", "c"]];
    const d = diffWorkbooks(book(sheet("S", rows)), book(sheet("S", rows, ["A1:B1", "B1:C1"])), hide([1, 2]));
    expect(d.sheets[0]!.mergesAdded).toEqual(["A1:B1"]);
  });
});

describe("hidden columns per sheet", () => {
  test("a renamed sheet keeps its columns after the files are swapped", () => {
    const hidden = setHiddenColumns([], "Old", "New", [1, 3]);
    expect(hiddenColumnsOf(hidden, "Old", "New")).toEqual([1, 3]);
    expect(hiddenColumnsOf(hidden, "New", "Old")).toEqual([1, 3]);
    expect(setHiddenColumns(hidden, "New", "Old", [2])).toEqual([{ sheet: "Old", columns: [2] }]);
  });

  test("showing every column removes the entry and keeps other sheets", () => {
    const hidden = setHiddenColumns(setHiddenColumns([], "A", "A", [0]), "B", "B", [1]);
    expect(setHiddenColumns(hidden, "A", "A", [])).toEqual([{ sheet: "B", columns: [1] }]);
  });
});
