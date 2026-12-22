import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { columnName } from "./columns";
import { ComparisonCheckbox } from "./ComparisonToolbar";

const ROW_H = 40;

interface ColumnPickerProps {
  columnCount: number;
  /** Text in the first row of a column, which names it in most sheets; "" when empty. */
  header: (column: number) => string;
  /** Sorted ascending. */
  hidden: readonly number[];
  onChange: (hidden: number[]) => void;
}

/** Chooses the columns of the current sheet that are shown and compared. */
export function ColumnPicker(props: ColumnPickerProps) {
  const [open, setOpen] = useState(false);
  const { hidden, onChange } = props;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        Columns
        {hidden.length > 0 && <Badge tone="accent">{hidden.length.toLocaleString()} hidden</Badge>}
        <ChevronDownIcon className="text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <ColumnList
          {...props}
          onChange={(next) => {
            setOpen(false);
            onChange(next);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Edits a draft: each applied change compares the sheets again, which takes long on large files. */
function ColumnList({ columnCount, header, hidden, onChange }: ColumnPickerProps) {
  const [draft, setDraft] = useState<ReadonlySet<number>>(() => new Set(hidden));
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({ count: columnCount, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 5 });
  const unchanged = draft.size === hidden.length && hidden.every((c) => draft.has(c));

  const toggle = (column: number, shown: boolean) => {
    const next = new Set(draft);
    if (shown) next.delete(column);
    else next.add(column);
    setDraft(next);
  };
  const showOnly = (column: number) => setDraft(new Set(Array.from({ length: columnCount }, (_, c) => c).filter((c) => c !== column)));

  return (
    <>
      <PopoverTitle className="px-3 pt-3 pb-2">Columns to compare</PopoverTitle>
      <div ref={scrollRef} className="workbench-scroll max-h-[min(20rem,50svh)] overflow-auto overscroll-contain px-3">
        <div className="relative" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map(({ index, start }) => (
            <div key={index} className="absolute inset-x-0 flex items-center gap-2" style={{ top: start, height: ROW_H }}>
              <div className="min-w-0 flex-1">
                <ComparisonCheckbox checked={!draft.has(index)} onChange={(shown) => toggle(index, shown)}>
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{columnName(index)}</span>
                    <span className="min-w-0 truncate">{header(index)}</span>
                  </span>
                </ComparisonCheckbox>
              </div>
              <Button variant="ghost" size="xs" aria-label={`Only column ${columnName(index)}`} onClick={() => showOnly(index)}>
                Only
              </Button>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border p-3">
        <Button variant="ghost" size="sm" disabled={draft.size === 0} onClick={() => setDraft(new Set())}>
          Select all
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={unchanged || draft.size >= columnCount}
          onClick={() => onChange([...draft].sort((a, b) => a - b))}
        >
          Apply
        </Button>
      </div>
    </>
  );
}
