import { Button } from "@/components/ui/button";
import { FileSpreadsheetIcon } from "lucide-react";
import { intakeHeader, sideLabel } from "./styles";
import { useRef } from "react";
import type { SlotState } from "../state/machine";
import type { Side } from "../worker/protocol";
import { Icon } from "./Icon";
import { plural } from "./summary";

interface FileDropProps {
  variant: "intake" | "strip";
  label: string;
  side: Side;
  slot: SlotState;
  onFiles: (side: Side, files: File[]) => void;
  onClear: (side: Side) => void;
}

export function FileDrop({ variant, label, side, slot, onFiles, onClear }: FileDropProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const browse = () => inputRef.current?.click();

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      hidden
      multiple
      onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = "";
        if (files.length > 0) onFiles(side, files);
      }}
    />
  );

  const metadata = slot.status === "ready"
    ? slot.workbook.sheets.length === 1 ? plural(slot.workbook.sheets[0]!.grid.rowCount, "row") : plural(slot.workbook.sheets.length, "sheet")
    : null;
  if (variant === "intake" || slot.status !== "ready") {
    return (
      <div className="flex min-w-0 flex-col">
        <div className={intakeHeader}>
          {label}
          {slot.status !== "empty" && (
            <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={() => onClear(side)} aria-label={`Clear ${label}`} title={`Clear ${label}`}>
              <Icon name="close" size={14} />
            </Button>
          )}
        </div>
        <div className="flex min-h-36 flex-1 p-3 min-[721px]:min-h-64 min-[721px]:p-5">
          {slot.status === "empty" ? (
            <button
              type="button"
              onClick={browse}
              aria-label={`Choose file for ${label.toLowerCase()} workbook`}
              aria-describedby={`workbook-${side}-types`}
              className="group flex flex-1 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border-strong bg-surface-subtle/40 p-3 text-sm hover:border-signal hover:bg-signal-subtle focus-visible:border-signal"
            >
              <FileSpreadsheetIcon className="mb-1 size-7 text-muted-foreground group-hover:text-signal" strokeWidth={1.5} aria-hidden />
              <span className="font-medium text-signal group-hover:underline">Choose {side} workbook</span>
              <span id={`workbook-${side}-types`} className="text-[13px] text-muted-foreground">or drop an .xlsx or .xlsm file</span>
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 text-center">
              <FileSpreadsheetIcon className="size-7 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              <strong className="font-medium wrap-anywhere">{slot.fileName}</strong>
              {slot.status === "parsing" ? (
                <>
                  <span className="text-[13px] text-muted-foreground tabular-nums">
                    {slot.percent === null ? "Waiting to read…" : `Reading… ${slot.percent}%`}
                  </span>
                  <progress className="h-2 w-48 max-w-full accent-signal" aria-label={`Reading ${slot.fileName}`} value={slot.percent ?? undefined} max={100} />
                </>
              ) : (
                <>
                  {slot.status === "failed" ? (
                    <span className="text-sm text-remove wrap-anywhere" role="alert">{slot.error}</span>
                  ) : (
                    <span className="text-[13px] text-add">Ready · {metadata}</span>
                  )}
                  <Button variant="outline" size="sm" onClick={browse} aria-label={`Replace ${side} workbook`}>Replace</Button>
                </>
              )}
            </div>
          )}
        </div>
        {fileInput}
      </div>
    );
  }

  return (
    <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-0.5">
      <span className={sideLabel}>{label}</span>
      <strong className="min-w-0 truncate text-[13px] font-medium" title={slot.fileName}>{slot.fileName}</strong>
      <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">{metadata}</span>
      <Button variant="ghost" size="xs" className="ml-auto" onClick={browse} aria-label={`Replace ${side} workbook`}>Replace</Button>
      <Button variant="ghost" size="icon-xs" onClick={() => onClear(side)} aria-label={`Clear ${label}`} title={`Clear ${label}`}>
        <Icon name="close" size={14} />
      </Button>
      {fileInput}
    </div>
  );
}
