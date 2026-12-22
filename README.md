# Diffcheck

[![CI](https://github.com/amaruki/diffchecker/actions/workflows/ci.yml/badge.svg)](https://github.com/amaruki/diffchecker/actions/workflows/ci.yml)
[![Live App](docs/badges/live.svg)](https://diffchecker.amaruki.my.id)
[![License: MIT](docs/badges/license-mit.svg)](LICENSE)
[![Bun](docs/badges/bun.svg)](https://bun.sh)
[![React 19](docs/badges/react.svg)](https://react.dev)
[![TypeScript](docs/badges/typescript.svg)](https://www.typescriptlang.org)
[![Privacy](docs/badges/local-only.svg)](#privacy--security)

**Privacy-first, local-only browser diff tool for Excel spreadsheets (`.xlsx`/`.xlsm`), plain text, and JSON.**

> **Try it live:** **[diffchecker.amaruki.my.id](https://diffchecker.amaruki.my.id)** ([Spreadsheet](https://diffchecker.amaruki.my.id) · [Text & JSON](https://diffchecker.amaruki.my.id/#text))

Files are parsed and diffed entirely inside dedicated browser Web Workers—nothing is ever uploaded to a server, and production builds enforce a strict `connect-src 'self'` Content Security Policy.

The URL hash selects the active mode: `/` for **Spreadsheet**, `/#text` for **Text & JSON**.

---

## Features

### Spreadsheet Mode (`.xlsx` / `.xlsm`)

- **Sheet matching & rename detection:** Matches sheets by name, detects renamed sheets when unmatched sheets share ≥ 50% identical rows (Jaccard similarity of row hashes), and reports added/removed/reordered sheets.
- **Three row-matching strategies:**
  - **Position (detect inserted rows)** *(default)* — uses hash anchors (patience diff) so an inserted or deleted row stays localized without shifting every row below it.
  - **Strict row number** — compares row `N` directly against row `N`.
  - **Key column** — aligns rows by the value in a chosen column so reordered rows do not appear as differences.
- **Granular comparison options:** Ignore case, trim whitespace, ignore empty cells, and switch between **computed values** and **formula text** (`ƒ` marks formula changes).
- **Virtualized side-by-side grid:** Synchronized scrolling powered by `@tanstack/react-virtual`, color-coded statuses (green = added, red = removed, yellow = changed with old value struck through), dotted merged-range cells, and columns that fit their content. The column names from the first row stay in view while you scroll.
- **Only what changed:** **Only changed rows** hides the rows that are equal. **Only changed columns** keeps the first column (or the key column) and the columns that differ inside a changed row. Neither one changes the comparison.
- **Hidden columns:** **Columns** chooses which columns of a sheet are shown and compared. Show only an ID column and match rows by that key column to list the IDs that were added or removed.
- **Rows set aside:** Select rows by their row numbers on either side and move them to a separate list, so the rows below match again. Any row can be put back.
- **Filter:** Show only the rows whose column values meet your conditions, without running the comparison again. Select the filtered rows to set them aside together.
- **Search & full view:** Search both sides of the current sheet, by displayed text or stored value, and expand the result to fill the window.
- **Counts & parity view:** Counts of the current sheet (rows, cells, merged ranges) above the grid and of the whole workbook beside the sheet tabs, plus a clear **"Matched – no differences found"** state.
- **Actionable errors:** Clear diagnostics for empty files, non-ZIP files (such as CSV renamed to `.xlsx`), legacy `.xls`, password-protected workbooks, and truncated or malformed archives.

### Text & JSON Mode

- **Automatic format detection:** Treats inputs as JSON when the filename ends in `.json` or content starts with `{` or `[`. Invalid JSON falls back cleanly to plain text with a warning naming the side, line, and column.
- **Structural JSON diff:** Pretty-prints JSON with optional key sorting (`Ignore key order`), aligns array elements via hash anchors, and builds a clickable structural path list (e.g. `$.users[1].email`) for added, removed, changed, and type-changed values.
- **Plain text & inline word highlights:** Compares line by line with word-level diffs inside changed lines, options to ignore whitespace, case, or blank lines, and line-ending normalization (`CRLF`/`CR`/`LF`, noted when line endings are the only difference).
- **Context collapsing & live re-diff:** Re-runs automatically 250 ms after edits; **"Only changed lines"** keeps 3 lines of context around each change.
- **Editing in the comparison:** **Edit**, or a double-click on a line, turns that pane into an editor at the same line, with line numbers and live change colors. The other pane follows the cursor. **Format** replaces JSON source with the formatted text of the comparison.
- **Safety checks:** Rejects files over 100 MB, binary files (NUL bytes), and unsupported encodings; supports UTF-8 and BOM-marked UTF-16.

### UX, Saved Comparisons & Navigation

- **Version and changelog:** Select the version in the header to read [CHANGELOG.md](CHANGELOG.md) without leaving the comparison. Builds without a release tag show **Unreleased**.
- **Starting a comparison:** Choose both files at once or fill Original and Modified separately. Workbook panels show reading progress and errors. Text editors also accept pasted input. Comparison starts automatically.
- **Reviewing changes:** The first change is selected automatically. Enter a number in the navigation field and press Enter to jump to a changed row or text block. On narrow screens, open **Tools** for settings and file actions. Select the sheet count beside the tabs for the workbook summary.
- **Frictionless swapping & batch drops:** Drop two files at once anywhere on the page to load both sides (`Original` and `Modified`), drop one file onto either half, use **New comparison…** to pick both workbooks at once, or click **⇄ Swap** to flip sides without reloading.
- **Change ruler:** Interactive overview strip beside the panes showing added/removed/changed rows and the current viewport window—click or drag to jump.
- **Saved comparisons in the browser:**
  - **Spreadsheet:** **Save result** stores compact read-only reports in IndexedDB (or choose **Save with source files** to reopen workbooks and tweak settings later, with deduplication when Web Crypto is available).
  - **Text & JSON:** **Save comparison** persists both inputs and settings in `localStorage`.
- **Responsive & accessible:** Adapts cleanly on mobile widths (`≤ 900 px`) and follows your system theme by default. Select the sun or moon to switch modes. Switching back to your system’s current mode restores automatic changes.

#### Keyboard Shortcuts

| Keys | Action |
|---|---|
| `n` / `j` / `F8` | Jump to next difference |
| `p` / `k` / `Shift+F8` | Jump to previous difference |
| Arrow keys | Navigate cells in the spreadsheet diff grid |
| Click / `Shift`+click a row number | Select a row / a range of rows |
| `Shift+Space` | Select the row of the current cell in the focused pane |
| `Enter` / `Shift+Enter` in the search field | Jump to next / previous match |
| `Enter` in a text pane | Edit the selected line |
| `Escape` | Close the full view or the text editor |

### Privacy & Security

- **100% client-side:** Zero network requests for user files, enforced in production builds via strict CSP (`script-src 'self'`, `connect-src 'self'`, `worker-src 'self'`, `object-src 'none'`).
- **Hardened parsers:** Central Directory ZIP-bomb pre-flight checks for `.xlsx`/`.xlsm`, incremental gzip-bomb stream limits for saved reports, scan budgets for pathological diff inputs, and safe recursion depth caps for deeply nested JSON.

---

## Quick Start

### Requirements

- [Bun](https://bun.sh) `1.4` or later

### Run Locally

```sh
git clone https://github.com/amaruki/diffchecker.git
cd diffchecker
bun install
bun dev
```

Open `http://localhost:5173` in your browser.

### Available Scripts

| Command | Description |
|---|---|
| `bun dev` | Start the Vite development server on `http://localhost:5173` |
| `bun test` | Run the unit and hardening test suite (`bun test`) |
| `bun run typecheck` | Run TypeScript strict type checking (`tsconfig.app.json` + `tsconfig.node.json`) |
| `bun run build` | Typecheck and build the production bundle into `dist/` |
| `bun run preview` | Serve `dist/` locally on `http://localhost:4173` with production security headers |
| `bun run test:smoke` | Build `dist/` and run the headless Chromium end-to-end smoke test (`scripts/smoke-test.ts`) |
| `bun run samples` | Regenerate the bundled demo pairs in `samples/` |
| `bun run samples:large` | Generate 50,000 × 12 benchmark workbooks (`samples/large-*.xlsx`, git-ignored) |

---

## Sample Files

Click **Try sample workbooks** in Spreadsheet mode or **JSON sample** / **Text sample** in Text & JSON mode, or load the files in [`samples/`](samples):

- [`samples/original.xlsx`](samples/original.xlsx) & [`samples/modified.xlsx`](samples/modified.xlsx) — exercises value edits, formula changes, inserted/deleted rows, merged ranges, added/removed/renamed/empty sheets, and reordered sheets. Load `original.xlsx` on both sides to verify the **Matched** state.
- [`samples/original.json`](samples/original.json) & [`samples/modified.json`](samples/modified.json) — reformatted, key-reordered JSON with value, type, array, and key changes.
- [`samples/original.txt`](samples/original.txt) & [`samples/modified.txt`](samples/modified.txt) — CRLF vs LF differences, inserted lines, and inline word changes.

---

## How Comparison Works

| Area | Behavior |
|---|---|
| Numbers | Compared at 15 significant digits (Excel precision), so `0.1 + 0.2` equals `0.3`. |
| Number & date formats | Ignored for equality (underlying values are compared); formatted text is displayed. |
| Types | Number `5` and string `"5"` count as different. |
| Formulas mode | Formula cells compare by formula text; other cells compare by value. |
| Values mode | Cached computed values are compared; rewriting a formula with the same result is not a difference. |
| Merged cells | Merge ranges are compared per sheet and counted as differences; covered cells appear dotted in the grid. |
| Sheet order | Reported in summaries, not treated as a difference. |
| Empty cells | When **Ignore empty cells** is enabled, empty-string cells count as absent and blank rows are skipped before alignment. |
| Text & JSON alignment | Hash anchors (patience diff) align unchanged lines/elements; gaps pair by Dice word similarity (`≥ 0.5`) or equal array entries (`≥ 50%`). |

---

## Architecture & Performance

```text
src/core/      Pure spreadsheet parse, normalize, hash, align, diff, packed transfer, report logic
src/text/      Pure text & JSON line splitting, word diff, structural JSON diff, decoding
src/worker/    Dedicated Web Workers & typed protocols for both modes
src/state/     Explicit state machines & IndexedDB / localStorage persistence
src/ui/        Spreadsheet & Text/JSON React components, scroll sync, keyboard navigation
```

- **50,000 × 12 spreadsheet benchmark** (production build, Chrome): ~12–16 s parse (worker), ~1.4–2.1 s aligned diff (worker), 143 ms max main-thread task while loading, 0 tasks > 50 ms while scrolling.
- **Text & JSON benchmark** (`bun`): 21 ms for the sample JSON in-browser; 1.2–2.5 s for a 200k-line text file; 3.3–5.5 s for a 50k-object JSON array (450k printed lines).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete architecture notes, state-machine transition tables, benchmarks, and known limitations/roadmap.

---

## Deployment & HTTP Security Headers

Pushes to `main` and pull requests run [CI](.github/workflows/ci.yml) without deploying. A tag push, draft, or prerelease alone does not deploy.

### One-time setup

1. In Cloudflare **Workers & Pages → diffchecker → Settings → Builds**, [disconnect the Git repository](https://developers.cloudflare.com/workers/ci-cd/builds/#disconnecting-builds). Keep the Worker and its domain. Until disconnected, Workers Builds can still start on a push; [Wrangler](wrangler.jsonc) rejects its direct `main` deploy.
2. In GitHub **Settings → Environments → production**, allow release tags matching `v*`. Set the environment variable `CLOUDFLARE_ACCOUNT_ID` and the environment secret `CLOUDFLARE_API_TOKEN`. Use a [Cloudflare token](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) scoped to the target account with Workers Scripts edit access. Keep the custom domain in Cloudflare.

### Publish a version

1. Move the changes from **Unreleased** in [CHANGELOG.md](CHANGELOG.md) into a dated version section and merge it into `main`. Wait for CI to pass.
2. [Publish a GitHub Release](https://github.com/amaruki/diffchecker/releases/new) for the tested commit. Create a new stable SemVer tag, e.g. `v1.1.0`, and mark it as the latest release. The tag is the version; no package version bump is needed.
3. CI checks the release commit is on `main`, tests it, then deploys the verified bundle to the `diffchecker` Worker without rebuilding. Check [/version.json](https://diffchecker.amaruki.my.id/version.json) for the tag and commit. Older releases cannot replace the latest release on a rerun.

### Security headers

`bun run build` emits `dist/_headers` for Cloudflare alongside the HTML CSP. Dedicated Web Workers require HTTP headers, not just HTML meta tags. Other hosts should apply the same headers from [vite.config.ts](vite.config.ts) to all assets:

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
- `X-Frame-Options`: `DENY`
- `X-Content-Type-Options`: `nosniff`

---

## Contributing, Security & License

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, PR checklist, and open improvement ideas.
- **Code of Conduct:** Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Security:** See [SECURITY.md](SECURITY.md) for vulnerability reporting and hardening details.
- **Changelog:** See [CHANGELOG.md](CHANGELOG.md).
- **License:** Licensed under the [MIT License](LICENSE). Bundled fonts (**IBM Plex Sans** and **JetBrains Mono** in [`public/fonts/`](public/fonts)) are licensed under the SIL Open Font License 1.1.
