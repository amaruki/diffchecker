import { utils } from "xlsx";

/** The merges that take part in a comparison: one goes only when it covers nothing but parts that are left out. */
export function comparedMerges(merges: readonly string[], hiddenColumns: readonly number[], setAsideRows: readonly number[]): string[] {
  const hidden = new Set(hiddenColumns);
  const setAside = new Set(setAsideRows);
  return merges.filter((range) => {
    const { s, e } = utils.decode_range(range);
    return !isCovered(hidden, s.c, e.c) && !isCovered(setAside, s.r, e.r);
  });
}

function isCovered(leftOut: ReadonlySet<number>, first: number, last: number): boolean {
  if (leftOut.size <= last - first) return false;
  for (let i = first; i <= last; i++) if (!leftOut.has(i)) return false;
  return true;
}
