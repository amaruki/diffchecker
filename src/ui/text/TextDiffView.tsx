import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { infoBanner, kbdKey, paneLayout, resultLayout, statusBar, warningBanner } from "../styles";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ROW_STATUS } from "../../core/pack";
import type { PackedTextDiff } from "../../text/pack";
import type { JsonChange } from "../../text/types";
import { lineStarts } from "../../text/lines";
import { alignLinesToView, changeStarts, lineToRow, rowToVisible, visibleLines } from "../../text/view";
import { ChangeRuler } from "../ChangeRuler";
import { visibleStatus } from "../visibleStatus";
import { DiffNav } from "../DiffNav";
import { upperBound, useDiffNavigation } from "../navigation";
import type { Side } from "../../worker/protocol";
import { offsetOf, revealRow, scrollTopFor } from "../rowScroll";
import { useScrollSync, type MapScrollTop } from "../scrollSync";
import { plural } from "../summary";
import { Stat } from "../SummaryBar";
import { TextEditor, type LinePosition } from "./TextEditor";
import { highlightClass, LINE_H, MAX_RENDER_CHARS, TextPane, textRows } from "./TextPane";

/** The side that is being edited in its pane. */
export interface OpenEditor {
  side: Side;
  /** Where the cursor starts; null = the selected line, or the top one. */
  start: LinePosition | null;
  text: string;
  onText: (text: string) => void;
  onDone: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

interface TextDiffViewProps {
  diff: PackedTextDiff;
  diffMs: number;
  onlyChanges: boolean;
  originalName: string;
  modifiedName: string;
  /** True while a newer comparison is running; the view is dimmed. */
  stale: boolean;
  keysEnabled: boolean;
  editor: OpenEditor | null;
  /** Whether the lines shown on a side are its source lines. Formatted JSON is not. */
  isSource: Record<Side, boolean>;
  onEdit: (side: Side, start: LinePosition | null) => void;
  /** Element in the toolbar that receives the Previous / Next controls. */
  navHost: HTMLElement | null;
}

const SAME = ROW_STATUS.indexOf("same");

/** Rendered rows of the JSON change list; the rest are reachable with n / p. */
const CHANGE_LIST_LIMIT = 300;

const KIND_LABEL: Record<JsonChange["kind"], string> = {
  added: "added",
  removed: "removed",
  changed: "changed",
  type: "type",
};

export function TextDiffView({ diff, diffMs, onlyChanges, originalName, modifiedName, stale, keysEnabled, editor, isSource, onEdit, navHost }: TextDiffViewProps) {
  const [selectedK, setSelectedK] = useState(-1);
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => visibleLines(diff.rows.status, onlyChanges), [diff, onlyChanges]);
  const starts = useMemo(() => changeStarts(visible, diff.rows.status), [visible, diff]);
  const kToV = useMemo(() => rowToVisible(visible, diff.rows.length), [visible, diff]);
  /** Ruler marks: status per visible entry; collapsed gaps draw nothing. */
  const codes = useMemo(() => visibleStatus(visible, diff.rows.status), [visible, diff]);
  const currentPos = selectedK >= 0 && selectedK < kToV.length ? kToV[selectedK]! : -1;
  const visibleSelectedK = currentPos >= 0 ? selectedK : -1;

  const linesToRowL = useMemo(() => lineToRow(diff.rows.orig, diff.left.count), [diff]);
  const linesToRowR = useMemo(() => lineToRow(diff.rows.mod, diff.right.count), [diff]);

  const editSide = editor?.side ?? null;
  /** The pane that shows the comparison; the other one can be an editor, whose rows sit at other heights. */
  const diffRef = editSide === "original" ? rightRef : leftRef;
  /** Last scroll offset of the comparison, for a pane that mounts again after an edit. */
  const diffTop = useRef(0);
  const [caretLine, setCaretLine] = useState(0);
  /** Null when no line of the editor has a place in the comparison. */
  const editorLines = useMemo(() => {
    if (!editSide || !isSource[editSide]) return null;
    const [sideRows, count, lineRows] =
      editSide === "original" ? [diff.rows.orig, diff.left.count, linesToRowL] : [diff.rows.mod, diff.right.count, linesToRowR];
    return count === 0 || visible.length === 0 ? null : { ...alignLinesToView(visible, sideRows, count), lineRows };
  }, [editSide, isSource, diff, visible, linesToRowL, linesToRowR]);

