import type { HiddenColumns } from "./types";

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
