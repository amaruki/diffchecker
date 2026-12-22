import { FolderOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  modeLayout,
  intakeLayout,
  intakeSides,
  introHeading,
  introDescription,
  introLayout,
  errorBanner,
  resultLayout,
  resultPlaceholder,
  spinner,
  page,
  sidesRow,
  warningBanner,
  infoBanner,
} from "../styles";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentProps } from "react";
import { INITIAL_TEXT_STATE, isComparable, textReducer, type TextSlot } from "../../state/textMachine";
import type { ComparisonSnapshot } from "../../state/savedComparisons";
import { unifyLineEndings } from "../../text/lines";
import { areSourceLines, lineAt } from "../../text/pack";
import { readTextFile, TextDecodeError } from "../../text/decode";
import { DEFAULT_TEXT_OPTIONS, type TextDiffOptions, type TextInput } from "../../text/types";
import type { Side } from "../../worker/protocol";
import { TextWorkerClient } from "../../worker/textClient";
import { textSample, type TextSampleKind } from "../samples";
import { plural } from "../summary";
import { TextDiffView } from "./TextDiffView";
import type { LinePosition } from "./TextEditor";
import { EDIT_LIMIT, TextInputPanel } from "./TextInputPanel";
import { TextOptionsBar } from "./TextOptionsBar";
import { Icon } from "../Icon";
import { DropOverlay } from "../DropOverlay";
import { useSavedComparisons } from "../SavedComparisons";

/** The texts a comparison was made from, for its pane names and to tell source lines from formatted ones. */
interface ComparedInput {
  name: string;
  text: string;
}
type ComparedInputs = Record<Side, ComparedInput>;

/** Wait after the last keystroke before comparing again. */
const DEBOUNCE_MS = 250;

function toInput(slot: TextSlot): TextInput {
  return slot.status === "ready" ? { name: slot.fileName, text: slot.text } : { name: null, text: "" };
}

function slotName(slot: TextSlot): string | null {
  return slot.status === "empty" ? null : (slot.fileName ?? "pasted text");
}

function displayName(slot: TextSlot): string {
  if (slot.status === "ready") return slot.fileName ?? "pasted text";
  return slot.status === "empty" ? "(empty)" : slot.fileName;
}

