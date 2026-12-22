import { Button } from "@/components/ui/button";
import { FolderOpenIcon } from "lucide-react";
import {
  modeLayout,
  intakeLayout,
  intakeSides,
  introHeading,
  introDescription,
  introLayout,
  errorBanner,
  infoBanner,
  resultLayout,
  spinner,
  sidesRow,
} from "./ui/styles";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { setHiddenColumns } from "./core/hiddenColumns";
import { replaceSetAsideRows, swapSetAsideSides } from "./core/setAsideRows";
import type { PackedSheetDiff } from "./core/pack";
import { DEFAULT_OPTIONS, type DiffOptions } from "./core/types";
import { MAX_WORKBOOK_BYTES } from "./core/xlsx/limits";
import { captureWorkbookReport, summarizeWorkbook, type WorkbookReport } from "./core/workbookReport";
import { canSwap, INITIAL_STATE, reducer, type SlotState } from "./state/machine";
import type { ComparisonSnapshot } from "./state/savedComparisons";
import { DiffView } from "./ui/DiffView";
import { DropOverlay } from "./ui/DropOverlay";
import { Icon } from "./ui/Icon";
import { FileDrop } from "./ui/FileDrop";
import { MatchedState } from "./ui/MatchedState";
import { OptionsBar } from "./ui/OptionsBar";
import { useSavedComparisons } from "./ui/SavedComparisons";
import { SavedWorkbookResult } from "./ui/SavedWorkbookResult";
import type { RowsBySide } from "./ui/SetAsideControls";
import { spreadsheetSample } from "./ui/samples";
import { useExpanded } from "./ui/useExpanded";
import { DiffWorkerClient } from "./worker/client";
import type { SheetFilter, SheetSearch, Side, WorkerResponse } from "./worker/protocol";

const ACCEPTED_EXTENSION = /\.(xlsx|xlsm)$/i;

const slotName = (slot: SlotState): string | null => (slot.status === "empty" ? null : slot.fileName);

/** What a load means for the options that describe the content of the files. */
type LoadIntent =
  /** The same files again: keep everything. */
  | { kind: "reload" }
  /** Another file on one side: its set-aside row numbers no longer apply. */
  | { kind: "replace" }
  | { kind: "newPair" }
  | { kind: "restored"; options: DiffOptions; onlyDiffs: boolean };

