import { Maximize2Icon, Minimize2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { resultLayout, resultPlaceholder } from "./styles";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilterCondition } from "../core/filterRows";
import { hiddenColumnsOf } from "../core/hiddenColumns";
import { cellIndex, cellText, ROW_STATUS, type PackedSheet, type PackedSheetDiff, type PackedWorkbook, type PackedWorkbookDiff } from "../core/pack";
import { setAsideRowsOf } from "../core/setAsideRows";
import type { DiffOptions, WorkbookSide } from "../core/types";
import type { SheetFilter, SheetHits, SheetRowMasks, SheetSearch } from "../worker/protocol";
import { CellDetail } from "./CellDetail";
import { ColumnPicker } from "./ColumnPicker";
import { FilterControls } from "./FilterControls";
import { useWorkerRequest } from "./useWorkerRequest";
import { DiffGrid, type DiffGridHandle, type Selection } from "./DiffGrid";
import { DiffNav } from "./DiffNav";
import { useDiffNavigation } from "./navigation";
import { NO_ROWS_SELECTED, selectRow, type RowSelection } from "./rowSelection";
import { SetAsideControls, type RowsBySide } from "./SetAsideControls";
import { stopAt, stopKey, useSearchStops, useSheetSearch } from "./sheetSearch";
import { SheetSearchBar } from "./SheetSearchBar";
import { SummaryBar } from "./SummaryBar";
import { rowDiffCount, sheetTitle } from "./summary";

interface DiffViewProps {
  diff: PackedWorkbookDiff;
  original: PackedWorkbook;
  modified: PackedWorkbook;
  options: DiffOptions;
  onlyDiffs: boolean;
  diffMs: number;
  /** True while options are re-diffing the same workbook pair; keeps active sheet & scroll intact. */
  stale?: boolean;
  /** False while the spreadsheet mode is hidden or a modal is open: keyboard shortcuts stay off. */
  keysEnabled: boolean;
  onHiddenColumnsChange: (sheet: PackedSheetDiff, columns: number[]) => void;
  onSetAsideRowsChange: (sheet: PackedSheetDiff, rows: RowsBySide) => void;
  onSearch: (search: SheetSearch) => Promise<SheetHits>;
  onFilter: (filter: SheetFilter) => Promise<SheetRowMasks>;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}

const SAME = ROW_STATUS.indexOf("same");

const NO_CONDITIONS: readonly FilterCondition[] = [];

/** Rows to show. A pair passes the filter when either side does, so a changed value cannot hide its row. */
function visibleRows({ rows }: PackedSheetDiff, onlyDiffs: boolean, masks: SheetRowMasks | null): Int32Array {
  const out = new Int32Array(rows.length);
  let n = 0;
  for (let k = 0; k < rows.length; k++) {
    if (onlyDiffs && rows.status[k] === SAME) continue;
    if (masks && masks.original[rows.orig[k]!] !== 1 && masks.modified[rows.mod[k]!] !== 1) continue;
    out[n++] = k;
  }
  return out.slice(0, n);
}

/** Positions (indexes into `visible`) of rows that differ. Sorted ascending. */
function diffPositions(sheet: PackedSheetDiff, visible: Int32Array): Int32Array {
  const out: number[] = [];
  for (let v = 0; v < visible.length; v++) if (sheet.rows.status[visible[v]!] !== SAME) out.push(v);
  return Int32Array.from(out);
}

function shownColumns(colCount: number, hidden: readonly number[]): Int32Array {
  const skipped = new Set(hidden);
  // An empty sheet still shows column A, so the grid has a header.
  return Int32Array.from(Array.from({ length: Math.max(colCount, 1) }, (_, c) => c).filter((c) => !skipped.has(c)));
}

function headerText(sheet: PackedSheet | null, column: number): string {
  const i = sheet ? cellIndex(sheet.grid, 0, column) : -1;
  return sheet && i >= 0 ? cellText(sheet.grid, i) : "";
}

function firstDiffCol(sheet: PackedSheetDiff, k: number): number {
  const p = sheet.rows.cellPtr[k]!;
  return p < sheet.rows.cellPtr[k + 1]! ? sheet.rows.cellCol[p]! : 0;
}

function initialSheet(diff: PackedWorkbookDiff): number {
  const i = diff.sheets.findIndex((s) => !s.identical);
  return i === -1 ? 0 : i;
}

