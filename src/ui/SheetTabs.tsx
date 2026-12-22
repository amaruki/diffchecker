import type { PackedSheetDiff } from "../core/pack";
import { rowDiffCount, sheetTitle } from "./summary";

interface SheetTabsProps {
  sheets: readonly PackedSheetDiff[];
  active: number;
  onSelect: (index: number) => void;
}

const STATUS_TONE = { added: "text-add", removed: "text-remove", renamed: "text-change" } as const;

/** One tab per sheet pair, at the bottom of the result as in a spreadsheet program. */
export function SheetTabs({ sheets, active, onSelect }: SheetTabsProps) {
  return (
    <nav className="workbench-scroll relative flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:thin]" aria-label="Sheets">
      {sheets.map((sheet, i) => {
        const count = rowDiffCount(sheet.counts);
        return (
          <button
            key={`${sheet.origIndex}:${sheet.modIndex}`}
            type="button"
            aria-current={i === active ? "page" : undefined}
            onClick={() => onSelect(i)}
            className="inline-flex min-h-8 shrink-0 select-none items-center gap-1.5 border-r border-border px-3 text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:shadow-[inset_0_2px_0_var(--signal)] pointer-coarse:min-h-11"
          >
            <span className="max-w-64 truncate">{sheetTitle(sheet)}</span>
            {sheet.status !== "matched" && <span className={`text-xs font-normal ${STATUS_TONE[sheet.status]}`}>{sheet.status}</span>}
            {sheet.identical ? (
              <>
                <span className="text-xs text-add" title="No differences" aria-hidden>
                  ✓
                </span>
                <span className="sr-only">No differences</span>
              </>
            ) : (
              count > 0 && (
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {count.toLocaleString()}
                  <span className="sr-only"> {count === 1 ? "difference" : "differences"}</span>
                </span>
              )
            )}
          </button>
        );
      })}
    </nav>
  );
}
