import { expect, test } from "bun:test";
import { diffWorkbooks } from "../src/core/diffWorkbook";
import { CellCode, packWorkbookDiff } from "../src/core/pack";
import { DEFAULT_OPTIONS, type DiffOptions, type WorkbookData } from "../src/core/types";
import { captureWorkbookReport } from "../src/core/workbookReport";
import { decodeWorkbookReport, encodeWorkbookReport, isDiffOptions } from "../src/state/reportEncoding";
import { book, fx, packWorkbook, sheet } from "./helpers";

function report(original: WorkbookData, modified: WorkbookData) {
  const options: DiffOptions = {
    ...DEFAULT_OPTIONS,
    rowMatching: "index",
    compareMode: "formulas",
    hiddenColumns: [{ sheet: "Data", columns: [8, 9] }],
    setAsideRows: [{ side: "modified", sheet: "Data", rows: [70] }],
  };
  return captureWorkbookReport(
    packWorkbookDiff(diffWorkbooks(original, modified, options)),
    packWorkbook(original),
    packWorkbook(modified),
    options,
  );
}

test("identical workbooks keep dimensions and order without recording unchanged cells", async () => {
  const alpha = sheet("Alpha", [["unchanged input text"]]);
  const beta = sheet("Beta", [[42]]);
  const result = report(book(alpha, beta), book(beta, alpha));
  expect(result).toMatchObject({
    identical: true,
    sheetOrderChanged: true,
    sheets: [{ modifiedName: "Beta", comparedRows: 1 }, { modifiedName: "Alpha", originalSize: [1, 1] }],
  });
  expect(result.changes).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("unchanged input text");
  const encoded = await encodeWorkbookReport(result);
  expect(encoded.payload.size).toBeLessThan(new Blob([JSON.stringify(result)]).size);
  expect(await decodeWorkbookReport(encoded)).toEqual(result);
});

test("reports preserve formula changes, empty added rows, and merges", () => {
  const result = report(
    book(sheet("Data", [[fx("1+1", 2), "", "unchanged input text"]], ["C1:D1"])),
    book(sheet("Data", [[fx("2", 2), 0, "unchanged input text"], []], ["E1:F1"])),
  );
  expect(result.identical).toBe(false);
  expect(result.sheets[0]).toMatchObject({ mergesAdded: ["E1:F1"], mergesRemoved: ["C1:D1"] });
  expect(result.changes?.[0]).toEqual([
    {
      originalRow: 0, modifiedRow: 0, status: "changed", column: 0, code: CellCode.ChangedFormula,
      original: { type: "n", text: "2", raw: "2", formula: "1+1" },
      modified: { type: "n", text: "2", raw: "2", formula: "2" },
    },
    {
      originalRow: 0, modifiedRow: 0, status: "changed", column: 1, code: CellCode.ChangedValue,
      original: { type: "s", text: "", raw: "", formula: null },
      modified: { type: "n", text: "0", raw: "0", formula: null },
    },
    { originalRow: -1, modifiedRow: 1, status: "added" },
  ]);
  expect(JSON.stringify(result)).not.toContain("unchanged input text");
});

test("a report saved before parts could be left out opens with every column and row", async () => {
  const data = book(sheet("Data", [["a"]]));
  const { options, ...rest } = report(data, data);
  const { hiddenColumns, setAsideRows, ...oldOptions } = options;
  expect(hiddenColumns).not.toBeEmpty();
  expect(setAsideRows).not.toBeEmpty();
  const payload = new Blob([JSON.stringify({ ...rest, options: oldOptions })]);
  const opened = await decodeWorkbookReport({ encoding: "json", payload });
  expect(opened.options).toEqual({ ...oldOptions, hiddenColumns: [], setAsideRows: [] });
});

test.each([
  ["not a list", 3],
  ["columns out of order", [{ sheet: "S", columns: [2, 1] }]],
  ["a repeated column", [{ sheet: "S", columns: [1, 1] }]],
  ["a column past the last one", [{ sheet: "S", columns: [16_384] }]],
  ["no sheet name", [{ columns: [1] }]],
])("saved hidden columns are rejected: %s", (_, hiddenColumns) => {
  expect(isDiffOptions({ ...DEFAULT_OPTIONS, hiddenColumns })).toBe(false);
});

test.each([
  ["an unknown side", [{ side: "both", sheet: "S", rows: [1] }]],
  ["rows out of order", [{ side: "original", sheet: "S", rows: [2, 1] }]],
  ["a row past the last one", [{ side: "original", sheet: "S", rows: [1_048_576] }]],
])("saved set-aside rows are rejected: %s", (_, setAsideRows) => {
  expect(isDiffOptions({ ...DEFAULT_OPTIONS, setAsideRows })).toBe(false);
});
