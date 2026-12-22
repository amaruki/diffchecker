import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDownIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cellText, type PackedGrid } from "../core/pack";
import type { WorkbookSide } from "../core/types";
import { ComparisonCheckbox } from "./ComparisonToolbar";
import { plural } from "./summary";

const ROW_H = 40;
const PREVIEW_CELLS = 8;
const SIDE_LABEL: Record<WorkbookSide, string> = { original: "Original", modified: "Modified" };

export type RowsBySide = Record<WorkbookSide, readonly number[]>;

interface SetAsideControlsProps {
  /** Rows selected in the grid. */
  selected: Record<WorkbookSide, ReadonlySet<number>>;
  onClearSelection: () => void;
  /** Rows set aside from the current sheet, sorted ascending. */
  setAside: RowsBySide;
  onChange: (rows: RowsBySide) => void;
  grids: Record<WorkbookSide, PackedGrid | null>;
  /** Columns left out of the row previews. */
  hiddenColumns: readonly number[];
}

const ascending = (rows: Iterable<number>): number[] => [...rows].sort((a, b) => a - b);

/** Takes selected rows out of the comparison, and lists the rows taken out so they can be put back. */
export function SetAsideControls({ selected, onClearSelection, setAside, onChange, grids, hiddenColumns }: SetAsideControlsProps) {
  const [open, setOpen] = useState(false);
  const selectedCount = selected.original.size + selected.modified.size;
  const setAsideCount = setAside.original.length + setAside.modified.length;

  return (
    <>
      {selectedCount > 0 && (
        <>
          <Button
            size="sm"
            onClick={() =>
              onChange({
                original: ascending([...setAside.original, ...selected.original]),
                modified: ascending([...setAside.modified, ...selected.modified]),
              })
            }
          >
            Set aside {plural(selectedCount, "row")}
          </Button>
          <Button variant="ghost" size="sm" onClick={onClearSelection}>
            Clear selection
          </Button>
        </>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        Rows
          {setAsideCount > 0 && <Badge tone="accent">{setAsideCount.toLocaleString()} set aside</Badge>}
          <ChevronDownIcon className="text-muted-foreground" aria-hidden />
        </PopoverTrigger>
        <PopoverContent className="w-[34rem]">
          <PopoverTitle className="px-3 pt-3 pb-2">Rows set aside</PopoverTitle>
          {setAsideCount === 0 ? (
            <p className="px-3 pb-3 text-xs text-muted-foreground">
              Click row numbers in the grid to select rows, then set them aside so the rows below can match again.
            </p>
          ) : (
            <SetAsideList
              setAside={setAside}
              grids={grids}
              hiddenColumns={hiddenColumns}
              onChange={(next) => {
                setOpen(false);
                onChange(next);
              }}
            />
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

function rowPreview(grid: PackedGrid | null, row: number, hidden: ReadonlySet<number>): string {
  if (!grid) return "";
  const parts: string[] = [];
  for (let i = grid.rowPtr[row]!; i < grid.rowPtr[row + 1]! && parts.length < PREVIEW_CELLS; i++) {
    const text = hidden.has(grid.cols[i]!) ? "" : cellText(grid, i);
    if (text !== "") parts.push(text);
  }
  return parts.join(" · ");
}

/** Rows are put back together, because each change compares the sheets again. */
function SetAsideList({
  setAside,
  grids,
  hiddenColumns,
  onChange,
}: Pick<SetAsideControlsProps, "setAside" | "grids" | "hiddenColumns" | "onChange">) {
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const hidden = useMemo(() => new Set(hiddenColumns), [hiddenColumns]);
  const split = setAside.original.length;
  const count = split + setAside.modified.length;
  const entryAt = (i: number): { side: WorkbookSide; row: number } =>
    i < split ? { side: "original", row: setAside.original[i]! } : { side: "modified", row: setAside.modified[i - split]! };
  const list = useVirtualizer({ count, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 5 });

  const toggle = (i: number, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(i);
    else next.delete(i);
    setChecked(next);
  };

  return (
    <>
      <div ref={scrollRef} className="workbench-scroll max-h-[min(20rem,50svh)] overflow-auto overscroll-contain px-3">
        <div className="relative" style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map(({ index, start }) => {
            const { side, row } = entryAt(index);
            return (
              <div key={index} className="absolute inset-x-0" style={{ top: start, height: ROW_H }}>
                <ComparisonCheckbox checked={checked.has(index)} onChange={(on) => toggle(index, on)}>
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {SIDE_LABEL[side]} {(row + 1).toLocaleString()}
                    </span>
                    <span className="min-w-0 truncate text-xs">{rowPreview(grids[side], row, hidden)}</span>
                  </span>
                </ComparisonCheckbox>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border p-3">
        <Button
          variant="ghost"
          size="sm"
          disabled={checked.size === count}
          onClick={() => setChecked(new Set(Array.from({ length: count }, (_, i) => i)))}
        >
          Select all
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={checked.size === 0}
          onClick={() =>
            onChange({
              original: setAside.original.filter((_, i) => !checked.has(i)),
              modified: setAside.modified.filter((_, i) => !checked.has(split + i)),
            })
          }
        >
          Put back{checked.size > 0 && ` ${plural(checked.size, "row")}`}
        </Button>
      </div>
    </>
  );
}
