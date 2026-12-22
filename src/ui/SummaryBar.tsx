import { ChevronUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { PackedSheetDiff, PackedWorkbookDiff } from "../core/pack";
import { plural } from "./summary";

const STAT_TONE = {
  add: "text-add",
  rem: "text-remove",
  chg: "text-change",
} as const;

export function Stat({ kind, sign, value, unit }: { kind: keyof typeof STAT_TONE; sign: string; value: number; unit: string }) {
  if (value === 0) return null;
  return (
    <span className={`whitespace-nowrap tabular-nums ${STAT_TONE[kind]}`}>
      {sign}
      {value.toLocaleString()} {value === 1 ? unit : `${unit}s`}
    </span>
  );
}

function StatGroup({ added, removed, changed, unit }: { added: number; removed: number; changed: number; unit: string }) {
  if (added === 0 && removed === 0 && changed === 0) return null;
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap tabular-nums">
      {added > 0 && <span className="text-add">+{added.toLocaleString()}</span>}
      {removed > 0 && <span className="text-remove">−{removed.toLocaleString()}</span>}
      {changed > 0 && <span className="text-change">~{changed.toLocaleString()}</span>}
      <span className="text-muted-foreground">{unit}</span>
    </span>
  );
}

/** Difference counts of the current sheet. */
export function SheetSummary({ sheet, filtered }: { sheet: PackedSheetDiff; filtered: boolean }) {
  const c = sheet.counts;
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-2 text-[13px]">
      <span className="text-muted-foreground">{filtered ? "All sheet rows:" : "Rows:"}</span>
      {c.addedRows > 0 && <span className="text-add">{c.addedRows.toLocaleString()} added</span>}
      {c.removedRows > 0 && <span className="text-remove">{c.removedRows.toLocaleString()} removed</span>}
      {c.changedRows > 0 && <span className="text-change">{c.changedRows.toLocaleString()} edited</span>}
      <StatGroup added={c.addedCells} removed={c.removedCells} changed={c.changedCells} unit="cells" />
      {!c.addedRows && !c.removedRows && !c.changedRows && <span>Unchanged</span>}
      {c.mergeChanges > 0 && (
        <span className="max-h-16 overflow-auto text-change wrap-anywhere">
          {plural(c.mergeChanges, "merge")}:
          {sheet.mergesAdded.map((r) => ` +${r}`).join("")}
          {sheet.mergesRemoved.map((r) => ` −${r}`).join("")}
        </span>
      )}
    </p>
  );
}

/** Difference counts of the whole workbook. */
export function WorkbookSummary({ diff, diffMs }: { diff: PackedWorkbookDiff; diffMs: number }) {
  const t = diff.totals;
  const changedSheets = diff.sheets.filter((s) => !s.identical).length;
  const time = <span className="px-3 text-xs text-muted-foreground tabular-nums">{Math.round(diffMs).toLocaleString()} ms</span>;
  if (diff.sheets.length === 1) return <div className="flex items-center">{time}</div>;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />} className="rounded-none border-l-border tabular-nums">
        {changedSheets.toLocaleString()} of {plural(diff.sheets.length, "sheet")} differ
        <ChevronUpIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="flex w-72 flex-col gap-2 p-4 text-[13px]">
        <div className="flex items-center justify-between">
          <PopoverTitle>Workbook summary</PopoverTitle>
          {time}
        </div>
        <div className="flex flex-wrap gap-x-3">
          <Stat kind="add" sign="+" value={t.addedSheets} unit="sheet" />
          <Stat kind="rem" sign="−" value={t.removedSheets} unit="sheet" />
          {t.renamedSheets > 0 && <span className="text-change">{t.renamedSheets.toLocaleString()} renamed</span>}
          {diff.sheetOrderChanged && <span>Sheet order changed</span>}
        </div>
        <StatGroup added={t.addedRows} removed={t.removedRows} changed={t.changedRows} unit="rows" />
        <StatGroup added={t.addedCells} removed={t.removedCells} changed={t.changedCells} unit="cells" />
      </PopoverContent>
    </Popover>
  );
}
