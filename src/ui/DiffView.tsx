import { Button } from "@/components/ui/button";
import { resultLayout, resultPlaceholder, statusBar, toolRow } from "./styles";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { FilterCondition } from "../core/filterRows";
import { hiddenColumnsOf } from "../core/hiddenColumns";
import { ROW_STATUS, type PackedSheetDiff, type PackedWorkbook, type PackedWorkbookDiff } from "../core/pack";
import { setAsideRowsOf } from "../core/setAsideRows";
import type { DiffOptions, WorkbookSide } from "../core/types";
import type { SheetFilter, SheetHits, SheetRowMasks, SheetSearch } from "../worker/protocol";
import { CellDetail } from "./CellDetail";
import { onlyChangedColumns } from "./changedColumns";
import { ColumnPicker } from "./ColumnPicker";
import { headerText } from "./columns";
import { columnWidths } from "./columnWidths";
import { FilterControls } from "./FilterControls";
import { useWorkerRequest } from "./useWorkerRequest";
import { DiffGrid, type Selection } from "./DiffGrid";
import { DiffNav } from "./DiffNav";
import { lowerBound, useDiffNavigation } from "./navigation";
import { NO_ROWS_SELECTED, selectRow, type RowSelection } from "./rowSelection";
import { SetAsideControls, type RowsBySide } from "./SetAsideControls";
import { stopAt, stopKey, useSearchStops, useSheetSearch } from "./sheetSearch";
import { SheetSearchBar } from "./SheetSearchBar";
import { SheetTabs } from "./SheetTabs";
import { SheetSummary, WorkbookSummary } from "./SummaryBar";

interface DiffViewProps {
  diff: PackedWorkbookDiff;
  original: PackedWorkbook;
  modified: PackedWorkbook;
  options: DiffOptions;
  onlyDiffs: boolean;
  /** Show only the columns that differ in a changed row. The comparison does not change. */
  changedColumnsOnly: boolean;
  diffMs: number;
  /** True while options are re-diffing the same workbook pair; keeps active sheet & scroll intact. */
  stale?: boolean;
  /** False while the spreadsheet mode is hidden or a modal is open: keyboard shortcuts stay off. */
  keysEnabled: boolean;
  /** Element above the file row that receives the tools of the current sheet. */
  toolsHost: HTMLElement | null;
  toolsOpen: boolean;
  onToolsChange: (open: boolean) => void;
  onOnlyDiffsChange: (only: boolean) => void;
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
  return n === out.length ? out : out.slice(0, n);
}

/** Positions (indexes into `visible`) of rows that differ. Sorted ascending. */
function diffPositions(sheet: PackedSheetDiff, visible: Int32Array): Int32Array {
  const { addedRows, removedRows, changedRows } = sheet.counts;
  const out = new Int32Array(Math.min(visible.length, addedRows + removedRows + changedRows));
  let n = 0;
  for (let v = 0; v < visible.length; v++) if (sheet.rows.status[visible[v]!] !== SAME) out[n++] = v;
  return out.subarray(0, n);
}

