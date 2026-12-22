# Architecture & Technical Reference

This document details the internal design, worker communication model, state machines, security boundaries, benchmarks, and known technical debt of **Diffcheck**.

## Module Layout

```text
src/core/      Pure spreadsheet logic, no DOM: parse, format (number formats), normalize, hash, idTable, intern, align, valueHash, packedRows, signatureRows, diffSheet, diffWorkbook, pack, workbookReport, hiddenColumns, setAsideRows, searchGrid, filterRows
src/core/xlsx/ Streaming .xlsx reader: limits, zip, xml, styles, sharedStrings, sharedFormula, sheet
src/text/      Pure text & JSON logic: lines, lineIds, inline (word diff), json, diffText, pack, decode, view
src/worker/    Web Workers (diff.worker.ts, parse.worker.ts, block.worker.ts, text.worker.ts); typed protocols; main-thread clients
src/state/     Explicit state machines (machine.ts, textMachine.ts) and browser persistence (IndexedDB / localStorage / gzip report encoding)
src/ui/        Spreadsheet UI components, plus navigation.ts and scrollSync.ts shared by both modes
src/ui/text/   Text & JSON UI: TextMode, TextInputPanel, TextOptionsBar, TextDiffView, TextPane, TextEditor
src/App.tsx    Shell with mode tabs; both modes stay mounted so switching modes preserves loaded files
tests/         Bun test suites
scripts/       Sample generator (make-samples.ts) and headless Chromium smoke test (smoke-test.ts)
```

## Core Design Principles

- **The worker owns parsing and diffing.** Each mode delegates heavy parsing and diff computation to a dedicated Web Worker (`src/worker/diff.worker.ts` and `src/worker/text.worker.ts`). In spreadsheet mode, the worker keeps the parsed workbooks in memory so changing comparison options re-runs only the diff.
- **Streaming parse into packed grids.** Each worksheet inflates in small chunks (`DecompressionStream`), passes through a tokenizer (`src/core/xlsx/xml.ts`), and goes straight into a `PackedGrid`. No step holds a whole sheet's XML, which can exceed V8's string limit, or one object per cell. SheetJS supplies only the number formatter and address helpers.
- **Zero-copy packed transfer.** `structuredClone` of 600k cell objects takes ~2 s in V8 (roughly half on the main thread). Instead, sheets and diff results are typed arrays (transferred zero-copy) plus one concatenated string per field (`src/core/pack.ts`). The diff engine decodes one row at a time from the same encoding.
- **Display text on demand.** A grid stores raw values and a number format index. `cellText` formats a cell only when the UI reads it.
- **Hidden columns are a comparison option.** `withoutColumns` (`src/core/hiddenColumns.ts`) gives the diff engine a sheet without them, so signatures, alignment, and counts all ignore them. Only key-column matching still reads the full row. They are stored per sheet name and reset when a new pair is loaded.
- **Set-aside rows are a comparison option.** `withoutRows` (`src/core/setAsideRows.ts`) moves the remaining rows up, so every matching mode pairs them again, and maps the result back to the row numbers of the file. They are stored per file and sheet name: they follow the file when the sides are swapped, and reset when that file is replaced.
- **Search runs in the worker.** `searchGrid` scans the joined raw text once per side, then checks the displayed text only of cells whose number format can change it. The main thread turns the matching cell indexes into stops in display order.
- **The filter only changes what is shown.** `filterRows` runs in the worker and returns one mark per row and side. The main thread combines the marks with the aligned rows, so the diff, its counts, and later changes to the options do not need a new filter run.
- **Progress counts inflated bytes.** `parseWorkbook` divides the bytes inflated so far by the sizes the ZIP directory declares for the styles, strings, and sheets. The worker sends a message only when the whole percentage changes. `percent` is null for a file that waits for its turn.
- **Column widths come from a sample.** `columnWidths` (`src/ui/columnWidths.ts`) measures at most 300 rows per side and 2,000 changed cells, so a longer value outside the sample is cut in its cell. The bar above the grid shows it in full.
- **The text editor lies over painted lines.** `TextEditor` puts a transparent textarea and the colored lines in one scroll container, so they cannot drift apart. `alignLinesToView` (`src/text/view.ts`) maps its lines to the rows of the other pane for scrolling. Formatted JSON has no such map, so its source shows without change colors until **Format** makes both texts equal.
- **Two files parse at once.** When a second file from 512 KB to 64 MB arrives during a parse, the diff worker gives it to `src/worker/parse.worker.ts`. The result still takes effect in request order. Larger files parse one after the other to limit peak memory. `XlsxPackage.readText` yields to the message queue every 30 ms, because the second worker cannot start while its parent is busy.
- **Alignment works on ids.** Equal rows or lines get the same integer. `IdTable` (`src/core/idTable.ts`) hashes and compares them in place in the packed text, without a string per row. Every hash match is confirmed by content, so collisions cannot hide differences. Alignment (`src/core/align.ts`) then uses unique ids and a longest-increasing-subsequence (patience diff) pass rather than quadratic nested loops.
- **Two row comparisons, one contract.** `RowComparison` has a packed implementation (`src/core/packedRows.ts`), which serves every sheet that a file produces, under every option. A second one builds a signature string per row (`src/core/signatureRows.ts`) for sheets without a packed grid, which only tests create. A change to the rules in `normalize.ts` must also be made in `packedRows.ts`; `tests/packedRows.test.ts` compares both on random sheets under every combination of options.
- **One sheet parses on several cores.** `readBlocks` (`src/core/xlsx/sheetBlocks.ts`) inflates a sheet and cuts it before a `<row` into blocks of 4 MB. `src/worker/blockPool.ts` gives the blocks to up to six workers, at most half of the cores per file, when the sheet has 12 MB of XML or more. Smaller sheets use the same code in the parsing thread. The blocks are joined in order, and shared formulas from earlier blocks are filled in at the join.
- **Irregular sheets are read twice.** Block parsing accepts only what it can read exactly: numbered rows in order, no prefix on element names, complete XML. Any failure, including a stopped worker, makes `parseSheet` (`src/core/parse.ts`) read the sheet again as a whole. That second read gives the result or the message for the user, so block parsing needs no messages of its own.
- **Ordinary rows are read from bytes.** `RowReader` (`src/core/xlsx/rowReader.ts`) copies values from the UTF-8 bytes into the grid without a string per cell. It rejects a row that holds any other form, such as a shared formula, an error value or an escape. That row goes through `XmlScanner` and `SheetHandler`. Tests check that both routes give the same grid.
- **Block buffers are reused.** `Scratch` and the spare buffers in `readBlocks` exist because workers that allocate memory for every block slow each other down.
- **Value hashes come with the grid.** `RowReader` hashes each value while it copies it, with the seed of the thread that compares. `valueHash.ts` holds the rules. When letter case or spaces are ignored, `packedRows.ts` hashes the values again and keeps the result until the grid is released.
- **Virtualized panes.** `@tanstack/react-virtual` virtualizes rows and columns in both panes (`DiffGrid` and `TextPane`), keeping scroll interactions responsive on large files. `GridRow` is memoized, so a scroll step formats only the rows that enter the view.