/** The text / JSON comparison mode. Stays mounted while hidden so its inputs survive a mode switch. */
export function TextMode({ active }: { active: boolean }) {
  const [state, dispatch] = useReducer(textReducer, INITIAL_TEXT_STATE);
  const [client, setClient] = useState<TextWorkerClient | null>(null);
  const [workerGeneration, setWorkerGeneration] = useState(0);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [slowRun, setSlowRun] = useState(false);
  const [pendingDebounce, setPendingDebounce] = useState(false);
  const [compared, setCompared] = useState<ComparedInputs | null>(null);
  const [options, setOptions] = useState<TextDiffOptions>(DEFAULT_TEXT_OPTIONS);
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [navHost, setNavHost] = useState<HTMLDivElement | null>(null);
  const pairInput = useRef<HTMLInputElement>(null);
  const readId = useRef(0);
  const requestInputsRef = useRef<Map<number, ComparedInputs>>(new Map());
  /** The side whose pane is an editor while a result is shown. View state only; the comparison does not depend on it. */
  const [editing, setEditing] = useState<{ side: Side; start: LinePosition | null } | null>(null);
  /** How the inputs last changed. Typing continues in the pane when the result appears; a paste or a file shows only the result. */
  const lastInput = useRef<{ how: "type"; side: Side; caret: LinePosition } | { how: "paste" | "file" }>({ how: "file" });
  const originalRef = useRef<HTMLTextAreaElement>(null);
  const modifiedRef = useRef<HTMLTextAreaElement>(null);
  const resultsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onCrash = (message: string) => {
      setWorkerError(message);
      dispatch({ type: "WORKER_CRASHED", error: message });
    };
    const c = new TextWorkerClient((msg) => {
      if (msg.type === "diffed") {
        const inputs = requestInputsRef.current.get(msg.id);
        requestInputsRef.current.delete(msg.id);
        if (inputs) setCompared(inputs);
        dispatch({ type: "DIFF_SUCCEEDED", requestId: msg.id, diff: msg.diff, diffMs: msg.diffMs });
      } else {
        requestInputsRef.current.delete(msg.id);
        dispatch({ type: "DIFF_FAILED", requestId: msg.id, error: msg.message });
      }
    }, onCrash);
    setClient(c);
    return () => {
      requestInputsRef.current.clear();
      c.terminate();
    };
  }, [workerGeneration]);

  useEffect(() => {
    if (!client || workerError || !isComparable(state)) {
      setPendingDebounce(false);
      return;
    }
    setPendingDebounce(true);
    const inputs = { original: toInput(state.original), modified: toInput(state.modified) };
    const names = { original: displayName(state.original), modified: displayName(state.modified) };
    const timer = setTimeout(() => {
      setPendingDebounce(false);
      const id = client.diff(inputs.original, inputs.modified, options);
      requestInputsRef.current.set(id, {
        original: { name: names.original, text: inputs.original.text },
        modified: { name: names.modified, text: inputs.modified.text },
      });
      dispatch({ type: "DIFF_STARTED", requestId: id });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `state.comparison` is deliberately not a dependency: a finished diff must not trigger another.
  }, [client, workerError, state.original, state.modified, options]);

  useEffect(() => {
    if (workerError || state.comparison.status !== "running") {
      setSlowRun(false);
      return;
    }
    const timer = setTimeout(() => setSlowRun(true), 1500);
    return () => clearTimeout(timer);
  }, [workerError, state.comparison.status]);

  const confirmDiscard = (side?: Side) => {
    const slots = side ? [state[side]] : [state.original, state.modified];
    if (!slots.some((slot) => slot.status === "ready" && slot.text)) return true;
    return window.confirm(side ? `Discard the ${side} text? This cannot be undone.` : "Discard the current text? This cannot be undone.");
  };

  const restartEngine = (clearInputs: boolean) => {
    if (clearInputs && !confirmDiscard()) return;
    setWorkerError(null);
    setSlowRun(false);
    setPendingDebounce(false);
    if (clearInputs) {
      dispatch({ type: "CLEARED", side: "original" });
      dispatch({ type: "CLEARED", side: "modified" });
    }
    setWorkerGeneration((g) => g + 1);
  };

  const onText = useCallback((side: Side, text: string, how: "paste" | "type", caret: LinePosition) => {
    lastInput.current = how === "type" ? { how, side, caret } : { how };
    dispatch({ type: "TEXT_EDITED", side, text });
  }, []);
  const onClear = (side: Side) => {
    if (confirmDiscard(side)) dispatch({ type: "CLEARED", side });
  };

  const loadFile = useCallback(async (side: Side, file: File) => {
    const requestId = ++readId.current;
    lastInput.current = { how: "file" };
    dispatch({ type: "FILE_SELECTED", side, fileName: file.name, requestId });
    try {
      dispatch({ type: "FILE_READ_SUCCEEDED", side, requestId, text: await readTextFile(file) });
    } catch (err) {
      const error = err instanceof TextDecodeError ? err.message : `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
      dispatch({ type: "FILE_READ_FAILED", side, requestId, error });
    }
  }, []);

  /** Dropping two files at once fills both sides in order. */
  const onFiles = (side: Side, files: File[]) => {
    const [first, second] = files;
    if (!first || !confirmDiscard(second ? undefined : side)) return;
    if (second) {
      setEditing(null);
      void loadFile("original", first);
      void loadFile("modified", second);
    } else {
      void loadFile(side, first);
    }
  };

  const cmp = state.comparison;
  const shown = cmp.status === "done" ? cmp : cmp.status === "running" ? cmp.previous : null;
  const hasResult = shown !== null;
  const canSwap = state.original.status !== "reading" && state.modified.status !== "reading";

  // Typing moves between the first screen and the pane without losing the cursor, so no key press is lost.
  useLayoutEffect(() => {
    if (!hasResult) {
      if (editing) (editing.side === "original" ? originalRef : modifiedRef).current?.focus();
      setEditing(null);
      setToolsOpen(false);
    } else if (lastInput.current.how === "type") {
      setEditing({ side: lastInput.current.side, start: lastInput.current.caret });
    } else {
      requestAnimationFrame(() => {
        resultsRef.current?.focus({ preventScroll: true });
        if (resultsRef.current?.getClientRects().length) window.scrollTo(0, 0);
      });
    }
    // `editing` is deliberately not a dependency: only a result that appears or disappears moves the cursor.
  }, [hasResult]);

  /** After a whole document is pasted into one empty side, move the cursor to the other empty side. */
  const onPastedWhole = useCallback(
    (side: Side) => {
      const other = side === "original" ? state.modified : state.original;
      if (other.status === "empty") (side === "original" ? modifiedRef : originalRef).current?.focus();
    },
    [state.original, state.modified],
  );

  /** Back to empty editors with the cursor in Original: the next pair is two pastes away. */
  const newComparison = () => {
    if (!confirmDiscard()) return;
    dispatch({ type: "CLEARED", side: "original" });
    dispatch({ type: "CLEARED", side: "modified" });
    requestAnimationFrame(() => originalRef.current?.focus());
  };

  const bothEmpty = state.original.status === "empty" && state.modified.status === "empty";
  /** No result yet: the inputs take the page. */
  const intake = !hasResult;
  const compact = !intake && !editing && !toolsOpen;
  const openEditor = useCallback((side: Side, start: LinePosition | null) => setEditing({ side, start }), []);
  const closeEditor = useCallback(() => {
    setEditing(null);
    // The panes leave with the editor when both texts are equal.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) resultsRef.current?.focus();
    });
  }, []);
  const shownDiff = shown?.diff ?? null;
  const isSource = useMemo((): Record<Side, boolean> => {
    if (!shownDiff || !compared) return { original: false, modified: false };
    const check = (side: Side) => {
      if (shownDiff.format === "text") return true;
      const { text } = compared[side];
      return text.length <= EDIT_LIMIT && areSourceLines(side === "original" ? shownDiff.left : shownDiff.right, text);
    };
    return { original: check("original"), modified: check("modified") };
  }, [shownDiff, compared]);
  /** Types the formatted lines over the source, so the browser's undo can take it back. */
  const formatter = (side: Side): (() => void) | null => {
    if (shownDiff?.format !== "json" || isSource[side]) return null;
    const lines = side === "original" ? shownDiff.left : shownDiff.right;
    if (lines.text.length + lines.count > EDIT_LIMIT) return null;
    return () => {
      const el = (side === "original" ? originalRef : modifiedRef).current;
      if (!el) return;
      el.focus();
      el.select();
      document.execCommand("insertText", false, Array.from({ length: lines.count }, (_, i) => lineAt(lines, i)).join("\n"));
      el.setSelectionRange(0, 0);
    };
  };
  const loadSample = (kind: TextSampleKind) => {
    const pair = textSample(kind);
    onFiles("original", [pair.original, pair.modified]);
  };
  const capture = isComparable(state)
    ? (): ComparisonSnapshot => ({
        mode: "text",
        original: toInput(state.original),
        modified: toInput(state.modified),
        options,
        onlyChanges,
      })
    : undefined;

  const openSaved = (snapshot: ComparisonSnapshot) => {
    if (snapshot.mode !== "text" || !confirmDiscard()) return;
    lastInput.current = { how: "file" };
    setEditing(null);
    setOptions(snapshot.options);
    setOnlyChanges(snapshot.onlyChanges);
    dispatch({ type: "RESTORED", original: snapshot.original, modified: snapshot.modified });
  };

  const saved = useSavedComparisons({
    mode: "text",
    active,
    canOpen: !!client && !workerError,
    capture,
    saveLabel: "Save comparison",
    onOpen: openSaved,
  });

  const stale = cmp.status === "running" || pendingDebounce;
  const shownOriginalName = compared?.original.name ?? displayName(state.original);
  const shownModifiedName = compared?.modified.name ?? displayName(state.modified);

  const panel = (side: Side): ComponentProps<typeof TextInputPanel> => ({
    variant: intake ? "intake" : "strip",
    label: side === "original" ? "Original" : "Modified",
    side,
    slot: state[side],
    onText,
    onFiles,
    onClear,
    editing: editing?.side === side,
    onEdit: (target) => openEditor(target, null),
    onDone: closeEditor,
    onFormat: formatter(side),
    onPastedWhole,
    textareaRef: side === "original" ? originalRef : modifiedRef,
  });

  const editingSlot = editing ? state[editing.side] : null;
  const editor =
    editing && editingSlot?.status === "ready"
      ? {
          ...editing,
          text: unifyLineEndings(editingSlot.text),
          onText: (text: string) => dispatch({ type: "TEXT_EDITED", side: editing.side, text }),
          onDone: closeEditor,
          textareaRef: editing.side === "original" ? originalRef : modifiedRef,
        }
      : null;

  return (
    <div className={intake ? intakeLayout : modeLayout} hidden={!active}>
      {intake ? (
        <div className={introLayout}>
          <div className="min-w-0">
            <h1 className={introHeading}>Compare text &amp; JSON</h1>
            <p className={introDescription}>
              Paste or drop both versions to compare. {options.format === "auto" && "JSON is detected automatically."}
            </p>
          </div>
          {bothEmpty && (
            <Button className="max-sm:w-full" onClick={() => pairInput.current?.click()}>
              <FolderOpenIcon aria-hidden /> Choose both files…
            </Button>
          )}
          <input
            ref={pairInput}
            type="file"
            hidden
            multiple
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              onFiles("original", files);
            }}
          />
        </div>
      ) : (
        <h1 className="sr-only">Text and JSON comparison</h1>
      )}

      {intake && (
        <section className={`${intakeSides} min-[721px]:min-h-80 min-[721px]:flex-1`} aria-label="Inputs">
          <TextInputPanel {...panel("original")} />
          <TextInputPanel {...panel("modified")} />
        </section>
      )}

      <TextOptionsBar
        intake={intake}
        lead={
          <>
            <div ref={setNavHost} className="contents" />
            {!intake && !editing && (
              <Button variant="outline" size="sm" className="ml-auto min-[901px]:hidden" aria-expanded={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)}>
                {toolsOpen ? "Hide tools" : onlyChanges ? "Tools · Filtered" : "Tools"}
              </Button>
            )}
          </>
        }
        compact={compact}
        options={options}
        onChange={setOptions}
        resolved={shown?.diff.format ?? null}
        showFilter={isComparable(state)}
        onlyChanges={onlyChanges}
        onOnlyChangesChange={setOnlyChanges}
        subrow={saved.toolbarSubrow}
        actions={
          <>
            {bothEmpty ? (
              <>
                <Button variant="link" size="sm" onClick={() => loadSample("json")}>
                  JSON sample
                </Button>
                <Button variant="link" size="sm" onClick={() => loadSample("text")}>
                  Text sample
                </Button>
                {saved.historyButton}
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className={intake ? undefined : "min-[721px]:hidden"}
                  onClick={() => dispatch({ type: "SWAPPED" })}
                  disabled={!canSwap}
                  title="Swap Original and Modified"
                >
                  <Icon name="swap" size={14} /> Swap
                </Button>
                {saved.saveActions}
                {saved.historyButton}
                <Button variant="outline" size="sm" onClick={newComparison} title="Clear both sides and paste or drop the next pair">
                  New comparison
                </Button>
              </>
            )}
          </>
        }
      />

      {!intake && (
        <section className={`${sidesRow} bg-surface-subtle ${compact ? "max-[900px]:hidden" : ""}`} aria-label="Inputs">
          <div className="flex min-w-0 items-stretch">
            <TextInputPanel {...panel("original")} />
            <Button
              variant="ghost"
              size="icon-xs"
              className="mr-1 self-center max-[720px]:hidden"
              onClick={() => dispatch({ type: "SWAPPED" })}
              disabled={!canSwap}
              aria-label="Swap Original and Modified"
              title="Swap Original and Modified"
            >
              <Icon name="swap" size={14} />
            </Button>
          </div>
          <TextInputPanel {...panel("modified")} />
        </section>
      )}

      <DropOverlay enabled={active && !saved.isOpen} names={{ original: slotName(state.original), modified: slotName(state.modified) }} onFiles={onFiles} />

      {saved.dialogElement}

      {workerError && (
        <div className={`${errorBanner} items-center justify-between gap-3`} role="alert">
          <span>The text comparison engine stopped: {workerError}</span>
          <Button variant="outline" size="xs" onClick={() => restartEngine(false)}>
            Restart engine
          </Button>
        </div>
      )}

      {cmp.status === "running" && shown && slowRun && (
        <div className={`${infoBanner} items-center justify-between gap-3`} role="status">
          <span className="inline-flex items-center gap-2">
            <span className={spinner} /> Updating comparison…
          </span>
          <Button variant="outline" size="xs" onClick={() => restartEngine(false)}>
            Cancel
          </Button>
        </div>
      )}

      <section
        ref={resultsRef}
        tabIndex={-1}
        className={`${resultLayout} focus:outline-none`}
        aria-label="Text comparison results"
        hidden={cmp.status === "idle" && !hasResult}
      >
        {cmp.status === "running" && !shown && (
          <div className={resultPlaceholder} role="status">
            <span className="inline-flex items-center gap-2">
              <span className={spinner} /> Comparing…
            </span>
            {slowRun && (
              <Button variant="outline" size="xs" onClick={() => restartEngine(true)}>
                Cancel and clear text
              </Button>
            )}
          </div>
        )}
        {cmp.status === "failed" && !workerError && (
          <div className={errorBanner} role="alert">
            {cmp.error}
          </div>
        )}
        {shown &&
          (shown.diff.identical && !editor ? (
            <section className={`${page} wrap-anywhere data-[stale=true]:opacity-75`} data-stale={stale} aria-live="polite">
              <div>
                <h2 className="text-xl font-semibold text-add">No differences found</h2>
                <p className="mt-1 text-sm text-pretty text-muted-foreground">
                  {plural(shown.diff.counts.unchanged, "line")} compared as {shown.diff.format === "json" ? "JSON" : "plain text"}.
                  {shown.diff.rawIdentical ? " The inputs are byte-for-byte identical." : ""}
                </p>
              </div>
              {shown.diff.notes.map((n, i) => (
                <p key={i} className={n.level === "warning" ? warningBanner : infoBanner}>
                  {n.message}
                </p>
              ))}
            </section>
          ) : (
            <TextDiffView
              diff={shown.diff}
              diffMs={shown.diffMs}
              onlyChanges={onlyChanges}
              originalName={shownOriginalName}
              modifiedName={shownModifiedName}
              stale={stale}
              keysEnabled={active && !saved.isOpen}
              editor={editor}
              isSource={isSource}
              onEdit={openEditor}
              navHost={navHost}
            />
          ))}
      </section>
    </div>
  );
}