export function DiffView({
  diff,
  original,
  modified,
  options,
  onlyDiffs,
  diffMs,
  stale = false,
  keysEnabled,
  onHiddenColumnsChange,
  onSetAsideRowsChange,
  onSearch,
  onFilter,
  expanded,
  onExpandedChange,
}: DiffViewProps) {
  const [active, setActive] = useState(() => initialSheet(diff));
  const [selected, setSelected] = useState<Selection | null>(null);
  const [rowSelection, setRowSelection] = useState<RowSelection>(NO_ROWS_SELECTED);
  /** Filter conditions per sheet pair, because columns differ between sheets. */
  const [filters, setFilters] = useState<Readonly<Record<string, readonly FilterCondition[]>>>({});
  const [searchText, setSearchText] = useState("");
  const gridRef = useRef<DiffGridHandle>(null);

  // A new diff (options changed) may have fewer sheets; keep the active index valid.
  useEffect(() => {
    setActive((a) => (a < diff.sheets.length ? a : initialSheet(diff)));
    setSelected(null);
    setRowSelection(NO_ROWS_SELECTED);
  }, [diff]);

  const sheet = diff.sheets[Math.min(active, diff.sheets.length - 1)]!;
  const left = sheet.origIndex >= 0 ? (original.sheets[sheet.origIndex] ?? null) : null;
  const right = sheet.modIndex >= 0 ? (modified.sheets[sheet.modIndex] ?? null) : null;
  const { origIndex, modIndex } = sheet;
  const pairKey = `${origIndex}:${modIndex}`;
  const conditions = filters[pairKey] ?? NO_CONDITIONS;
  const filterRequest = useMemo(
    () => (conditions.length === 0 ? null : { origIndex, modIndex, conditions }),
    [origIndex, modIndex, conditions],
  );
  const filter = useWorkerRequest(onFilter, filterRequest, 0);
  const masks = filter.status === "done" ? filter.result : null;
  const visible = useMemo(() => visibleRows(sheet, onlyDiffs, masks), [sheet, onlyDiffs, masks]);
  const hidden = hiddenColumnsOf(options.hiddenColumns, sheet.origName, sheet.modName);
  const setAside: RowsBySide = {
    original: setAsideRowsOf(options.setAsideRows, "original", sheet.origName),
    modified: setAsideRowsOf(options.setAsideRows, "modified", sheet.modName),
  };
  const columns = useMemo(() => shownColumns(sheet.colCount, hidden), [sheet, hidden]);
  const positions = useMemo(() => diffPositions(sheet, visible), [sheet, visible]);

  /** Visible position of the selected row, or -1 when hidden by the filter. */
  const currentPos = useMemo(() => {
    if (!selected) return -1;
    let lo = 0;
    let hi = visible.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = visible[mid]!;
      if (k === selected.k) return mid;
      if (k < selected.k) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }, [selected, visible]);

  const visibleSelection = currentPos >= 0 ? selected : null;

  const goTo = useCallback(
    (v: number) => {
      const k = visible[v];
      if (k === undefined) return;
      const col = firstDiffCol(sheet, k);
      setSelected({ k, col });
      gridRef.current?.reveal(v, col);
    },
    [visible, sheet],
  );

  const { next, prev, current: currentDiff } = useDiffNavigation(positions, currentPos, goTo, keysEnabled);
  const onDiffRow = currentDiff >= 0;

  const showFormulas = options.compareMode === "formulas";
  const search = useSheetSearch(onSearch, {
    query: searchText.trim(),
    origIndex: sheet.origIndex,
    modIndex: sheet.modIndex,
    hidden,
    formulas: showFormulas,
  });
  const stops = useSearchStops(search, sheet.rows, visible, left?.grid ?? null, right?.grid ?? null);
  const goToMatch = (stop: number) => {
    const { visibleRow, col } = stopAt(stop);
    setSelected({ k: visible[visibleRow]!, col });
    gridRef.current?.reveal(visibleRow, col);
  };

  const onSelectRow = (side: WorkbookSide, k: number, extend: boolean) =>
    setRowSelection((current) => selectRow(current, sheet.rows, visible, side, k, extend));

  const header = (c: number) => headerText(right, c) || headerText(left, c);

  const selectSheet = (i: number) => {
    setActive(i);
    setSelected(null);
    setRowSelection(NO_ROWS_SELECTED);
  };

  const emptyText = masks
    ? "No rows match the filter."
    : onlyDiffs
      ? "No rows with differences in this sheet."
      : setAside.original.length + setAside.modified.length > 0
        ? "Every row of this sheet is set aside."
        : "This sheet is empty on both sides.";

  return (
    <section className={`${resultLayout} data-[stale=true]:opacity-75`} data-stale={stale}>
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border">
        <nav className="workbench-scroll -mb-px flex min-w-0 flex-1 basis-48 items-center gap-1 overflow-x-auto" aria-label="Sheets">
          {diff.sheets.map((s, i) => {
            const n = rowDiffCount(s.counts);
            const isActive = i === active;
            return (
              <button
                key={`${s.origIndex}:${s.modIndex}`}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => selectSheet(i)}
                className="group relative inline-flex min-h-9 shrink-0 select-none items-center gap-1.5 border-b-2 border-transparent px-3 py-1.5 text-[13px] font-medium text-muted-foreground motion-safe:transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=page]:border-signal aria-[current=page]:text-foreground pointer-coarse:min-h-11"
              >
                <span className="max-w-64 truncate">{sheetTitle(s)}</span>
                {s.status !== "matched" && (
                  <Badge tone={s.status === "added" ? "add" : s.status === "removed" ? "rem" : "chg"}>{s.status}</Badge>
                )}
                {s.identical ? (
                  <>
                    <span className="text-xs font-semibold text-add" title="No differences" aria-hidden>
                      ✓
                    </span>
                    <span className="sr-only">No differences</span>
                  </>
                ) : (
                  n > 0 && (
                    <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground tabular-nums group-aria-[current=page]:bg-signal-subtle group-aria-[current=page]:text-accent-foreground">
                      {n.toLocaleString()}
                      <span className="sr-only"> {n === 1 ? "difference" : "differences"}</span>
                    </span>
                  )
                )}
              </button>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-wrap items-center gap-2 pb-1.5">
          <SheetSearchBar
            text={searchText}
            onTextChange={setSearchText}
            state={search}
            stops={stops}
            current={visibleSelection ? stopKey(currentPos, visibleSelection.col) : -1}
            onGoTo={goToMatch}
          />
          <FilterControls
            key={`filter:${active}`}
            columnCount={sheet.colCount}
            header={header}
            conditions={conditions}
            onChange={(next) => setFilters({ ...filters, [pairKey]: next })}
            state={filter}
            shownRows={visible.length}
          />
          <ColumnPicker
            key={`columns:${active}`}
            columnCount={sheet.colCount}
            header={header}
            hidden={hidden}
            onChange={(next) => onHiddenColumnsChange(sheet, next)}
          />
          <SetAsideControls
            key={`rows:${active}`}
            selected={rowSelection.rows}
            onClearSelection={() => setRowSelection(NO_ROWS_SELECTED)}
            setAside={setAside}
            onChange={(rows) => onSetAsideRowsChange(sheet, rows)}
            grids={{ original: left?.grid ?? null, modified: right?.grid ?? null }}
            hiddenColumns={hidden}
          />
          <Button variant="outline" size="sm" onClick={() => onExpandedChange(!expanded)}>
            {expanded ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
            {expanded ? "Exit full view" : "Full view"}
          </Button>
        </div>
      </div>

      <SummaryBar
        diff={diff}
        sheet={sheet}
        diffMs={diffMs}
        nav={
          <DiffNav
            onPrev={prev}
            onNext={next}
            total={positions.length}
            current={onDiffRow ? currentDiff : -1}
            noun="Difference"
            emptyText="No differing rows"
          />
        }
      />

      {visible.length === 0 ? (
        <p className={resultPlaceholder}>{emptyText}</p>
      ) : (
        <DiffGrid
          ref={gridRef}
          sheet={sheet}
          left={left}
          right={right}
          leftFile={original.fileName}
          leftSheet={sheet.origName ?? "(sheet not present)"}
          rightFile={modified.fileName}
          rightSheet={sheet.modName ?? "(sheet not present)"}
          visible={visible}
          columns={columns}
          hits={search.status === "done" ? search.result : null}
          selected={visibleSelection}
          onSelect={setSelected}
          selectedRows={rowSelection.rows}
          onSelectRow={onSelectRow}
          showFormulas={showFormulas}
        />
      )}

      <p id="cell-navigation" className="sr-only">
        Use the arrow keys, Home, and End to select a cell and read its details. Press Shift and Space to select its row in the focused pane.
      </p>
      <CellDetail sheet={sheet} left={left} right={right} selected={visibleSelection} />
    </section>
  );
}