function shownColumns(colCount: number, hidden: readonly number[]): Int32Array {
  const skipped = new Set(hidden);
  // An empty sheet still shows column A, so the grid has a header.
  return Int32Array.from(Array.from({ length: Math.max(colCount, 1) }, (_, c) => c).filter((c) => !skipped.has(c)));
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
  changedColumnsOnly,
  diffMs,
  stale = false,
  keysEnabled,
  toolsHost,
  toolsOpen,
  onToolsChange,
  onOnlyDiffsChange,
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

  // A new diff (options changed) may have fewer sheets; keep the active index valid.
  useLayoutEffect(() => {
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
  const comparedColumns = useMemo(() => shownColumns(sheet.colCount, hidden), [sheet, hidden]);
  const idColumn = options.rowMatching === "key" ? options.keyColumn : comparedColumns[0]!;
  const columns = useMemo(
    () => (changedColumnsOnly ? onlyChangedColumns(comparedColumns, sheet.rows, idColumn) : comparedColumns),
    [changedColumnsOnly, comparedColumns, sheet, idColumn],
  );
  /** Columns that are not in the grid, so a search cannot stop at a cell that is not there. */
  const unsearched = useMemo(() => {
    if (columns === comparedColumns) return hidden;
    const inGrid = new Set(columns);
    return Array.from({ length: sheet.colCount }, (_, c) => c).filter((c) => !inGrid.has(c));
  }, [columns, comparedColumns, hidden, sheet]);
  const positions = useMemo(() => diffPositions(sheet, visible), [sheet, visible]);

  /** Visible position of the selected row, or -1 when hidden by the filter. */
  const index = selected ? lowerBound(visible, selected.k) : -1;
  const currentPos = selected && visible[index] === selected.k ? index : -1;
  const visibleSelection = selected && currentPos >= 0 && columns[lowerBound(columns, selected.col)] === selected.col ? selected : null;

  const goTo = useCallback(
    (v: number) => {
      const k = visible[v];
      if (k === undefined || columns.length === 0) return;
      const first = lowerBound(columns, firstDiffCol(sheet, k));
      const col = columns[Math.min(first, columns.length - 1)]!;
      setSelected({ k, col });
    },
    [visible, sheet, columns],
  );

  const { next, prev, current: currentDiff } = useDiffNavigation(positions, currentPos, goTo, keysEnabled);
  // Start each sheet at a real difference. Keep the user's cell when filters still include it.
  useLayoutEffect(() => {
    if (visibleSelection || !positions.length || !columns.length || stale) return;
    const nextIndex = lowerBound(positions, index);
    goTo(positions[Math.min(nextIndex, positions.length - 1)]!);
  }, [visibleSelection, positions, columns, index, goTo, stale]);

  const showFormulas = options.compareMode === "formulas";
  const search = useSheetSearch(onSearch, {
    query: searchText.trim(),
    origIndex: sheet.origIndex,
    modIndex: sheet.modIndex,
    hidden: unsearched,
    formulas: showFormulas,
  });
  const widths = useMemo(
    () => columnWidths(Math.max(sheet.colCount, 1), sheet.rows, left?.grid ?? null, right?.grid ?? null, showFormulas),
    [sheet, left, right, showFormulas],
  );
  const stops = useSearchStops(search, sheet.rows, visible, left?.grid ?? null, right?.grid ?? null);
  const goToMatch = (stop: number) => {
    const { visibleRow, col } = stopAt(stop);
    setSelected({ k: visible[visibleRow]!, col });
  };

  const onSelectRow = (side: WorkbookSide, k: number, extend: boolean) =>
    setRowSelection((current) => selectRow(current, sheet.rows, visible, side, k, extend));

  const header = (c: number) => headerText(right?.grid ?? null, c) || headerText(left?.grid ?? null, c);

  const selectSheet = (i: number) => {
    if (i === active) return;
    setActive(i);
    setSelected(null);
    setRowSelection(NO_ROWS_SELECTED);
  };

  const filtered = conditions.length > 0 || hidden.length > 0 || changedColumnsOnly || setAside.original.length + setAside.modified.length > 0;
  const emptyText = masks
    ? "No rows match the filter."
    : onlyDiffs
      ? "No rows with differences in this sheet."
      : setAside.original.length + setAside.modified.length > 0
        ? "Every row of this sheet is set aside."
        : "This sheet is empty on both sides.";

  return (
    <section className={`${resultLayout} data-[stale=true]:opacity-75`} data-stale={stale}>
      {toolsHost &&
        createPortal(
          <div className={toolRow}>
            <DiffNav
              onPrev={prev}
              onNext={next}
              total={positions.length}
              current={currentDiff}
              onJump={(i) => goTo(positions[i]!)}
              noun="Difference"
              emptyText="No differing rows"
            />
            <Button
              variant="outline"
              size="sm"
              className="ml-auto min-[901px]:hidden"
              aria-expanded={toolsOpen}
              onClick={() => onToolsChange(!toolsOpen)}
            >
              {toolsOpen ? "Hide tools" : filtered ? "Tools · Filtered" : "Tools"}
            </Button>
            <div className={toolsOpen ? "contents" : "hidden min-[901px]:contents"}>
              <SheetSummary sheet={sheet} filtered={!!masks} />
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1 max-[900px]:ml-0">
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
                <Button variant="ghost" size="sm" onClick={() => {
                  onToolsChange(false);
                  onExpandedChange(!expanded);
                }}>
                  {expanded ? "Exit full view" : "Full view"}
                </Button>
              </div>
            </div>
          </div>,
          toolsHost,
        )}

      <CellDetail sheet={sheet} left={left} right={right} selected={visibleSelection} />

      {visible.length === 0 ? (
        <p className={`${resultPlaceholder} flex-1`}>{emptyText}</p>
      ) : (
        <DiffGrid
          sheet={sheet}
          left={left}
          right={right}
          leftFile={original.fileName}
          leftSheet={sheet.origName ?? "(sheet not present)"}
          rightFile={modified.fileName}
          rightSheet={sheet.modName ?? "(sheet not present)"}
          visible={visible}
          columns={columns}
          widths={widths}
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
      <div className={statusBar}>
        <Button
          size="sm"
          variant={onlyDiffs ? "default" : "outline"}
          className={expanded ? "rounded-none" : "rounded-none min-[901px]:hidden"}
          aria-pressed={onlyDiffs}
          onClick={() => onOnlyDiffsChange(!onlyDiffs)}
        >
          Changes only
        </Button>
        <SheetTabs sheets={diff.sheets} active={active} onSelect={selectSheet} />
        <div className={toolsOpen ? "flex basis-full justify-end min-[901px]:contents" : "hidden min-[901px]:contents"}>
          <WorkbookSummary diff={diff} diffMs={diffMs} />
        </div>
      </div>
    </section>
  );
}