## State Machines

### Spreadsheet Mode (`src/state/machine.ts`)

File slots (`Original` and `Modified` each have one). States: `empty`, `parsing`, `ready`, `failed`.

| From | Event | Actor | Guard | To |
|---|---|---|---|---|
| any | `FILE_SELECTED` | user | none | `parsing` |
| any | `FILE_REJECTED` | app (extension check, read error) | none | `failed` |
| `parsing` | `PARSE_PROGRESS` | worker | request id matches | `parsing`, with the new percentage |
| `parsing` | `PARSE_SUCCEEDED` | worker | request id matches | `ready` |
| `parsing` | `PARSE_FAILED` | worker | request id matches | `failed` |
| `parsing`, `ready`, `failed` | `FILE_CLEARED` | user | none | `empty` |
| slot pair | `SWAPPED` | user | neither slot `parsing`; at least one slot not `empty` | slots exchanged (worker swaps its copies in the same order) |

Comparison states: `idle`, `running`, `done`, `failed`.

| From | Event | Actor | Guard | To |
|---|---|---|---|---|
| any | `DIFF_STARTED` | app | both slots `ready` | `running` |
| `running` | `DIFF_SUCCEEDED` | worker | request id matches | `done` |
| `running` | `DIFF_FAILED` | worker | request id matches | `failed` |
| any | a slot leaves `ready`, or `SWAPPED` | app | none | `idle` |

There are no terminal states. The machine rejects every other transition, including stale worker responses. See `src/state/machine.ts` and `tests/machine.test.ts`.

Search and filter states (`src/ui/useWorkerRequest.ts`): `idle`, `running`, `done`, `failed`. The request is the query for a search, and the conditions for a filter.

