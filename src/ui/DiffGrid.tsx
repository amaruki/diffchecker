import { paneLayout, paneFrame, paneTitle, paneScroll, ghostPattern, gutterStatus, sideLabel } from "./styles";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { memo, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { cellCodeAt, cellFormula, cellIndex, cellText, CellCode, isNumeric, ROW_STATUS, type PackedGrid, type PackedRows, type PackedSheet, type PackedSheetDiff } from "../core/pack";
import { ChangeRuler } from "./ChangeRuler";
import { HEADER_H, ROW_H, ROWNUM_W } from "./gridMetrics";
import { columnOffsets } from "./columnWidths";
import { cellAddress, columnName, headerText, parseColumnName } from "./columns";
import { lowerBound, upperBound } from "./navigation";
import { sideRowsOf, type RowSelection } from "./rowSelection";
import { useScrollSync } from "./scrollSync";
import { visibleStatus } from "./visibleStatus";
import type { WorkbookSide } from "../core/types";
import type { SheetHits } from "../worker/protocol";

export interface Selection {
  /** Aligned row index (into sheet.rows). */
  k: number;
  col: number;
}

interface DiffGridProps {
  sheet: PackedSheetDiff;
  left: PackedSheet | null;
  right: PackedSheet | null;
  leftFile: string;
  leftSheet: string;
  rightFile: string;
  rightSheet: string;
  /** Aligned row indexes to show, in order. */
  visible: Int32Array;
  /** Column indexes to show, ascending. */
  columns: Int32Array;
  /** Width of every column of the sheet, by column index. */
  widths: Int32Array;
  /** Cells that match the search, or null when there is no search. */
  hits: SheetHits | null;
  selected: Selection | null;
  onSelect: (s: Selection) => void;
  selectedRows: RowSelection["rows"];
  /** `extend` selects every row from the last one chosen. */
  onSelectRow: (side: WorkbookSide, k: number, extend: boolean) => void;
  showFormulas: boolean;
}

/** Cells covered by a merge (excluding the top-left anchor), and anchor → range. */
interface MergeInfo {
  covered: Set<string>;
  anchors: Map<string, string>;
}

const MERGE_AREA_LIMIT = 100_000;
const RANGE_RE = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/;

function mergeInfo(merges: string[]): MergeInfo {
  const covered = new Set<string>();
  const anchors = new Map<string, string>();
  for (const range of merges) {
    const m = RANGE_RE.exec(range);
    if (!m) continue;
    const c0 = parseColumnName(m[1]!) ?? 0;
    const r0 = Number(m[2]) - 1;
    const c1 = m[3] ? (parseColumnName(m[3]) ?? c0) : c0;
    const r1 = m[4] ? Number(m[4]) - 1 : r0;
    anchors.set(`${r0}:${c0}`, range);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MERGE_AREA_LIMIT) continue;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r !== r0 || c !== c0) covered.add(`${r}:${c}`);
  }
  return { covered, anchors };
}

export function DiffGrid({
  sheet,
  left,
  right,
  leftFile,
  leftSheet,
  rightFile,
  rightSheet,
  visible,
  columns,
  widths,
  hits,
  selected,
  onSelect,
  selectedRows,
  onSelectRow,
  showFormulas,
}: DiffGridProps) {
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const { onLeftScroll, onRightScroll } = useScrollSync(leftRef, rightRef);
  const leftMerges = useMemo(() => mergeInfo(left?.merges ?? []), [left]);
  const rightMerges = useMemo(() => mergeInfo(right?.merges ?? []), [right]);
  const offsets = useMemo(() => columnOffsets(columns, widths), [columns, widths]);
  const codes = useMemo(() => visibleStatus(visible, sheet.rows.status), [visible, sheet]);

  const common = { rows: sheet.rows, visible, columns, offsets, selected, onSelect, onSelectRow, showFormulas };
  return (
    <div className={paneLayout}>
      <Pane
        {...common}
        side="original"
        selectedRows={selectedRows.original}
        sideText="Original"
        fileName={leftFile}
        sheetName={leftSheet}
        grid={left?.grid ?? null}
        other={null}
        hits={hits?.original ?? null}
        merges={leftMerges}
        scrollRef={leftRef}
        onScroll={onLeftScroll}
      />
      <Pane
        {...common}
        side="modified"
        selectedRows={selectedRows.modified}
        sideText="Modified"
        fileName={rightFile}
        sheetName={rightSheet}
        grid={right?.grid ?? null}
        other={left?.grid ?? null}
        hits={hits?.modified ?? null}
        merges={rightMerges}
        scrollRef={rightRef}
        onScroll={onRightScroll}
      />
      <ChangeRuler codes={codes} scrollRef={leftRef} rowHeight={ROW_H} headerHeight={HEADER_H} />
    </div>
  );
}

