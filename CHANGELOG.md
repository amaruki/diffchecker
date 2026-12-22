# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-22

### Added

- **Changelog:** Select the version in the header to see what changed in this build and earlier releases.
- **Editing in the text comparison:** **Edit**, or a double-click on a line, turns that pane into an editor at the same line, with line numbers and live change colors. The other pane follows the cursor, and `Escape` closes the editor. It replaces the separate input boxes above the result.
- **Format:** Replaces JSON source with the formatted text of the comparison while you edit it.
- **Reading progress:** The file row shows how much of a workbook has been read, and which file waits for the other one.
- **Only changed columns:** Shows the first column (or the key column) and the columns that differ inside a changed row. The comparison and its counts do not change.
- **Hidden columns:** **Columns** above the spreadsheet result chooses which columns of a sheet are shown and compared. Differences in hidden columns are ignored, so showing only an ID column leaves only ID differences. With **Key column** row matching, these are the added and removed IDs.
- **Rows set aside:** Click row numbers in the spreadsheet result to select rows on either side, then set them aside. They leave the comparison and move to the **Rows** list, and the rows below match again. Any row can be put back.
- **Filter in the spreadsheet result:** Shows only the rows whose column values meet one or more conditions, such as "Status equals Closed". A row shows when either side meets them all. The comparison and its counts do not change.
- **Search in the spreadsheet result:** Finds text in the current sheet on both sides, underlines the matches, and moves between them with `Enter` and `Shift+Enter`.
- **Full view:** The spreadsheet result can fill the window. `Escape` closes it.

### Changed

- **Navigation:** Select the version to open the changelog. The sun or moon switches themes in one click. Switching back to the system color restores automatic changes. The privacy notice now appears below the file and text inputs.
- Production deployments now use the latest published stable GitHub Release instead of pushes to `main`. Release builds expose the version and commit at `/version.json`.
- **Layout:** The panes now run to the window edges instead of sitting in a stack of boxes, so more rows fit on the screen. File names are directly above their panes, the selected cell shows in a bar above the grid, and the sheet tabs are at the bottom.
- **Column names and widths:** The text of the first row shows beside the column letters, so it stays in view deep in a sheet. Columns fit their content, from 72 to 320 px wide.
- **Cells:** Numbers and dates align to the right, and text uses IBM Plex Sans, which draws `I`, `l`, and `1` differently. When a changed cell is too narrow, the old value is cut before the new one.
- **Speed:** Large workbooks load and compare several times faster. A large sheet is read on several processor cores, and two workbooks of up to 64 MB each are read at the same time. Scrolling the grid does less work, and large text and JSON comparisons finish sooner.
- **JSON lines:** The line view pairs array elements and keys as the change list does, so a changed value shows on one row beside its old value. A renamed key shows as one removed and one added line.
- **Changing options:** A new option, file or edit stops the comparison in progress, so its result appears sooner. Search and filter work during a spreadsheet comparison.
- **Large workbooks:** `.xlsx` files now stream into a compact grid instead of an object per cell. The limits rise from 350 MB to 2 GB of expanded data and from 2,000,000 to 15,000,000 cells per workbook. This needs a browser with `DecompressionStream("deflate-raw")`: Chrome 103, Firefox 113, Safari 16.4, or later.

### Fixed

- JSON numbers keep all their digits. Before, two different numbers beyond 9,007,199,254,740,992 could compare as equal, and **Format** rounded them in the source.
- A spreadsheet result with more than about 640,000 rows can be scrolled to its end in Firefox.
- Two different out-of-range dates no longer compare as equal.
- A workbook with a missing or truncated sheet now shows an error instead of an empty sheet.

## [1.0.0] - 2026-11-24

### Added

- **Spreadsheet Mode (`.xlsx` / `.xlsm`):** Sheet-by-sheet and cell-by-cell comparison with position-based patience diff, strict row matching, key-column matching, sheet rename detection, formula vs. value comparison, merged range diffing, and virtualized side-by-side grid.
- **Text & JSON Mode:** Line-by-line diff with word-level highlights, automatic JSON detection, key-order-insensitive structural diff with clickable JSON paths, and CRLF/CR/LF normalization.
- **Browser Persistence:** Compact and full-source workbook saves in IndexedDB and text/JSON comparison history in `localStorage`.
- **Navigation & UX:** Interactive change ruler, keyboard diff navigation (`n`/`j`/`F8`, `p`/`k`/`Shift+F8`, arrow keys), multi-file drag-and-drop, side swapping, and light/dark/system themes.
- **Security & Testing:** Strict Content Security Policy for production builds and workers, parser hardening against ZIP/gzip bombs and pathological inputs, unit tests (`bun test`), and headless Chromium smoke test (`bun run test:smoke`).
- **Open-Source Documentation & CI:** Added `LICENSE` (MIT), `README.md`, `docs/ARCHITECTURE.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, GitHub issue/PR templates, and GitHub Actions CI workflow.