| From | Event | Actor | Guard | To |
|---|---|---|---|---|
| any | the request or its sheet changes | user | the request is empty | `idle` |
| any | the request or its sheet changes | user | the request is not empty | `running` |
| `running` | the request finishes | worker | no newer request | `done` |
| `running` | the request fails, or the worker stops | worker | no newer request | `failed` |

There are no terminal states.

### Text & JSON Mode (`src/state/textMachine.ts`)

Text slots (one per side). States: `empty`, `reading`, `ready`, `failed`.

| From | Event | Actor | Guard | To |
|---|---|---|---|---|
| any | `TEXT_EDITED` | user | text is not empty | `ready` (keeps the file name) |
| any | `TEXT_EDITED` | user | text is empty | `empty` |
| any | `FILE_SELECTED` | user | none | `reading` |
| `reading` | `FILE_READ_SUCCEEDED` | file reader | request id matches | `ready` |
| `reading` | `FILE_READ_FAILED` | file reader | request id matches | `failed` |
| `reading`, `ready`, `failed` | `CLEARED` | user | none | `empty` |
| both slots | `SWAPPED` | user | no slot `reading` | slots exchanged |
| any | `RESTORED` | user | a valid saved text comparison was opened | both slots `ready`, comparison `idle` |

Comparison states: `idle`, `running` (keeps the previous result on screen, dimmed), `done`, `failed`.

| From | Event | Actor | Guard | To |
|---|---|---|---|---|
| any | `DIFF_STARTED` | app (250 ms after the last change) | both slots `ready` | `running` |
| `running` | `DIFF_SUCCEEDED` | worker | request id matches | `done` |
| `running` | `DIFF_FAILED` | worker | request id matches | `failed` |
| any | a slot change makes the guard false | app | none | `idle` |

No terminal states. `transitionText` returns `null` for every other transition. See `src/state/textMachine.ts` and `tests/textMachine.test.ts`.

## Security & Hardening Model