  /** Keeps the cursor line at one height in both panes, or the middle line when the cursor is out of view. */
  const mapTop = useCallback<MapScrollTop>(
    (source, from) => {
      if (!editSide) return from.scrollTop;
      if (!editorLines) return null;
      const { lineToVisible, visibleToLine } = editorLines;
      const fromEditor = (source === "left") === (editSide === "original");
      const [here, there] = fromEditor ? [lineToVisible, visibleToLine] : [visibleToLine, lineToVisible];
      const clamp = (i: number) => Math.min(Math.max(0, i), here.length - 1);
      const caret = clamp(fromEditor ? caretLine : lineToVisible[Math.min(caretLine, lineToVisible.length - 1)]!);
      const fromOffset = fromEditor ? from.scrollTop : offsetOf(from, textRows(visible.length));
      const caretShown = caret * LINE_H >= fromOffset && (caret + 1) * LINE_H <= fromOffset + from.clientHeight;
      const anchor = caretShown ? caret : clamp(Math.floor((fromOffset + from.clientHeight / 2) / LINE_H));
      const offset = fromOffset + (Math.min(here[anchor]!, there.length - 1) - anchor) * LINE_H;
      return fromEditor ? scrollTopFor(from, offset, textRows(visible.length)) : offset;
    },
    [editSide, editorLines, caretLine, visible],
  );
  const { onLeftScroll, onRightScroll } = useScrollSync(leftRef, rightRef, mapTop);
  const syncFromEditor = editSide === "original" ? onLeftScroll : onRightScroll;
  const trackDiff = (sync: () => void) => () => {
    diffTop.current = diffRef.current ? offsetOf(diffRef.current, textRows(visible.length)) : 0;
    sync();
  };

  // While editing, the selection and the other pane follow the cursor.
  useEffect(() => {
    if (!editorLines) return;
    setSelectedK(editorLines.lineRows[caretLine] ?? -1);
    syncFromEditor();
  }, [editorLines, caretLine, syncFromEditor]);

  const reveal = useCallback((v: number) => {
    const el = diffRef.current;
    if (el) revealRow(el, v, textRows(visible.length), el.clientHeight / 3);
  }, [diffRef, visible]);

  // Keep a selected change when folding unchanged lines; a new diff renumbers the rows.
  const previousDiff = useRef(diff);
  useLayoutEffect(() => {
    const changed = previousDiff.current !== diff;
    previousDiff.current = diff;
    if (editSide) return;
    const row = !changed && currentPos >= 0 ? currentPos : starts[0];
    setSelectedK(row === undefined ? -1 : visible[row]!);
    if (row !== undefined) reveal(row);
  }, [diff, onlyChanges]);

  /** Scrolls the editor so that a line is at the height of its entry in the comparison. */
  const placeLine = useCallback((scroller: HTMLElement, line: number, v: number, comparisonTop: number) => {
    const height = Math.min(Math.max(0, v * LINE_H - comparisonTop), scroller.clientHeight - 2 * LINE_H);
    scroller.scrollTop = line * LINE_H - height;
  }, []);

  const goTo = useCallback(
    (v: number) => {
      const k = visible[v];
      if (k === undefined || k < 0) return;
      setSelectedK(k);
      reveal(v);
      if (editor && editorLines) {
        const line = editorLines.visibleToLine[v]!;
        const start = lineStarts(editor.text)[line] ?? editor.text.length;
        editor.textareaRef.current?.setSelectionRange(start, start);
        setCaretLine(line);
        placeLine((editor.side === "original" ? leftRef : rightRef).current!, line, v, offsetOf(diffRef.current!, textRows(visible.length)));
      }
    },
    [visible, reveal, editor, editorLines, placeLine, diffRef],
  );