/** `position` counts the shown columns from the left; it is not a column index. */
function revealCell(el: HTMLDivElement, row: number, offsets: Int32Array, position: number) {
  const rowTop = row * ROW_H;
  const viewHeight = el.clientHeight - HEADER_H;
  if (rowTop < el.scrollTop || rowTop + ROW_H > el.scrollTop + viewHeight) {
    el.scrollTop = Math.max(0, rowTop - viewHeight / 2 + ROW_H / 2);
  }
  const colLeft = offsets[position]!;
  const colWidth = offsets[position + 1]! - colLeft;
  const viewWidth = el.clientWidth - ROWNUM_W;
  if (colLeft < el.scrollLeft || colLeft + colWidth > el.scrollLeft + viewWidth) {
    el.scrollLeft = Math.max(0, colLeft - viewWidth / 2 + colWidth / 2);
  }
}

const CELL_MOVES: Partial<Record<string, readonly [row: number, column: number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

/** The name stays in view while the first row scrolls away. */
function ColumnTitle({ text }: { text: string }) {
  return text === "" ? null : <span className="min-w-0 truncate text-xs font-medium text-foreground">{text}</span>;
}

interface PaneProps {
  side: WorkbookSide;
  sideText: string;
  fileName: string;
  sheetName: string;
  grid: PackedGrid | null;
  /** The original grid, used by the modified pane to show old values of changed cells. */
  other: PackedGrid | null;
  rows: PackedRows;
  visible: Int32Array;
  columns: Int32Array;
  /** Left edge of each shown column, followed by the total width. */
  offsets: Int32Array;
  /** Matching cell indexes of this side's grid, ascending. */
  hits: Int32Array | null;
  merges: MergeInfo;
  selected: Selection | null;
  onSelect: (s: Selection) => void;
  /** Selected row indexes of this side. */
  selectedRows: ReadonlySet<number>;
  onSelectRow: DiffGridProps["onSelectRow"];
  showFormulas: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}

function displayText(grid: PackedGrid, i: number, showFormulas: boolean): string {
  if (showFormulas) {
    const f = cellFormula(grid, i);
    if (f !== null) return "=" + f;
  }
  return cellText(grid, i);
}

function cellClass(code: CellCode, side: WorkbookSide): string {
  switch (code) {
    case CellCode.None:
      return "";
    case CellCode.Added:
      return side === "modified" ? "bg-add-tint text-add" : ghostPattern;
    case CellCode.Removed:
      return side === "original" ? "bg-remove-tint text-remove" : ghostPattern;
    default:
      return "bg-change-tint";
  }
}

interface GridRowProps extends Pick<PaneProps, "side" | "grid" | "other" | "rows" | "columns" | "hits" | "merges" | "showFormulas"> {
  /** Aligned row index. */
  k: number;
  /** Row of this side's grid, or -1 when the side has none. */
  rowIdx: number;
  top: number;
  /** Column of the selected cell when it is in this row, or -1. */
  selectedCol: number;
  isRowSelected: boolean;
  vCols: VirtualItem[];
}

/** Memoized, because formatting a cell is slow and a scroll step changes only the rows at the edge. */
const GridRow = memo(function GridRow({
  k,
  rowIdx,
  top,
  selectedCol,
  isRowSelected,
  vCols,
  side,
  grid,
  other,
  rows,
  columns,
  hits,
  merges,
  showFormulas,
}: GridRowProps) {
  const status = ROW_STATUS[rows.status[k]!];

  const renderCell = (col: number, x: number, width: number): ReactNode => {
    const code = cellCodeAt(rows, k, col);
    const isSel = selectedCol === col;
    const appearance = rowIdx < 0 ? ghostPattern : cellClass(code, side);
    const isFormulaChange = code === CellCode.ChangedFormula || code === CellCode.ChangedBoth;
    let content: ReactNode = null;
    let tip: string | undefined;
    let isHit = false;
    let alignRight = false;
    if (rowIdx >= 0) {
      const key = `${rowIdx}:${col}`;
      const ci = grid ? cellIndex(grid, rowIdx, col) : -1;
      isHit = hits !== null && ci >= 0 && hits[lowerBound(hits, ci)] === ci;
      alignRight = !showFormulas && grid !== null && ci >= 0 && isNumeric(grid, ci);
      const text = grid && ci >= 0 ? displayText(grid, ci, showFormulas) : "";
      const formula = grid && ci >= 0 ? cellFormula(grid, ci) : null;
      tip = `${cellAddress(rowIdx, col)}${text ? `: ${text}` : ""}${formula && !showFormulas ? `\n=${formula}` : ""}`;
      const range = merges.anchors.get(key);
      if (range) tip += `\nMerged ${range}`;
      if (code >= CellCode.ChangedValue && side === "modified" && other) {
        const oi = cellIndex(other, rows.orig[k]!, col);
        const old = oi >= 0 ? displayText(other, oi, showFormulas) : "";
        content = (
          // The old value also shows in the other pane, so it gives up its space first.
          <span className={`flex min-w-0 gap-1.5 ${alignRight ? "justify-end" : ""}`}>
            <s className="min-w-0 shrink-[999] truncate text-remove/85 decoration-remove/60">{old}</s>
            <span className="min-w-0 truncate font-medium text-foreground">{text}</span>
          </span>
        );
        tip += `\nWas: ${old}`;
      } else {
        content = text;
      }
    }
    return (
      <div
        key={col}
        className={`absolute top-0 h-full cursor-cell truncate border-r border-b border-border/80 px-2 text-[13px] leading-7 tabular-nums ${appearance}
          data-[numeric=true]:text-right
          data-[cell-selected=true]:z-1 data-[cell-selected=true]:outline-2 data-[cell-selected=true]:-outline-offset-2 data-[cell-selected=true]:outline-ring
          data-[merged=true]:bg-[radial-gradient(var(--merge-dot)_1px,transparent_1px)] data-[merged=true]:bg-size-[6px_6px]
          data-[match=true]:font-semibold data-[match=true]:underline data-[match=true]:decoration-signal data-[match=true]:decoration-2 data-[match=true]:underline-offset-3
          data-[formula=true]:pr-5 data-[formula=true]:after:absolute data-[formula=true]:after:top-0 data-[formula=true]:after:right-1.5 data-[formula=true]:after:text-[11px] data-[formula=true]:after:font-semibold data-[formula=true]:after:text-change data-[formula=true]:after:content-['ƒ']
          data-[formula=true]:data-[numeric=true]:pr-2 data-[formula=true]:data-[numeric=true]:pl-5 data-[formula=true]:data-[numeric=true]:after:right-auto data-[formula=true]:data-[numeric=true]:after:left-1.5`}
        data-cell-selected={isSel}
        data-match={isHit}
        data-numeric={alignRight}
        data-merged={merges.covered.has(`${rowIdx}:${col}`)}
        data-formula={isFormulaChange && rowIdx >= 0}
        style={{ left: ROWNUM_W + x, width }}
        title={tip}
        data-k={k}
        data-c={col}
      >
        {content}
      </div>
    );
  };

  return (
    <div
      className="group absolute inset-x-0"
      data-status={status}
      data-selected={selectedCol >= 0}
      style={{ top, height: ROW_H }}
    >
      <div
        data-gutter-status={status}
        data-row-header={rowIdx >= 0 ? k : undefined}
        data-row-selected={isRowSelected}
        title={rowIdx >= 0 ? `Select row ${rowIdx + 1}` : undefined}
        className={`sticky left-0 z-10 flex h-full select-none items-center justify-end border-r border-b border-border/80 bg-surface-subtle pr-2 text-[11px] text-muted-foreground tabular-nums data-row-header:cursor-pointer data-[row-selected=true]:bg-signal! data-[row-selected=true]:text-card! group-data-[selected=true]:bg-signal-subtle ${gutterStatus}`}
        style={{ width: ROWNUM_W }}
      >
        {rowIdx >= 0 ? rowIdx + 1 : ""}
      </div>
      {vCols.map((c) => renderCell(columns[c.index]!, c.start, c.size))}
      {isRowSelected && <div className="pointer-events-none absolute inset-0 bg-signal/10" />}
    </div>
  );
});

function Pane({
  side,
  sideText,
  fileName,
  sheetName,
  grid,
  other,
  rows,
  visible,
  columns,
  offsets,
  hits,
  merges,
  selected,
  onSelect,
  selectedRows,
  onSelectRow,
  showFormulas,
  scrollRef,
  onScroll,
}: PaneProps) {
  const rowV = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 5,
    useFlushSync: false,
  });
  const colV = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => offsets[i + 1]! - offsets[i]!,
    overscan: 1,
    useFlushSync: false,
  });
  // The virtualizer keeps the sizes it read first, so tell it when the columns change.
  useLayoutEffect(() => colV.measure(), [colV, offsets]);
  // Wait for the filtered rows and column widths to commit. A resize can also hide the active cell.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !selected) return;
    const row = lowerBound(visible, selected.k);
    const column = lowerBound(columns, selected.col);
    // The column virtualizer restores its previous offset during resize. Reveal after that pass.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (el.clientWidth && el.clientHeight) revealCell(el, row, offsets, column);
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [scrollRef, selected, visible, columns, offsets]);
  const sideRows = sideRowsOf(rows, side);
  const vCols = colV.getVirtualItems();
  const fullTitle = `${sideText} · ${fileName} · ${sheetName}`;

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-k], [data-row-header]");
    if (!target) return;
    if (target.dataset.rowHeader !== undefined) {
      onSelectRow(side, Number(target.dataset.rowHeader), e.shiftKey);
      return;
    }
    onSelect({ k: Number(target.dataset.k), col: Number(target.dataset.c) });
  };

  /** Shift+click would otherwise select the page text between the two clicks. */
  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.shiftKey && (e.target as HTMLElement).closest("[data-row-header]")) e.preventDefault();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === " " && event.shiftKey && selected) {
      event.preventDefault();
      onSelectRow(side, selected.k, false);
      return;
    }
    if (event.altKey || event.shiftKey || visible.length === 0 || columns.length === 0) return;
    const el = event.currentTarget;
    const index = selected ? lowerBound(visible, selected.k) : -1;
    const hasSelection = index >= 0 && index < visible.length && visible[index] === selected?.k;

    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const curRow = hasSelection ? index : Math.min(visible.length - 1, Math.floor(el.scrollTop / ROW_H));
      const jumpDoc = event.ctrlKey || event.metaKey;
      const row = jumpDoc ? (event.key === "Home" ? 0 : visible.length - 1) : curRow;
      const position = event.key === "Home" ? 0 : columns.length - 1;
      const k = visible[row];
      if (k === undefined) return;
      onSelect({ k, col: columns[position]! });
      return;
    }

    const move = CELL_MOVES[event.key];
    if (!move || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const row = Math.min(visible.length - 1, Math.max(0, hasSelection ? index + move[0] : Math.floor(el.scrollTop / ROW_H)));
    const position = Math.min(
      columns.length - 1,
      Math.max(0, hasSelection && selected ? lowerBound(columns, selected.col) + move[1] : upperBound(offsets, el.scrollLeft) - 1),
    );
    const k = visible[row];
    if (k === undefined) return;
    onSelect({ k, col: columns[position]! });
  };

  return (
    <div className={paneFrame}>
      <div className={paneTitle} title={fullTitle}>
        <span className={sideLabel}>{sideText}</span>
        <span className="min-w-0 truncate text-muted-foreground">{fileName}</span>
        <span className="ml-auto max-w-[45%] min-w-0 truncate text-muted-foreground">{sheetName}</span>
      </div>

      <div
        className={paneScroll}
        ref={scrollRef}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        tabIndex={0}
        role="region"
        aria-label={fullTitle}
        aria-describedby="cell-navigation"
      >
        <div
          className="relative"
          style={{ width: ROWNUM_W + colV.getTotalSize(), height: HEADER_H + rowV.getTotalSize() }}
          onClick={onClick}
          onMouseDown={onMouseDown}
        >
          <div className="sticky top-0 z-20 border-b border-border bg-surface-subtle" style={{ height: HEADER_H, width: ROWNUM_W + colV.getTotalSize() }}>
            <div className="sticky left-0 z-10 h-full border-r border-border bg-surface-subtle" style={{ width: ROWNUM_W }} />
            {vCols.map((c) => (
              <div
                key={columns[c.index]}
                className="absolute top-0 flex h-full items-center justify-center gap-1.5 border-r border-border/80 px-2 text-[11px] text-muted-foreground data-[selected=true]:bg-signal-subtle data-[selected=true]:text-signal"
                data-column={columns[c.index]}
                data-selected={selected?.col === columns[c.index]}
                style={{ left: ROWNUM_W + c.start, width: c.size }}
                title={headerText(grid, columns[c.index]!) || undefined}
              >
                <span>{columnName(columns[c.index]!)}</span>
                <ColumnTitle text={headerText(grid, columns[c.index]!)} />
              </div>
            ))}
          </div>

          {rowV.getVirtualItems().map((vr) => {
            const k = visible[vr.index]!;
            const rowIdx = sideRows[k]!;
            return (
              <GridRow
                key={vr.index}
                k={k}
                rowIdx={rowIdx}
                top={HEADER_H + vr.start}
                selectedCol={selected?.k === k ? selected.col : -1}
                isRowSelected={selectedRows.has(rowIdx)}
                vCols={vCols}
                side={side}
                grid={grid}
                other={other}
                rows={rows}
                columns={columns}
                hits={hits}
                merges={merges}
                showFormulas={showFormulas}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