- **Strict Content Security Policy (`vite.config.ts`):**
  - Production builds inject a `<meta http-equiv="Content-Security-Policy">` tag into `dist/index.html` enforcing `default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `font-src 'self'`, `worker-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`.
  - Dedicated Web Workers do not inherit HTML `<meta>` CSP tags; static hosts should serve all assets (including `/assets/*.worker-*.js`) with the HTTP `Content-Security-Policy` (plus `frame-ancestors 'none'`) and `X-Frame-Options: DENY` headers configured in `vite.config.ts`.
- **Parser & Input Defenses (`tests/hardening.test.ts`):**
  - Pre-flight Central Directory checks on `.xlsx`/`.xlsm` ZIP buffers reject decompression bombs, non-OOXML ZIPs missing `[Content_Types].xml`, and oversized buffers before anything is inflated. The inflated bytes are counted again while streaming, because declared sizes can be forged.
  - Limits in `src/core/xlsx/limits.ts` cap inflated size, cells, rows, and text per workbook.
  - Alignment scan budgets guard against `O(N^2)` edge-peeling inputs.
  - JSON parsing enforces a maximum nesting depth (`MAX_JSON_DEPTH`) without overflowing the call stack and falls back cleanly to plain text.
  - Text decoding rejects binary files (NUL bytes in the first 8,000 bytes), files over 100 MB, UTF-32 BOMs, and UTF-16 binary NUL code units.
  - Saved workbook report decompression aborts oversized gzip streams incrementally before memory exhaustion and validates decoded objects against prototype-pollution keys (`__proto__`).

## Measured Performance

Spreadsheet mode (50,000 × 12 sample pair, production build, Chrome):

| Step | Time | Thread |
|---|---|---|
| Parse one file | 8–10 s on a busy machine | worker |
| Diff (aligned mode) | 1.4–2.1 s | worker |
| Longest main-thread task while loading | 143 ms | main |
| Scroll jumps through the grid | no tasks over 50 ms | main |

Two generated 55.5 MB workbooks (358 MB expanded, 600,001 × 14, 8.4 million cells each), same setup:

| Step | 120 changed rows | No rows in common |
|---|---|---|
| Load both files | 58 s | 51 s |
| Diff (aligned mode) | 19 s | 37 s |
| Longest main-thread task | 317 ms | 383 ms |
| Peak renderer memory | 1.8 GB | 2.1 GB |

Search of one generated 8.4-million-cell sheet with 35% formatted numbers and dates (measured with `bun`; the worker searches both sides in turn):

| Query | Time per side |
|---|---|
| Text | 0.3–0.6 s |
| Part of a date | 1.5 s |
| Two digits, 490,370 matches | 6.5 s |

Text & JSON mode (measured with `bun`; same engine runs in the worker):

| Input | Time |
|---|---|
| Sample JSON pair (55 printed lines) | 21 ms in the browser |
| 200,000-line text, 500 edited lines, 1 inserted line | 1.2–2.5 s |
| JSON array of 50,000 objects (450,000 printed lines), 1 edit, 1 removal | 3.3–5.5 s |

The tables above predate block parsing and the in-place comparison. Before and after on one busy laptop (i7-8665U, 8 threads) in headless Chromium, single alternated runs:

| Step | Before | After |
|---|---|---|
| 500,000 × 12 pair (36 MB per file, 209 MB of XML each), choose files until the first difference shows | 41.6 s | 6.9 s |
| – read both files | 27.8 s | 5.3 s |
| – compare | 13.1 s | 1.1 s |
| – peak renderer memory | 1.36 GB | 1.38 GB |
| 50,000 × 12 pair, choose files until the first difference shows | 4.5 s | 2.0 s |

Text and JSON with Node, best run: 200,000 lines with 500 edits 0.9 s before and 0.6 s after; a JSON array of 50,000 objects 3.2–4.2 s before and 2.5 s after.

## Known Limitations & Technical Debt

### Spreadsheet Mode

- **Shared formulas read slower.** A row with a shared formula is tried by `RowReader` and then read by the tokenizer. On one thread, a sheet full of them reads about 14% slower than before block parsing. *Future:* resolve shared formulas inside `RowReader`.
- **Parse memory.** Pairs with a file above 64 MB parse one file after the other, which limits the peak memory.
- **Row order.** A sheet whose rows are not in ascending order is rejected with a message. Excel always writes them in order.
- **Very tall results.** Chrome limits an element to about 33.5 million pixels, so a comparison with more than about 1.19 million aligned rows cannot scroll to its last rows. *Future:* scale the scroll position.
- **No cancellation.** When options change during a diff, the worker finishes the stale diff before starting the new one, and the main thread drops the stale result. *Future:* run the diff in chunks with a cancellation check, or terminate and recreate the worker.
- **Search and filter wait for the diff.** The worker handles one request at a time, so a search or filter started during a comparison runs after it. *Future:* run them in a second worker.
- **Columns align by position.** An inserted column shows as a change in every row. *Future:* add header-based column matching.
- **Single key column.** Composite keys are not supported.
- **Large regions without anchors.** When more than 1,000,000 row pairs (`rows × rows`) share no unique row, those rows pair by position instead of an exact LCS.
- **Large merged ranges.** Ranges with more than 100,000 cells are compared, but their covered cells are not dotted in the grid.
- **Memory.** The main thread holds a packed copy of both workbooks, and the worker holds a second one.
- **Sheet types.** Only `.xlsx` and `.xlsm` are accepted. Chart sheets appear as empty sheets.

### Text & JSON Mode

- **Other structured formats.** XML, YAML, CSV, and other formats are compared as plain text; only JSON has a structural diff. *Future:* add parsers per format producing the same `JsonValue` tree.
- **Large JSON numbers.** `JSON.parse` reads numbers as IEEE 754 doubles, so integers beyond `2^53` and long decimals lose precision and can compare as equal. *Future:* parse with a lossless number reviver.
- **Two alignments.** The line view and the structural change list align separately; a reordered array can show different pairings in the two views. *Future:* derive the printed-line alignment from the structural alignment.
- **No incremental diff.** Each edit sends both full texts to the worker and recomputes everything (3–5 s per edit on 450k-line JSON). *Future:* cache parsed and printed sides by text.
- **No cancellation.** Same as spreadsheet mode: a stale diff runs to completion before the next one starts.
- **Gap pairing limits.** Gaps with more than 10,000 line pairs (4,096 for array elements) pair by position.
- **Long lines & large edits.** Lines are compared in full but rendered up to 4,000 characters; inputs over 1,000,000 characters are compared but not editable.
- **An editor has no gap rows.** A textarea cannot hold the empty rows that keep the panes aligned, so only the cursor line (or the middle line) is at the same height in both panes while editing. *Future:* a text editor component with inserted blocks, at the cost of a dependency.
- **Encoding.** Only UTF-8 and BOM-marked UTF-16 are detected. Legacy encodings (Latin-1, Shift-JIS) decode with replacement characters.
