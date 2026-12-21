import { describe, expect, test } from "bun:test";
import { filterRows, type FilterCondition } from "../src/core/filterRows";
import { GENERAL_FORMAT, resolveFormat } from "../src/core/format";
import { GridBuilder } from "../src/core/pack";
import { type Literal, packSheet, sheet } from "./helpers";

const ROWS: Literal[][] = [
  ["ID", "Status"],
  [1, "Open"],
  [2, "closed"],
  [12],
  [21, ""],
];
const matching = (...conditions: FilterCondition[]) =>
  [...filterRows(packSheet(sheet("S", ROWS)).grid, conditions)].flatMap((on, row) => (on ? [row] : []));

describe("filterRows", () => {
  test.each<[string, FilterCondition, number[]]>([
    ["contains", { column: 0, operator: "contains", value: "1" }, [1, 3, 4]],
    ["does not contain", { column: 0, operator: "notContains", value: "1" }, [0, 2]],
    ["equals, in any letter case", { column: 1, operator: "equals", value: "CLOSED" }, [2]],
    ["does not equal, and a missing cell counts", { column: 1, operator: "notEquals", value: "closed" }, [0, 1, 3, 4]],
    ["empty covers missing cells and empty text", { column: 1, operator: "empty" }, [3, 4]],
    ["not empty", { column: 1, operator: "notEmpty" }, [0, 1, 2]],
    ["a column outside the sheet is empty", { column: 9, operator: "empty" }, [0, 1, 2, 3, 4]],
  ])("%s", (_, condition, rows) => {
    expect(matching(condition)).toEqual(rows);
  });

  test("a row must meet every condition", () => {
    expect(matching({ column: 0, operator: "contains", value: "1" }, { column: 1, operator: "notEmpty" })).toEqual([1]);
  });

  test("a formatted number equals its stored value and its shown text; a date only its shown text", () => {
    const custom = new Map([[200, "#,##0.00"], [201, "yyyy-mm-dd"]]);
    const builder = new GridBuilder([GENERAL_FORMAT, resolveFormat(200, custom), resolveFormat(201, custom)]);
    builder.add(0, 0, "n", "1234.5", 1, "");
    builder.add(1, 0, "dateSerial", "45292", 2, "");
    const grid = builder.finish(2);
    const equal = (value: string) => [...filterRows(grid, [{ column: 0, operator: "equals", value }])];
    expect(equal("1234.5")).toEqual([1, 0]);
    expect(equal("1,234.50")).toEqual([1, 0]);
    expect(equal("1,234.5")).toEqual([0, 0]);
    expect(equal("2024-01-01")).toEqual([0, 1]);
    expect(equal("45292")).toEqual([0, 0]);
  });
});