  // Runs its body only when an editor opens or closes; it reads the positions of that moment.
  const previousEditSide = useRef<Side | null>(null);
  useLayoutEffect(() => {
    const previous = previousEditSide.current;
    previousEditSide.current = editSide;
    if (previous === editSide) return;
    const paneOf = (side: Side) => (side === "original" ? leftRef : rightRef).current;
    if (previous) {
      const pane = paneOf(previous)!;
      pane.scrollTop = scrollTopFor(pane, diffTop.current, textRows(visible.length));
    }
    if (!editor) {
      if (previous) paneOf(previous)!.focus({ preventScroll: true });
      return;
    }
    const el = editor.textareaRef.current!;
    const scroller = paneOf(editor.side)!;
    const starts = lineStarts(editor.text);
    const topEntry = Math.min(Math.ceil(diffTop.current / LINE_H), visible.length - 1);
    const position = editor.start ?? { line: editorLines?.visibleToLine[currentPos >= 0 ? currentPos : topEntry] ?? 0, from: 0, to: 0 };
    const line = Math.min(position.line, starts.length - 1);
    const lineEnd = line + 1 < starts.length ? starts[line + 1]! - 1 : editor.text.length;
    const offset = (column: number) => Math.min(starts[line]! + column, lineEnd);
    el.focus({ preventScroll: true });
    el.setSelectionRange(offset(position.from), offset(position.to));
    const entry = editorLines?.lineToVisible[Math.min(line, editorLines.lineToVisible.length - 1)] ?? 0;
    placeLine(scroller, line, entry, diffTop.current);
    setCaretLine(line);
  });

  const { next, prev } = useDiffNavigation(starts, currentPos, goTo, keysEnabled);
  /** Change block that contains the selection (not only its first line). */
  const block = currentPos >= 0 && visibleSelectedK >= 0 && diff.rows.status[visibleSelectedK] !== SAME ? upperBound(starts, currentPos) - 1 : -1;

  const editAt = (side: Side, k: number, from: number, to: number) => {
    const [sideRows, count] = side === "original" ? [diff.rows.orig, diff.left.count] : [diff.rows.mod, diff.right.count];
    onEdit(side, isSource[side] ? { line: alignLinesToView(visible, sideRows, count).visibleToLine[kToV[k]!]!, from, to } : null);
  };

  const jumpToChange = (c: JsonChange) => {
    const k = c.modLine >= 0 ? linesToRowR[c.modLine]! : c.origLine >= 0 ? linesToRowL[c.origLine]! : -1;
    if (k >= 0 && k < kToV.length && kToV[k]! >= 0) goTo(kToV[k]!);
  };

  const widthChars = Math.min(Math.max(diff.left.maxLength, diff.right.maxLength), MAX_RENDER_CHARS + 60);
  const c = diff.counts;
  const json = diff.json;

  const notes = diff.notes.map((n, i) => (
    <p key={i} className={n.level === "warning" ? warningBanner : infoBanner}>
      {n.message}
    </p>
  ));

