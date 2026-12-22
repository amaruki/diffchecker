import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { intakeHeader, sideLabel, spinner } from "../styles";
import { useId, useMemo, useRef, type RefObject } from "react";
import { lineStarts } from "../../text/lines";
import type { TextSlot } from "../../state/textMachine";
import { Icon } from "../Icon";
import { plural } from "../summary";
import { caretLineOf, type LinePosition } from "./TextEditor";
import type { Side } from "../../worker/protocol";

/** Above this many characters the text is shown as a summary instead of an editable textarea. */
export const EDIT_LIMIT = 1_000_000;

/** "intake": tall editor until there is a result. "strip": one line above the pane that shows the text. */
export type TextPanelVariant = "intake" | "strip";

interface TextInputPanelProps {
  variant: TextPanelVariant;
  label: string;
  side: Side;
  slot: TextSlot;
  /** `caret` is where the cursor is after the change. */
  onText: (side: Side, text: string, how: "paste" | "type", caret: LinePosition) => void;
  onFiles: (side: Side, files: File[]) => void;
  onClear: (side: Side) => void;
  /** True while the pane below the strip is an editor. */
  editing: boolean;
  onEdit: (side: Side) => void;
  onDone: () => void;
  /** Replaces the source with the formatted JSON of the result; null when that changes nothing. */
  onFormat: (() => void) | null;
  /** Called after a paste that filled this editor while it was empty. */
  onPastedWhole: (side: Side) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

function lineCount(text: string): number {
  let n = text === "" ? 0 : 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

export function TextInputPanel({
  variant,
  label,
  side,
  slot,
  onText,
  onFiles,
  onClear,
  editing,
  onEdit,
  onDone,
  onFormat,
  onPastedWhole,
  textareaRef,
}: TextInputPanelProps) {
  const editorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  /** Set by onPaste into an empty editor, read by the onChange that follows it. */
  const pastedWhole = useRef(false);
  const text = slot.status === "ready" ? slot.text : "";
  const tooLarge = text.length > EDIT_LIMIT;
  const editable = slot.status !== "failed" && !tooLarge;
  const readyName = slot.status === "ready" ? (slot.fileName ?? "Pasted text") : undefined;
  const lines = useMemo(() => lineCount(text), [text]);
  const readyMeta = slot.status === "ready" ? `${plural(lines, "line")} · ${plural(text.length, "char")}` : undefined;
  const readyTitle = readyName && readyMeta ? `${readyName} · ${readyMeta}` : undefined;
  const browse = () => inputRef.current?.click();

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      hidden
      multiple
      onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = "";
        if (files.length > 0) onFiles(side, files);
      }}
    />
  );

  if (variant === "strip") {
    return (
      <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-0.5 data-invalid:bg-remove-tint/50" data-invalid={slot.status === "failed" || undefined}>
        <span className={sideLabel}>
          {label}
        </span>

        <div className="flex min-w-0 flex-1 items-baseline gap-2 text-[13px]" title={readyTitle}>
          {slot.status === "ready" && (
            <>
              <strong className="min-w-0 truncate font-medium text-foreground">{readyName}</strong>
              <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">{readyMeta}</span>
            </>
          )}
          {slot.status === "reading" && (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground" role="status">
              <span className={spinner} /> Reading {slot.fileName}…
            </span>
          )}
          {slot.status === "failed" && (
            <span className="truncate text-remove" role="alert">
              {slot.fileName}: {slot.error}
            </span>
          )}
          {slot.status === "empty" && <span className="text-muted-foreground">(empty)</span>}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {editing ? (
            <>
              {onFormat && (
                <Button variant="ghost" size="xs" onClick={onFormat} title="Replace this text with the formatted JSON of the comparison, in the key order shown">
                  Format
                </Button>
              )}
              <Button variant="outline" size="xs" onClick={onDone} title="Close the editor (Escape)">
                Done
              </Button>
            </>
          ) : (
            <span title={tooLarge ? `This text has more than ${EDIT_LIMIT.toLocaleString()} characters, so it cannot be edited here` : `Edit ${label.toLowerCase()} text, or double-click a line`}>
              <Button variant="ghost" size="xs" disabled={tooLarge} onClick={() => onEdit(side)} aria-label={`Edit ${label.toLowerCase()} text`}>
                Edit
              </Button>
            </span>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={browse}
            aria-label={`Open file for ${label.toLowerCase()} text`}
            title={`Open file for ${label.toLowerCase()} text`}
          >
            Open
          </Button>
          {slot.status !== "empty" && (
            <Button variant="ghost" size="icon-xs" onClick={() => onClear(side)} aria-label={`Clear ${label}`} title={`Clear ${label}`}>
              <Icon name="close" size={14} />
            </Button>
          )}
        </div>
        {fileInput}
      </div>
    );
  }

  return (
    // Drops are handled by the page-wide DropOverlay, which covers this panel during a file drag.
    <Field
      className="min-h-0 gap-0 bg-card"
      data-invalid={slot.status === "failed" || undefined}
    >
      <div className={intakeHeader}>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {editable ? (
            <FieldLabel htmlFor={editorId} className="text-sm font-semibold">
              {label}
            </FieldLabel>
          ) : (
            <span className={sideLabel}>
              {label}
            </span>
          )}
          {slot.status === "ready" && (
            <span className="truncate text-xs font-normal text-muted-foreground tabular-nums" title={readyTitle}>
              {slot.fileName ? `${slot.fileName} · ` : ""}
              {readyMeta}
            </span>
          )}
          {slot.status === "reading" && (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground wrap-anywhere" role="status">
              <span className={spinner} /> Reading {slot.fileName}…
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={browse}
            aria-label={`Open file for ${label.toLowerCase()} text`}
            title={`Open file for ${label.toLowerCase()} text`}
          >
            Open file…
          </Button>
          {slot.status !== "empty" && (
            <Button variant="ghost" size="icon-xs" onClick={() => onClear(side)} aria-label={`Clear ${label}`} title={`Clear ${label}`}>
              <Icon name="close" size={14} />
            </Button>
          )}
        </div>
      </div>

      {slot.status === "failed" ? (
        <p className="min-h-20 p-3.5 text-xs text-remove wrap-anywhere" role="alert">
          <strong className="font-medium">{slot.fileName}</strong>: {slot.error}
        </p>
      ) : tooLarge ? (
        <p className="min-h-20 p-3.5 text-xs text-muted-foreground wrap-anywhere">
          This text is too large to edit inline ({text.length.toLocaleString()} characters). It is still compared in full.
        </p>
      ) : (
        <Textarea
          id={editorId}
          ref={textareaRef}
          className="workbench-scroll resize-none rounded-none border-0 bg-card px-3.5 py-3 font-mono text-base leading-relaxed shadow-none sm:text-sm focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring min-h-36 flex-1"
          value={text}
          placeholder={`Paste ${side} text or JSON…`}
          spellCheck={false}
          wrap="off"
          disabled={slot.status === "reading"}
          autoCapitalize="off"
          autoComplete="off"
          onPaste={() => {
            pastedWhole.current = text === "";
          }}
          onChange={(e) => {
            const el = e.currentTarget;
            const starts = lineStarts(el.value);
            const line = caretLineOf(el, starts);
            const column = el.selectionEnd - starts[line]!;
            onText(side, el.value, pastedWhole.current ? "paste" : "type", { line, from: column, to: column });
            if (pastedWhole.current) onPastedWhole(side);
            pastedWhole.current = false;
          }}
        />
      )}

      {fileInput}
    </Field>
  );
}
