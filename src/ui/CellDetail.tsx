import type { ReactNode } from "react";
import { sidesRow } from "./styles";
import { cellCodeAt, cellIndex, readCell, CellCode, type CellView, type PackedSheet, type PackedSheetDiff } from "../core/pack";
import { cellAddress } from "./columns";
import type { Selection } from "./DiffGrid";

interface CellDetailProps {
  sheet: PackedSheetDiff;
  left: PackedSheet | null;
  right: PackedSheet | null;
  selected: Selection | null;
}

export const CODE_LABEL: Record<CellCode, string> = {
  [CellCode.None]: "Unchanged",
  [CellCode.Added]: "Added",
  [CellCode.Removed]: "Removed",
  [CellCode.ChangedValue]: "Value changed",
  [CellCode.ChangedFormula]: "Formula changed",
  [CellCode.ChangedBoth]: "Value and formula changed",
};

export const TYPE_LABEL: Record<CellView["type"], string> = { s: "text", n: "number", b: "boolean", d: "date", e: "error" };

const ADDRESS = "min-w-[52px] shrink-0 border-r border-border px-2 text-right font-medium text-muted-foreground tabular-nums";

function Side({ label, sheet, row, col, note }: { label: string; sheet: PackedSheet | null; row: number; col: number; note?: ReactNode }) {
  const present = sheet !== null && row >= 0;
  const i = present ? cellIndex(sheet.grid, row, col) : -1;
  const cell = present && i >= 0 ? readCell(sheet.grid, i) : null;
  return (
    <div className="workbench-scroll flex max-h-24 min-w-0 items-baseline overflow-auto py-1.5">
      <span className={ADDRESS}>
        <span className="block text-[11px] min-[721px]:sr-only">{label} </span>
        {present && cellAddress(row, col)}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-2">
        {cell ? (
          <>
            <span className="font-medium text-foreground wrap-anywhere">
              {cell.text === "" ? <span className="font-normal text-muted-foreground">(empty text)</span> : cell.text}
            </span>
            {cell.formula !== null && <code className="font-mono text-xs text-accent-foreground wrap-anywhere">={cell.formula}</code>}
            <span className="text-xs text-muted-foreground">
              {TYPE_LABEL[cell.type]}
              {cell.raw !== cell.text && ` · raw ${cell.raw}`}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">{present ? "Empty cell" : "Row not present"}</span>
        )}
        {note}
      </div>
    </div>
  );
}

function codeTone(code: CellCode): string {
  switch (code) {
    case CellCode.None:
      return "text-muted-foreground";
    case CellCode.Added:
      return "text-add";
    case CellCode.Removed:
      return "text-remove";
    default:
      return "text-change";
  }
}

/** The selected cell on both sides, above the panes like the formula bar of a spreadsheet program. */
export function CellDetail({ sheet, left, right, selected }: CellDetailProps) {
  const cell = selected !== null && selected.k >= 0 && selected.k < sheet.rows.length ? selected : null;
  const code = cell && cellCodeAt(sheet.rows, cell.k, cell.col);

  // Keep the aria-live region persistently mounted so screen readers announce the very first selection.
  return (
    <div className={`${sidesRow} min-h-8 bg-card text-[13px]`} aria-live="polite">
      {cell && code !== null ? (
        <>
          <Side label="Original" sheet={left} row={sheet.rows.orig[cell.k]!} col={cell.col} />
          <Side
            label="Modified"
            sheet={right}
            row={sheet.rows.mod[cell.k]!}
            col={cell.col}
            note={<span className={`ml-auto text-xs font-medium ${codeTone(code)}`}>{CODE_LABEL[code]}</span>}
          />
        </>
      ) : (
        <p className="px-3 py-1.5 text-muted-foreground">Select a cell to read its value and formula.</p>
      )}
    </div>
  );
}
