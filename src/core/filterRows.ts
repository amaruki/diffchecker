import { cellIndex, cellRaw, cellText, isDateSerial, type PackedGrid } from "./pack";
import { cellMatcher } from "./searchGrid";

export type ValueOperator = "contains" | "notContains" | "equals" | "notEquals";
export type EmptyOperator = "empty" | "notEmpty";

/** One condition on a column. `value` is not empty; letter case never matters. */
export type FilterCondition =
  | { column: number; operator: ValueOperator; value: string }
  | { column: number; operator: EmptyOperator };

/** Tests a cell index, or -1 for a cell that does not exist. */
type CellTest = (i: number) => boolean;

function cellTest(grid: PackedGrid, condition: FilterCondition): CellTest {
  if (!("value" in condition)) {
    const wantsEmpty = condition.operator === "empty";
    return (i) => (i < 0 || cellText(grid, i) === "") === wantsEmpty;
  }
  const value = condition.value.toLowerCase();
  const contains = cellMatcher(grid, value);
  // An equal cell also contains the value, and that test is much faster than formatting the cell.
  const equals: CellTest = (i) =>
    contains(i) && (cellText(grid, i).toLowerCase() === value || (!isDateSerial(grid, i) && cellRaw(grid, i).toLowerCase() === value));
  switch (condition.operator) {
    case "contains":
      return (i) => i >= 0 && contains(i);
    case "notContains":
      return (i) => i < 0 || !contains(i);
    case "equals":
      return (i) => i >= 0 && equals(i);
    case "notEquals":
      return (i) => i < 0 || !equals(i);
  }
}

/** One entry per row: 1 when the row meets every condition. */
export function filterRows(grid: PackedGrid, conditions: readonly FilterCondition[]): Uint8Array<ArrayBuffer> {
  const tests = conditions.map((condition) => ({ column: condition.column, test: cellTest(grid, condition) }));
  const out = new Uint8Array(grid.rowCount);
  for (let r = 0; r < out.length; r++) {
    if (tests.every(({ column, test }) => test(cellIndex(grid, r, column)))) out[r] = 1;
  }
  return out;
}