  return (
    // Dimming on every key press would make the editor flicker.
    <section className={`${resultLayout} ${editor ? "" : "data-[stale=true]:opacity-75"}`} data-stale={stale}>
      {!editor && notes}

      {navHost &&
        createPortal(
          <div className="mr-2">
            <DiffNav onPrev={prev} onNext={next} onJump={(i) => goTo(starts[i]!)} total={starts.length} current={block} noun="Change" emptyText="No changes" />
          </div>,
          navHost,
        )}

      <p id="line-navigation" className="sr-only">
        Use the up and down arrow keys, Home, and End to move between lines, and Enter to edit the selected line.
      </p>

      <div className={resultLayout}>
        <div className={paneLayout}>
          {(["original", "modified"] as const).map((side) => {
            const orig = side === "original";
            const shared = {
              sideText: orig ? "Original" : "Modified",
              fileName: orig ? originalName : modifiedName,
              rows: diff.rows,
              highlights: orig ? diff.hlOrig : diff.hlMod,
              scrollRef: orig ? leftRef : rightRef,
            };
            const sync = orig ? onLeftScroll : onRightScroll;
            return editor?.side === side ? (
              <TextEditor
                key={side}
                {...shared}
                text={editor.text}
                lineRows={editorLines?.lineRows ?? null}
                hlClass={highlightClass[orig ? "orig" : "mod"]}
                caretLine={caretLine}
                onText={editor.onText}
                onCaretLine={setCaretLine}
                onDone={editor.onDone}
                textareaRef={editor.textareaRef}
                onScroll={sync}
              />
            ) : (
              <TextPane
                key={side}
                {...shared}
                side={orig ? "orig" : "mod"}
                lines={orig ? diff.left : diff.right}
                visible={visible}
                kToV={kToV}
                widthChars={widthChars}
                selectedK={visibleSelectedK}
                onSelect={setSelectedK}
                onEdit={(k, from, to) => editAt(side, k, from, to)}
                onScroll={trackDiff(sync)}
              />
            );
          })}
          <ChangeRuler codes={codes} scrollRef={diffRef} rowHeight={LINE_H} />
        </div>

        {json && json.total > 0 && (
          <aside className="workbench-scroll max-h-[clamp(8rem,26vh,14rem)] shrink-0 overflow-auto border-t border-border bg-card" aria-label="Structural changes">
            <Collapsible defaultOpen>
              <h3 className="sticky top-0 z-2 border-b border-border bg-surface-subtle">
                <CollapsibleTrigger
                  render={<Button variant="ghost" size="sm" />}
                  className="group/changes w-full justify-start rounded-none font-semibold hover:bg-muted focus-visible:-outline-offset-2"
                >
                  <ChevronDownIcon className="text-muted-foreground motion-safe:transition-transform group-data-panel-open/changes:rotate-180" aria-hidden />
                  <span>Structural changes</span>
                  <span className="font-normal text-muted-foreground tabular-nums">{json.total.toLocaleString()}</span>
                </CollapsibleTrigger>
              </h3>
              <CollapsibleContent>
                <ol className="divide-y divide-border/70">
                  {json.changes.slice(0, CHANGE_LIST_LIMIT).map((ch, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => jumpToChange(ch)}
                        className="flex w-full flex-wrap items-baseline gap-x-2.5 gap-y-1 px-3 py-1.5 text-left text-xs motion-safe:transition-colors hover:bg-surface-subtle/80 focus-visible:bg-surface-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      >
                        <span className={`w-16 shrink-0 ${ch.kind === "added" ? "text-add" : ch.kind === "removed" ? "text-remove" : "text-change"}`}>
                          {KIND_LABEL[ch.kind]}
                        </span>
                        <code className="min-w-0 font-mono font-medium text-foreground wrap-anywhere">
                          {ch.origPath && ch.modPath && ch.origPath !== ch.modPath ? `${ch.origPath} → ${ch.modPath}` : (ch.modPath ?? ch.origPath)}
                        </code>
                        <span className="flex min-w-0 flex-wrap items-baseline gap-1.5 font-mono">
                          {ch.oldValue !== undefined && (
                            <code className="max-w-72 truncate text-remove">{ch.oldValue}</code>
                          )}
                          {ch.oldValue !== undefined && ch.newValue !== undefined && (
                            <span className="font-sans text-muted-foreground" aria-hidden>
                              →
                            </span>
                          )}
                          {ch.newValue !== undefined && (
                            <code className="max-w-72 truncate text-add">{ch.newValue}</code>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
                {json.total > Math.min(json.changes.length, CHANGE_LIST_LIMIT) && (
                  <p className="border-t border-border bg-surface-subtle/50 px-3 py-2 text-xs text-muted-foreground">
                    Showing {Math.min(json.changes.length, CHANGE_LIST_LIMIT).toLocaleString()} of {json.total.toLocaleString()}. Use{" "}
                    <kbd className={kbdKey}>n</kbd> / <kbd className={kbdKey}>p</kbd> to step through all changes.
                  </p>
                )}
              </CollapsibleContent>
            </Collapsible>
          </aside>
        )}
      </div>

      {/* Below the panes while editing, so a note about half-typed JSON does not move the text. */}
      {editor && notes}

      <p className={`${statusBar} items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-muted-foreground tabular-nums`}>
        <span className="font-medium text-foreground">{diff.identical ? "No differences" : plural(starts.length, "changed block")}</span>
        <Stat kind="add" sign="+" value={c.added} unit="line" />
        <Stat kind="rem" sign="−" value={c.removed} unit="line" />
        <Stat kind="chg" sign="~" value={c.changed} unit="line" />
        <span>{c.unchanged.toLocaleString()} unchanged</span>
        {json && <span>{plural(json.total, "JSON change")}</span>}
        <span className="ml-auto">{Math.round(diffMs).toLocaleString()} ms</span>
      </p>
    </section>
  );
}
