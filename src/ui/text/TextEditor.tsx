import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { ROW_STATUS } from "../../core/pack";
import { lineStarts } from "../../text/lines";
import { highlightsAt, type PackedHighlights, type PackedTextRows } from "../../text/pack";
import { upperBound } from "../navigation";
import { paneFrame, paneScroll, paneTitle, sideLabel } from "../styles";
import { GUTTER_W, LINE_H, lineGutter, lineLayout, lineTone, MAX_RENDER_CHARS, renderSegments, TEXT_GAP } from "./TextPane";

/** A place in a source text; `from` and `to` are columns of the same line. */
export interface LinePosition {
  line: number;
  from: number;
  to: number;
}

interface TextEditorProps {
  sideText: string;
  fileName: string;
  /** Line endings are "\n" only, as a textarea reports them. */
  text: string;
  /** Aligned row of each line, or null when the comparison shows other lines than the source. */
  lineRows: Int32Array | null;
  rows: PackedTextRows;
  highlights: PackedHighlights;
  hlClass: string;
  caretLine: number;
  onText: (text: string) => void;
  onCaretLine: (line: number) => void;
  onDone: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}

export function caretLineOf(el: HTMLTextAreaElement, starts: Int32Array): number {
  return upperBound(starts, el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd) - 1;
}

/**
 * One side of the comparison as an editable text. The textarea is as large as its text and lies over
 * the painted lines in one scroll container, so the change colors cannot drift from the characters.
 */
export function TextEditor({
  sideText,
  fileName,
  text,
  lineRows,
  rows,
  highlights,
  hlClass,
  caretLine,
  onText,
  onCaretLine,
  onDone,
  textareaRef,
  scrollRef,
  onScroll,
}: TextEditorProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const starts = lineStarts(text);
  const lineV = useVirtualizer({
    count: starts.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_H,
    overscan: 8,
    useFlushSync: false,
  });

  useLayoutEffect(() => {
    const [el, content, scroller] = [textareaRef.current, contentRef.current, scrollRef.current];
    if (!el || !content || !scroller) return;
    // Tabs and wide characters make a character count unreliable, so measure the text.
    content.style.width = "100%";
    if (el.scrollWidth > el.clientWidth) content.style.width = `${el.scrollWidth + LINE_H}px`;
    // The browser scrolled to the cursor before the textarea grew to fit a paste.
    if (document.activeElement !== el) return;
    const top = caretLineOf(el, lineStarts(text)) * LINE_H;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + LINE_H > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + 2 * LINE_H - scroller.clientHeight;
  }, [text, textareaRef, scrollRef]);

  return (
    // The focus frame lies over the lines, because an outline would be painted under their colors.
    <div
      className={`${paneFrame} relative after:pointer-events-none after:absolute after:inset-0 after:z-3 focus-within:after:border-2 focus-within:after:border-ring`}
    >
      <div className={paneTitle} title={`${sideText} · ${fileName}`}>
        <span className={sideLabel}>{sideText}</span>
        <span className="min-w-0 truncate text-muted-foreground">{fileName}</span>
      </div>
      <div
        className={paneScroll}
        style={{ scrollPaddingLeft: GUTTER_W + TEXT_GAP }}
        ref={scrollRef}
        onScroll={onScroll}
      >
        {/* 16px on small screens, because iOS zooms into a smaller text field. */}
        <div
          ref={contentRef}
          className="relative min-h-full font-mono text-[12.5px] [tab-size:4] max-[900px]:text-base"
          style={{ height: (starts.length + 1) * LINE_H }}
        >
          <div aria-hidden>
            {lineV.getVirtualItems().map(({ index: line, start }) => {
              const k = lineRows?.[line] ?? -1;
              const status = k >= 0 ? ROW_STATUS[rows.status[k]!]! : "same";
              const end = line + 1 < starts.length ? starts[line + 1]! - 1 : text.length;
              return (
                <div
                  key={line}
                  className={`${lineLayout} ${lineTone[status]}`}
                  data-status={status}
                  data-selected={line === caretLine}
                  data-editor-line={line}
                  style={{ top: start, height: LINE_H }}
                >
                  <span className={`${lineGutter} z-2 group-data-[selected=true]:bg-signal-subtle`} style={{ width: GUTTER_W, marginRight: TEXT_GAP }}>
                    {line + 1}
                  </span>
                  {status === "changed" && (
                    <span className="text-transparent">
                      {renderSegments(text.slice(starts[line]!, Math.min(end, starts[line]! + MAX_RENDER_CHARS)), highlightsAt(highlights, k), hlClass)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <textarea
            ref={textareaRef}
            aria-label={`${sideText} text`}
            className="absolute inset-0 z-1 block size-full resize-none overflow-hidden border-0 bg-transparent p-0 whitespace-pre text-foreground outline-none [font:inherit]"
            style={{ lineHeight: `${LINE_H}px`, paddingLeft: GUTTER_W + TEXT_GAP }}
            value={text}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => onText(e.currentTarget.value)}
            onSelect={(e) => onCaretLine(caretLineOf(e.currentTarget, lineStarts(e.currentTarget.value)))}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              onDone();
            }}
          />
        </div>
      </div>
    </div>
  );
}