/** The .xlsx comparison mode. Stays mounted while hidden so loaded files survive a mode switch. */
export function SpreadsheetMode({ active }: { active: boolean }) {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const [client, setClient] = useState<DiffWorkerClient | null>(null);
  const [workerGeneration, setWorkerGeneration] = useState(0);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [slowRun, setSlowRun] = useState(false);
  const [options, setOptions] = useState<DiffOptions>(DEFAULT_OPTIONS);
  const [requestedOptions, setRequestedOptions] = useState<DiffOptions | null>(null);
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const [changedColumnsOnly, setChangedColumnsOnly] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<{ key: string; report: WorkbookReport } | null>(null);
  const [loadedFromHistory, setLoadedFromHistory] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const newPairInput = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const readVersion = useRef<Record<Side, number>>({ original: 0, modified: 0 });
  const pendingReloadRef = useRef<Array<[Side, File]> | null>(null);

  useEffect(() => {
    const onResponse = (msg: WorkerResponse): void => {
      switch (msg.type) {
        case "load-progress":
          dispatch({ type: "PARSE_PROGRESS", side: msg.side, requestId: msg.id, percent: msg.percent });
          break;
        case "loaded":
          dispatch({ type: "PARSE_SUCCEEDED", side: msg.side, requestId: msg.id, workbook: msg.workbook, parseMs: msg.parseMs });
          break;
        case "load-error":
          dispatch({ type: "PARSE_FAILED", side: msg.side, requestId: msg.id, error: msg.message });
          break;
        case "diffed":
          dispatch({ type: "DIFF_SUCCEEDED", requestId: msg.id, diff: msg.diff, diffMs: msg.diffMs });
          break;
        case "diff-error":
          dispatch({ type: "DIFF_FAILED", requestId: msg.id, error: msg.message });
          break;
      }
    };
    const onCrash = (message: string): void => {
      setWorkerError(message);
      dispatch({ type: "WORKER_CRASHED", error: message });
    };
    const c = new DiffWorkerClient(onResponse, onCrash);
    setClient(c);
    return () => c.terminate();
  }, [workerGeneration]);

  const origWb = state.original.status === "ready" ? state.original.workbook : null;
  const modWb = state.modified.status === "ready" ? state.modified.workbook : null;
  /** Changes when either workbook changes, not when only options do: a new pair opens on its first difference. */
  const pairKey = useMemo(() => ({}), [origWb, modWb]);

  useEffect(() => {
    if (!client || workerError || !origWb || !modWb) return;
    setRequestedOptions(options);
    dispatch({ type: "DIFF_STARTED", requestId: client.diff(options) });
  }, [client, workerError, origWb, modWb, options]);

  const isBusy =
    !workerError && (state.comparison.status === "running" || state.original.status === "parsing" || state.modified.status === "parsing");
  useEffect(() => {
    if (!isBusy) {
      setSlowRun(false);
      return;
    }
    const timer = setTimeout(() => setSlowRun(true), 1500);
    return () => clearTimeout(timer);
  }, [isBusy]);

  /** Hidden columns and set-aside rows describe one pair; on unrelated files they would silently skip data. */
  const includeEverything = useCallback(
    () =>
      setOptions((o) => (o.hiddenColumns.length + o.setAsideRows.length === 0 ? o : { ...o, hiddenColumns: [], setAsideRows: [] })),
    [],
  );
  const includeAllRows = useCallback(
    (side: Side) =>
      setOptions((o) =>
        o.setAsideRows.some((r) => r.side === side) ? { ...o, setAsideRows: o.setAsideRows.filter((r) => r.side !== side) } : o,
      ),
    [],
  );

  /**
   * Read every file first, then mark all sides as parsing in the same tick. Marking one side
   * before the other file is read would let a fast parse compare the new Original with the old Modified.
   */
  const loadFiles = useCallback(
    async (entries: Array<[Side, File]>, intent: LoadIntent) => {
      if (!client || workerError) return;
      setExpanded(false);
      setToolsOpen(false);
      setSampleError(null);
      setSavedResult(null);
      const read = await Promise.all(
        entries.map(async ([side, file]) => {
          const version = ++readVersion.current[side];
          const entry = { side, name: file.name, version };
          if (!ACCEPTED_EXTENSION.test(file.name)) return { ...entry, error: "Choose an .xlsx or .xlsm file." };
          if (file.size > MAX_WORKBOOK_BYTES) {
            return {
              ...entry,
              error: `The file is ${(file.size / 1024 / 1024).toFixed(0)} MB. The limit is ${MAX_WORKBOOK_BYTES / 1024 / 1024} MB.`,
            };
          }
          try {
            const buffer = await file.arrayBuffer();
            return { ...entry, buffer, source: file };
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            return { ...entry, error: `The browser could not read the file (${detail}).` };
          }
        }),
      );
      const current = read.filter(({ side, version }) => readVersion.current[side] === version);
      if (current.length === 0) return;
      // Change options in the same tick as the files, or the old pair would be compared once more.
      if (intent.kind === "restored") {
        if (current.length !== read.length) return;
        setOptions(intent.options);
        setOnlyDiffs(intent.onlyDiffs);
      } else if (intent.kind === "newPair") {
        includeEverything();
      } else if (intent.kind === "replace") {
        for (const { side } of current) includeAllRows(side);
      }
      setLoadedFromHistory(intent.kind === "restored");
      for (const entry of current) {
        const { side, name } = entry;
        if ("buffer" in entry) {
          dispatch({ type: "FILE_SELECTED", side, fileName: name, requestId: client.load(side, name, entry.buffer), source: entry.source });
        } else {
          client.clear(side);
          dispatch({ type: "FILE_REJECTED", side, fileName: name, error: entry.error });
        }
      }
    },
    [client, workerError, includeEverything, includeAllRows],
  );

  /** Dropping or choosing two files at once fills both slots in order. */
  const onFiles = useCallback(
    (side: Side, files: File[]) => {
      const [first, second] = files;
      if (first && second) {
        void loadFiles(
          [
            ["original", first],
            ["modified", second],
          ],
          { kind: "newPair" },
        );
      } else if (first) {
        void loadFiles([[side, first]], { kind: "replace" });
      }
    },
    [loadFiles],
  );

  const onClear = (side: Side) => {
    if (state[side === "original" ? "modified" : "original"].status === "empty") includeEverything();
    includeAllRows(side);
    readVersion.current[side]++;
    setLoadedFromHistory(false);
    if (!workerError) client?.clear(side);
    dispatch({ type: "FILE_CLEARED", side });
  };

  /** Respawn the worker to recover from a crash or cancel a hung parse/diff. */
  const restartEngine = useCallback(
    (reloadReadySources: boolean) => {
      const toReload: Array<[Side, File]> = [];
      if (reloadReadySources) {
        if ((state.original.status === "ready" || state.original.status === "parsing") && state.original.source) {
          toReload.push(["original", state.original.source]);
        }
        if ((state.modified.status === "ready" || state.modified.status === "parsing") && state.modified.source) {
          toReload.push(["modified", state.modified.source]);
        }
      }
      readVersion.current.original++;
      readVersion.current.modified++;
      if (state.original.status !== "empty") dispatch({ type: "FILE_CLEARED", side: "original" });
      if (state.modified.status !== "empty") dispatch({ type: "FILE_CLEARED", side: "modified" });
      if (toReload.length === 0) includeEverything();
      pendingReloadRef.current = toReload.length > 0 ? toReload : null;
      setWorkerError(null);
      setSlowRun(false);
      setWorkerGeneration((g) => g + 1);
    },
    [state.original, state.modified, includeEverything],
  );

  useEffect(() => {
    if (!client || workerError || !pendingReloadRef.current) return;
    const entries = pendingReloadRef.current;
    pendingReloadRef.current = null;
    void loadFiles(entries, { kind: "reload" });
  }, [client, workerError, loadFiles]);

  /** "New comparison…": two files replace both sides; one file starts a new pair as Original. */
  const startNewPair = (files: File[]) => {
    if (files.length === 0) return;
    if (files.length === 1) {
      onClear("modified");
      includeEverything();
    }
    onFiles("original", files);
  };

  const swap = () => {
    if (!client || workerError || !canSwap(state)) return;
    // Invalidate any in-flight file reads so a slow read cannot overwrite the swapped slot.
    readVersion.current.original++;
    readVersion.current.modified++;
    client.swap();
    setOptions((o) => (o.setAsideRows.length === 0 ? o : { ...o, setAsideRows: swapSetAsideSides(o.setAsideRows) }));
    dispatch({ type: "SWAPPED" });
  };

  const loadSample = async () => {
    if (workerError) return;
    setSampleError(null);
    const originalVersion = ++readVersion.current.original;
    const modifiedVersion = ++readVersion.current.modified;
    try {
      const pair = await spreadsheetSample();
      if (originalVersion !== readVersion.current.original || modifiedVersion !== readVersion.current.modified) return;
      onFiles("original", [pair.original, pair.modified]);
    } catch (err) {
      if (originalVersion !== readVersion.current.original || modifiedVersion !== readVersion.current.modified) return;
      setSampleError(err instanceof Error ? err.message : String(err));
    }
  };

  const cmp = state.comparison;
  const shown = cmp.status === "done" ? cmp : cmp.status === "running" ? cmp.previous : null;
  // With parts left out the result view stays, because it holds the controls that bring them back.
  const isMatched = !!shown && shown.diff.identical && options.hiddenColumns.length + options.setAsideRows.length === 0;
  const isExpanded = active && expanded && !!shown && !isMatched && !savedResult;
  const compact = shown && !isMatched && !toolsOpen;
  const exitExpanded = useCallback(() => setExpanded(false), []);
  useExpanded(resultRef, isExpanded, exitExpanded);
  const onSearch = useCallback(
    (search: SheetSearch) =>
      client && !workerError ? client.search(search) : Promise.reject(new Error("The comparison engine is not running.")),
    [client, workerError],
  );
  const onFilter = useCallback(
    (filter: SheetFilter) =>
      client && !workerError ? client.filter(filter) : Promise.reject(new Error("The comparison engine is not running.")),
    [client, workerError],
  );
  const onHiddenColumnsChange = (sheet: PackedSheetDiff, columns: number[]) =>
    setOptions((o) => ({ ...o, hiddenColumns: setHiddenColumns(o.hiddenColumns, sheet.origName, sheet.modName, columns) }));
  const onSetAsideRowsChange = (sheet: PackedSheetDiff, rows: RowsBySide) =>
    setOptions((o) => {
      const original = replaceSetAsideRows(o.setAsideRows, "original", sheet.origName, rows.original);
      return { ...o, setAsideRows: replaceSetAsideRows(original, "modified", sheet.modName, rows.modified) };
    });
  const comparisonOptions = {
    options,
    onChange: setOptions,
    onlyDiffs,
    onOnlyDiffsChange: setOnlyDiffs,
    changedColumnsOnly,
    onChangedColumnsOnlyChange: setChangedColumnsOnly,
  };
  const intake = !shown && cmp.status !== "failed";
  const empty = state.original.status === "empty" && state.modified.status === "empty";
  const intakeStatus = () => {
    if (state.original.status === "failed" || state.modified.status === "failed") return "Replace the invalid file to continue.";
    if (state.original.status === "empty") return "Add the original workbook to compare.";
    if (state.modified.status === "empty") return "Add the modified workbook to compare.";
    return origWb && modWb ? "Comparing workbooks…" : "Reading files locally. Comparison starts automatically.";
  };
  const originalSource = state.original.status === "ready" ? state.original.source : undefined;
  const modifiedSource = state.modified.status === "ready" ? state.modified.source : undefined;
  const captureSources =
    !savedResult && originalSource && modifiedSource
      ? (): ComparisonSnapshot => ({
          mode: "sheet",
          original: originalSource,
          modified: modifiedSource,
          options,
          onlyDiffs,
        })
      : undefined;
  const captureResult =
    !savedResult && cmp.status === "done" && options === requestedOptions && origWb && modWb
      ? (): ComparisonSnapshot => ({ mode: "sheet", report: captureWorkbookReport(cmp.diff, origWb, modWb, options) })
      : undefined;

  const openSaved = (snapshot: ComparisonSnapshot, key: string) => {
    if (snapshot.mode !== "sheet") return;
    if ("report" in snapshot) {
      setSavedResult({ key, report: snapshot.report });
      return;
    }
    setSavedResult(null);
    return loadFiles(
      [
        ["original", snapshot.original],
        ["modified", snapshot.modified],
      ],
      { kind: "restored", options: snapshot.options, onlyDiffs: snapshot.onlyDiffs },
    );
  };

  const saved = useSavedComparisons({
    mode: "sheet",
    active,
    canOpen: !!client && !workerError,
    capture: captureResult,
    captureSources,
    saveLabel: loadedFromHistory ? "Save compact copy" : "Save result",
    onOpen: openSaved,
    onDeleted: (key) => setSavedResult((cur) => (cur?.key === key ? null : cur)),
  });

  return (
    <div className={modeLayout} hidden={!active}>
      <DropOverlay
        enabled={active && !saved.isOpen && !workerError && !isExpanded}
        names={{ original: slotName(state.original), modified: slotName(state.modified) }}
        onFiles={onFiles}
      />

      {!savedResult && (
        <>
          {intake ? (
            <div className={intakeLayout}>
              <div className={introLayout}>
                <div>
                  <h1 ref={headingRef} tabIndex={-1} className={`${introHeading} focus:outline-none`}>
                    Compare spreadsheets
                  </h1>
                  <p id="workbook-pair-order" className={introDescription}>
                    Choose or drop two Excel files. The first file is the original.
                  </p>
                </div>
                {empty && (
                  <Button className="max-sm:w-full" disabled={!!workerError} aria-describedby="workbook-pair-order" onClick={() => newPairInput.current?.click()}>
                    <FolderOpenIcon aria-hidden /> Choose both files…
                  </Button>
                )}
              </div>

              <section className={intakeSides} aria-label="Workbooks">
                <FileDrop variant="intake" label="Original" side="original" slot={state.original} onFiles={onFiles} onClear={onClear} />
                <FileDrop variant="intake" label="Modified" side="modified" slot={state.modified} onFiles={onFiles} onClear={onClear} />
              </section>
              {!empty && !workerError && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="inline-flex items-center text-sm text-muted-foreground" role="status">
                    {isBusy && <span className={spinner} />}
                    {intakeStatus()}
                  </p>
                  {slowRun && isBusy && (
                    <Button variant="outline" size="sm" onClick={() => restartEngine(false)}>Cancel and clear files</Button>
                  )}
                  {!isBusy && canSwap(state) && (
                    <Button variant="ghost" size="sm" onClick={swap}>
                      <Icon name="swap" size={14} /> Swap
                    </Button>
                  )}
                </div>
              )}
              {sampleError && <p className="text-sm text-remove" role="alert">{sampleError}</p>}
              <OptionsBar
                intake
                {...comparisonOptions}
                actions={
                  <>
                    {empty && (
                      <Button variant="link" size="sm" disabled={!!workerError} onClick={() => void loadSample()}>
                        Try sample workbooks
                      </Button>
                    )}
                    {saved.historyButton}
                  </>
                }
              />
            </div>
          ) : (
            <>
              <h1 ref={headingRef} tabIndex={-1} className="sr-only">
                Spreadsheet comparison
              </h1>

              <div className={compact ? "hidden min-[901px]:contents" : "contents"}>
                <OptionsBar
                  {...comparisonOptions}
                  subrow={saved.toolbarSubrow}
                  actions={
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-[721px]:hidden"
                        onClick={swap}
                        disabled={!!workerError || !canSwap(state)}
                        title="Swap Original and Modified"
                      >
                        <Icon name="swap" size={14} /> Swap
                      </Button>
                      {saved.saveActions}
                      {saved.historyButton}
                      <Button variant="outline" size="sm" disabled={!!workerError} onClick={() => newPairInput.current?.click()} title="Choose the next two workbooks in one dialog">
                        New comparison…
                      </Button>
                    </>
                  }
                />
              </div>
            </>
          )}
        </>
      )}

      {saved.dialogElement}

      {savedResult ? (
        <SavedWorkbookResult
          key={savedResult.key}
          report={savedResult.report}
          onBack={() => {
            setSavedResult(null);
            requestAnimationFrame(() => headingRef.current?.focus());
          }}
          onOpenHistory={saved.openHistory}
        />
      ) : (
        <>
          <input
            ref={newPairInput}
            type="file"
            accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              startNewPair(files);
            }}
          />

          <div
            ref={resultRef}
            className={isExpanded ? "fixed inset-0 z-40 flex min-w-0 flex-col overflow-auto bg-background" : intake ? "contents" : resultLayout}
          >
            {workerError && (
              <div className={`${errorBanner} items-center justify-between gap-3`} role="alert">
                <span>The comparison engine stopped: {workerError}</span>
                <Button variant="outline" size="xs" onClick={() => restartEngine(true)}>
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

            <div ref={setToolsHost} className="contents" />

            {!intake && (
              <section className={`${sidesRow} bg-surface-subtle ${compact ? "max-[900px]:hidden" : ""}`} aria-label="Workbooks">
                <div className="flex min-w-0 items-stretch">
                  <FileDrop variant="strip" label="Original" side="original" slot={state.original} onFiles={onFiles} onClear={onClear} />
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="mr-1 self-center max-[720px]:hidden"
                    onClick={swap}
                    disabled={!!workerError || !canSwap(state)}
                    aria-label="Swap Original and Modified"
                    title="Swap Original and Modified"
                  >
                    <Icon name="swap" size={14} />
                  </Button>
                </div>
                <FileDrop variant="strip" label="Modified" side="modified" slot={state.modified} onFiles={onFiles} onClear={onClear} />
              </section>
            )}

            <section className={resultLayout} aria-label="Spreadsheet results" hidden={intake}>
              {cmp.status === "failed" && !workerError && (
                <div className={errorBanner} role="alert">
                  {cmp.error}
                </div>
              )}
              {shown &&
                origWb &&
                modWb &&
                (isMatched ? (
                  <div className="workbench-scroll min-h-0 flex-1 overflow-auto">
                    <MatchedState summary={summarizeWorkbook(shown.diff, origWb, modWb, options)} />
                  </div>
                ) : (
                  <DiffView
                    key={pairKeyId(pairKey)}
                    diff={shown.diff}
                    original={origWb}
                    modified={modWb}
                    options={options}
                    onlyDiffs={onlyDiffs}
                    changedColumnsOnly={changedColumnsOnly}
                    diffMs={shown.diffMs}
                    stale={cmp.status === "running"}
                    keysEnabled={active && !saved.isOpen}
                    toolsHost={toolsHost}
                    toolsOpen={toolsOpen}
                    onToolsChange={setToolsOpen}
                    onOnlyDiffsChange={setOnlyDiffs}
                    onHiddenColumnsChange={onHiddenColumnsChange}
                    onSetAsideRowsChange={onSetAsideRowsChange}
                    onSearch={onSearch}
                    onFilter={onFilter}
                    expanded={isExpanded}
                    onExpandedChange={setExpanded}
                  />
                ))}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/** Stable small id per pair object, for use as a React key. */
const pairIds = new WeakMap<object, number>();
let nextPairId = 1;
function pairKeyId(pair: object): number {
  let id = pairIds.get(pair);
  if (id === undefined) pairIds.set(pair, (id = nextPairId++));
  return id;
}
