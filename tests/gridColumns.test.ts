import { describe, expect, test } from "bun:test";
import { diffWorkbooks } from "../src/core/diffWorkbook";
import { packWorkbookDiff } from "../src/core/pack";
import { DEFAULT_OPTIONS } from "../src/core/types";
import { onlyChangedColumns } from "../src/ui/changedColumns";
import { headerText } from "../src/ui/columns";
import { columnOffsets, columnWidths } from "../src/ui/columnWidths";
import { book, packSheet, sheet, type Literal } from "./helpers";

function compare(a: Literal[][], b: Literal[][]) {
  const [left, right] = [sheet("S", a), sheet("S", b)];
  return {
    rows: packWorkbookDiff(diffWorkbooks(book(left), book(right), DEFAULT_OPTIONS)).sheets[0]!.rows,
    left: packSheet(left).grid,
    right: packSheet(right).grid,
  };
}

const all = (count: number) => Int32Array.from({ length: count }, (_, c) => c);

const A: Literal[][] = [
  ["ID", "Name", "City", "Note"],
  [1, "Ada", "London", "x"],
  [2, "Grace", "New York", "x"],
  [3, "Alan", "Wilmslow", "x"],
];

describe("onlyChangedColumns", () => {
  test("keeps the identifying column and the columns changed inside a row", () => {
    const b = A.map((r) => [...r]);
    b[2]![2] = "Boston";
    expect([...onlyChangedColumns(all(4), compare(A, b).rows, 0)]).toEqual([0, 2]);
  });

  test("added and removed rows alone hide nothing", () => {
    expect([...onlyChangedColumns(all(4), compare(A, A.slice(0, 3)).rows, 0)]).toEqual([0, 1, 2, 3]);
  });
});

describe("columnWidths", () => {
  test("fits the text within limits, and leaves room for both values of a changed cell", () => {
    const wide = "a value that is much longer than the others";
    const b = A.map((r) => [...r]);
    b[1]![1] = wide;
    const same = compare(A, A);
    const { rows, left, right } = compare(A, b);
    const before = columnWidths(4, same.rows, same.left, same.right, false);
    const after = columnWidths(4, rows, left, right, false);
    expect(after[1]!).toBeGreaterThan(before[1]!);
    expect(after[0]).toBe(before[0]!);
    expect(Math.max(...after)).toBeLessThanOrEqual(320);
    expect(Math.min(...after)).toBeGreaterThanOrEqual(72);
  });

  test("a side without the sheet is allowed", () => {
    const { rows, left } = compare(A, A);
    expect(columnWidths(4, rows, left, null, false)).toHaveLength(4);
  });

  test("offsets add the widths of the shown columns only", () => {
    expect([...columnOffsets(Int32Array.of(0, 2), Int32Array.of(80, 500, 100))]).toEqual([0, 80, 180]);
  });
});

test("headerText names a column by the text of its first row, not by a number", () => {
  const { left } = compare([["ID", 5, null]], [["ID", 5, null]]);
  expect([headerText(left, 0), headerText(left, 1), headerText(left, 2), headerText(null, 0)]).toEqual(["ID", "", "", ""]);
});
