import { utils } from "xlsx";
import { forEachPresent } from "./sparse";
import type { HiddenColumns, Row, SheetData } from "./types";

const NONE: readonly number[] = [];

/** Hidden columns of a sheet pair. Either name matches, so they survive swapping the two files of a renamed sheet. */
export function hiddenColumnsOf(hidden: readonly HiddenColumns[], origName: string | null, modName: string | null): readonly number[] {
  const entry = hidden.find((h) => h.sheet === modName) ?? hidden.find((h) => h.sheet === origName);
  return entry?.columns ?? NONE;
}

/** Replace the hidden columns of one sheet pair. `columns` is sorted ascending. */
export function setHiddenColumns(
  hidden: readonly HiddenColumns[],
  origName: string | null,
  modName: string | null,
  columns: readonly number[],
): HiddenColumns[] {
  const others = hidden.filter((h) => h.sheet !== modName && h.sheet !== origName);
  const sheet = modName ?? origName;
  return sheet === null || columns.length === 0 ? others : [...others, { sheet, columns }];
}

/** The sheet as if the hidden columns had no cells. A merge goes with them only when it covers hidden columns alone. */
export function withoutColumns(sheet: SheetData, columns: readonly number[]): SheetData {
  if (columns.length === 0) return sheet;
  const hidden = new Set(columns);
  const { rows } = sheet;
  return {
    ...sheet,
    merges: sheet.merges.filter((range) => {
      const { s, e } = utils.decode_range(range);
      for (let c = s.c; c <= e.c; c++) if (!hidden.has(c)) return true;
      return false;
    }),
    rows: {
      length: rows.length,
      at(index) {
        const row = rows.at(index);
        if (!row) return undefined;
        const kept: Row = [];
        forEachPresent(row, (cell, c) => {
          if (!hidden.has(c)) kept[c] = cell;
        });
        return kept;
      },
    },
  };
}
