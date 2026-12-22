/**
 * Hermetic end-to-end headless Chromium smoke test against the built production bundle (`dist/`).
 * Verifies:
 *  - Strict production CSP in dist/index.html (no inline scripts) and HTTP CSP on worker scripts
 *  - Zero console errors, zero uncaught exceptions, zero CSP violations
 *  - Theme switcher, Spreadsheet sample diff, Grid keyboard navigation, Settings toggle,
 *    search, changed columns, hidden columns, rows set aside, filter, full view,
 *    Save -> Saved dialog -> Open report -> Back -> 2-step Delete, Text/JSON sample diff, and the text editor
 */
import { spawn, type Subprocess } from "bun";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const distHtml = readFileSync("dist/index.html", "utf8");
const decodedHtml = distHtml.replaceAll("&#39;", "'").replaceAll("&apos;", "'");
if (!decodedHtml.includes('http-equiv="Content-Security-Policy"')) {
  throw new Error("dist/index.html is missing the production Content-Security-Policy meta tag.");
}
if (!decodedHtml.includes("script-src 'self'")) {
  throw new Error("dist/index.html CSP must enforce script-src 'self'.");
}
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(decodedHtml)) {
  throw new Error("dist/index.html contains an inline <script> tag, which violates strict script-src 'self'.");
}

const headers = readFileSync("dist/_headers", "utf8");
assert(headers.startsWith("/*\n  Content-Security-Policy:") && headers.includes("connect-src 'self'"), "Cloudflare serves CSP on all assets");
if (process.env.RELEASE_TAG) {
  const release = JSON.parse(readFileSync("dist/version.json", "utf8"));
  assert(`v${release.version}` === process.env.RELEASE_TAG && release.commit === process.env.GITHUB_SHA, "release version and commit match");
}

const chromeBin = Bun.which("chromium") ?? Bun.which("google-chrome");
if (!chromeBin) {
  if (process.env.CI) {
    throw new Error("Chromium/Chrome is required for browser smoke tests in CI.");
  }
  console.log("Skipping browser smoke test: neither chromium nor google-chrome found in PATH.");
  process.exit(0);
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate an ephemeral port."));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForUrl(url: string, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const errors: string[] = [];

class CDP {
  ws: WebSocket;
  id = 0;
  pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "Runtime.exceptionThrown") {
        errors.push(`Uncaught exception: ${JSON.stringify(msg.params.exceptionDetails)}`);
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        errors.push(`Console error: ${JSON.stringify(msg.params.args)}`);
      }
      if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error") {
        errors.push(`Browser log error: ${msg.params.entry.text}`);
      }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    };
  }

  ready() {
    return new Promise<void>((res, rej) => {
      if (this.ws.readyState === WebSocket.OPEN) return res();
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(e);
    });
  }

  send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.id;
    return new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value as T;
  }

  async waitFor(predicateJs: string, label: string, timeoutMs = 8_000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.eval<boolean>(`Boolean(${predicateJs})`)) return;
      await Bun.sleep(60);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  }

  async clickRequired(finderJs: string, label: string): Promise<void> {
    await this.waitFor(finderJs, `clickable ${label}`);
    const clicked = await this.eval<boolean>(`(() => { const el = (${finderJs}); if (!el) return false; el.click(); return true; })()`);
    if (!clicked) throw new Error(`Failed to click ${label}`);
  }

  close() {
    this.ws.close();
  }
}

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(`Smoke test assertion failed: ${message}`);
}

let server: Subprocess | null = null;
let chrome: Subprocess | null = null;
let cdp: CDP | null = null;
const profileDir = mkdtempSync(join(tmpdir(), "diffcheck-smoke-"));

try {
  const port = await findFreePort();
  const debugPort = await findFreePort();

  server = spawn(["bun", "--bun", "vite", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const rootRes = await waitForUrl(`http://127.0.0.1:${port}/`);
  assert(
    rootRes.headers.get("content-security-policy")?.includes("script-src 'self'"),
    "Preview server must send Content-Security-Policy HTTP header on document",
  );

  // Verify Dedicated Worker script also receives HTTP CSP header.
  const workerAsset = readdirSync("dist/assets").find((f) => /^diff\.worker-.*\.js$/.test(f));
  assert(workerAsset, "Built diff worker asset must exist in dist/assets");
  const workerRes = await fetch(`http://127.0.0.1:${port}/assets/${workerAsset}`);
  assert(workerRes.ok, "Worker script must be served");
  assert(
    workerRes.headers.get("content-security-policy")?.includes("connect-src 'self'"),
    "Worker script HTTP response must include Content-Security-Policy header",
  );

  chrome = spawn(
    [
      chromeBin,
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${debugPort}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );

  await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`);
  const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as Array<{
    type: string;
    webSocketDebuggerUrl: string;
  }>;
  const pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) throw new Error("No Chromium page target available.");

  cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");

  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
  await cdp.waitFor(`document.documentElement.dataset.theme === 'system'`, "default to the system theme");

  const version = process.env.RELEASE_TAG || "Unreleased";
  const changelog = `document.querySelector('button[aria-controls="changelog"]')`;
  await cdp.waitFor(`${changelog}?.textContent === ${JSON.stringify(version)}`, "build version in header");
  await cdp.clickRequired(changelog, "changelog button");
  await cdp.waitFor(
    `document.querySelector('#changelog[open] details li') && document.querySelector('#changelog').innerText.includes(${JSON.stringify(version)})`,
    "version and changelog entries",
  );
  if (process.env.RELEASE_TAG) {
    assert(!(await cdp.eval<boolean>(`document.querySelector('#changelog').textContent.includes('Unreleased')`)), "hide unpublished notes on releases");
  }
  await cdp.clickRequired(`document.querySelector('#changelog button[aria-label="Close changelog"]')`, "close changelog");

  // 1. One click overrides the OS, another restores automatic changes.
  const dark = "document.documentElement.classList.contains('dark')";
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await cdp.waitFor(dark, "follow dark system theme");
  await cdp.clickRequired(`document.querySelector('button[aria-label="Switch to light mode"]')`, "light mode toggle");
  await cdp.waitFor(`!${dark} && localStorage.getItem('diffcheck-theme') === 'light'`, "remember light override");
  await cdp.clickRequired(`document.querySelector('button[aria-label="Switch to dark mode"]')`, "dark mode toggle");
  await cdp.waitFor(`${dark} && document.documentElement.dataset.theme === 'system'`, "restore dark system theme");
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await cdp.waitFor(`!${dark}`, "resume following the system theme");

  // 2. Load Spreadsheet sample & verify diff renders
  await cdp.clickRequired(
    `[...document.querySelectorAll('button')].find(b => /Try sample workbooks/i.test(b.textContent || ''))`,
    "Try sample workbooks button",
  );
  const jump = `document.querySelector('input[aria-label="Go to difference"]')`;
  await cdp.waitFor(`${jump}?.max === '3' && ${jump}.value === '1' && document.querySelector('[data-cell-selected="true"][data-k="1"][data-c="1"]')`, "first difference at B2");
  await cdp.eval(`(() => { const field = ${jump}; field.value = '3'; field.form.requestSubmit(); })()`);
  const lastChange = `document.querySelector('[data-cell-selected="true"][data-k="5"][data-c="3"]')`;
  await cdp.waitFor(lastChange, "jump to third difference at D6");
  const rowsOnly = `[...document.querySelectorAll('label')].find(l => l.textContent?.trim() === 'Only changed rows')`;
  await cdp.clickRequired(rowsOnly, "show changed rows");
  await cdp.waitFor(`!document.querySelector('[data-k="0"]') && ${lastChange}`, "retain D6 in changed rows");
  await cdp.clickRequired(rowsOnly, "restore all rows");
  await cdp.waitFor(`document.querySelector('[data-k="0"]') && ${lastChange}`, "retain D6 in all rows");

  // Both selected values must fit above the sheet tabs on a phone.
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await cdp.waitFor(`(() => {
    const cells = [...document.querySelectorAll('[data-cell-selected="true"]')];
    const tabs = document.querySelector('nav[aria-label="Sheets"]').getBoundingClientRect();
    const header = document.querySelector('header');
    if (header.offsetHeight > 48 || header.scrollWidth > innerWidth) return false;
    return innerWidth === 360 && cells.length === 2 && cells.every(cell => {
      const rect = cell.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top > 0 && rect.bottom <= Math.min(tabs.top, innerHeight);
    });
  })()`, "both selected cells visible on mobile");
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.send("Emulation.clearDeviceMetricsOverride");

  // 3. Verify Settings toggle opens & keeps active sheet tab intact on option change
  await cdp.clickRequired(
    `[...document.querySelectorAll('nav[aria-label="Sheets"] button')].find(b => /Customers/i.test(b.textContent || ''))`,
    "Customers sheet tab",
  );
  await cdp.clickRequired(
    `[...document.querySelectorAll('button')].find(b => /Settings/i.test(b.textContent || ''))`,
    "Settings toggle button",
  );
  await cdp.waitFor(`document.querySelector('#compare-cells')`, "Settings panel controls");
  await cdp.eval(`(() => {
    const sel = document.querySelector('#compare-cells');
    sel.value = 'formulas';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await cdp.waitFor(
    `document.querySelector('nav[aria-label="Sheets"] button[aria-current="page"]')?.textContent?.includes('Customers')`,
    "active Customers tab persists across option change",
  );

  // Wait for the updated row alignment before navigating.
  const comparisonDone = `!document.querySelector('[data-stale="true"]')`;
  await cdp.waitFor(comparisonDone, "formula comparison to finish");

  // 4. Verify DiffGrid arrow-key navigation advances selection properly (not stuck on row 0)
  await cdp.clickRequired(`document.querySelector('button[aria-label="Next difference"]')`, "Next difference button");
  await cdp.waitFor(`document.querySelector('[data-cell-selected="true"]')`, "selected cell");
  const initialCell = await cdp.eval<string>(
    `(() => { const el = document.querySelector('[data-cell-selected="true"]'); return el.dataset.k + ':' + el.dataset.c; })()`,
  );
  await cdp.eval(`(() => {
    const pane = document.querySelector('[aria-describedby="cell-navigation"]');
    pane.focus();
    pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  })()`);
  const afterArrowCell = await cdp.eval<string>(
    `(() => { const el = document.querySelector('[data-cell-selected="true"]'); return el.dataset.k + ':' + el.dataset.c; })()`,
  );
  assert(afterArrowCell !== initialCell, `ArrowRight should move cell selection (stayed on ${initialCell})`);

  // 5. Search, show only changed columns, hide a column, set a row aside, filter, and use the full view
  await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label="Search this sheet"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'a');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelector('[data-match="true"]')`, "highlighted search matches");
  await cdp.clickRequired(`document.querySelector('button[aria-label="Next match"]')`, "Next match button");
  await cdp.waitFor(`document.querySelector('[data-cell-selected="true"][data-match="true"]')`, "selected search match");

  const headers = `[...document.querySelectorAll('[data-column]')].map(h => h.firstElementChild.textContent).join()`;
  assert((await cdp.eval<string>(headers)).includes("B"), "Column B should show before it is hidden");
  const allHeaders = await cdp.eval<string>(headers);
  const changedColumns = `[...document.querySelectorAll('label')].find(l => l.textContent?.trim() === 'Only changed columns')`;
  await cdp.clickRequired(changedColumns, "Only changed columns checkbox");
  await cdp.waitFor(`${headers}.length < ${allHeaders.length} && ${headers}.startsWith('A')`, "column A and the changed columns only");
  await cdp.clickRequired(changedColumns, "Only changed columns checkbox");
  await cdp.waitFor(`${headers} === ${JSON.stringify(allHeaders)}`, "all columns again");
  await cdp.clickRequired(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Columns')`, "Columns button");
  await cdp.waitFor(`document.querySelector('[data-slot="popover-content"] button[aria-label="Only column A"]')`, "column list");
  await cdp.clickRequired(`document.querySelector('button[aria-label="Only column A"]')`, "Only column A button");
  await cdp.clickRequired(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Apply')`, "Apply button");
  await cdp.waitFor(`${headers} === 'A,A'`, "only column A in both panes");
  await cdp.waitFor(comparisonDone, "comparison without the hidden columns to finish");

  // The first difference can be far below the header. Navigate to row 1 before editing it.
  const goToStart = () => cdp!.eval(`document.querySelector('[aria-describedby="cell-navigation"]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Home', ctrlKey: true, bubbles: true, cancelable: true })
  )`);
  await goToStart();
  const firstRowNumber = `document.querySelector('[data-row-header]')`;
  const buttonNamed = (name: string) => `[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '${name}')`;
  await cdp.waitFor(`${firstRowNumber}?.textContent === '1'`, "row 1 of the original sheet");
  await cdp.clickRequired(firstRowNumber, "row number 1");
  await cdp.clickRequired(buttonNamed("Set aside 1 row"), "Set aside button");
  await cdp.waitFor(`${firstRowNumber}?.textContent !== '1' && document.body.innerText.includes('1 set aside')`, "row 1 to leave the grid");
  await cdp.clickRequired(`[...document.querySelectorAll('button')].find(b => /1 set aside/.test(b.textContent || ''))`, "Rows button");
  await cdp.clickRequired(buttonNamed("Select all"), "Select all rows button");
  await cdp.clickRequired(buttonNamed("Put back 1 row"), "Put back button");
  await cdp.waitFor(`!document.body.innerText.includes('1 set aside') && ${comparisonDone} && ${jump}?.value === '1'`, "row restored and first difference selected");
  await goToStart();
  await cdp.waitFor(`${firstRowNumber}?.textContent === '1' && !document.body.innerText.includes('1 set aside')`, "row 1 back in the grid");

  // Customers!A1 is the only ID header, even when the virtual grid unmounts row 1.
  await cdp.clickRequired(buttonNamed("Filter"), "Filter button");
  await cdp.waitFor(`document.querySelector('input[aria-label="Value"]')`, "filter value field");
  await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label="Value"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'ID');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.clickRequired(buttonNamed("Apply"), "Apply filter button");
  await cdp.waitFor(`/Filter1 row$/.test([...document.querySelectorAll('button')].find(b => b.textContent?.startsWith('Filter'))?.textContent ?? '')`, "one filtered row");
  await cdp.clickRequired(`[...document.querySelectorAll('button')].find(b => b.textContent?.startsWith('Filter'))`, "Filter button");
  await cdp.clickRequired(buttonNamed("Clear filter"), "Clear filter button");
  await cdp.waitFor(buttonNamed("Filter"), "filter to clear");

  await cdp.clickRequired(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Full view')`, "Full view button");
  await cdp.waitFor(`document.querySelector('header').inert`, "covered page header to become inert");
  await cdp.eval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await cdp.waitFor(`!document.querySelector('header').inert`, "Escape to close the full view");

  // 6. Save result -> open Saved dialog -> open report -> Back -> reopen Saved -> 2-step Delete
  await cdp.clickRequired(
    `[...document.querySelectorAll('button')].find(b => /Save result/i.test(b.textContent || ''))`,
    "Save result button",
  );
  await cdp.waitFor(`document.body.innerText.includes('Result saved in this browser.')`, "save confirmation");
  await cdp.clickRequired(buttonNamed("Saved"), "Saved history button");
  await cdp.clickRequired(
    `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent?.trim() === 'Open')`,
    "Open saved result button",
  );
  await cdp.waitFor(`/saved workbook report/i.test(document.body.innerText)`, "Saved workbook report view");
  await cdp.clickRequired(
    `[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Back')`,
    "Back button",
  );
  await cdp.waitFor(`document.querySelector('nav[aria-label="Sheets"]')`, "return to live spreadsheet diff");

  // Reopen Saved dialog and exercise 2-step Delete confirmation
  await cdp.clickRequired(buttonNamed("Saved"), "Saved history button for delete");
  await cdp.clickRequired(
    `document.querySelector('dialog[open] button[title="Delete saved comparison"]')`,
    "Delete icon button",
  );
  await cdp.clickRequired(
    `[...document.querySelectorAll('dialog[open] button')].find(b => /Confirm delete/i.test(b.textContent || ''))`,
    "Confirm delete button",
  );
  await cdp.waitFor(
    `document.querySelector('dialog[open]')?.textContent?.includes('No saved comparisons yet')`,
    "empty history after delete",
  );
  await cdp.clickRequired(`document.querySelector('dialog[open] button[aria-label="Close saved comparisons"]')`, "Close dialog button");

  // 7. Switch to Text & JSON mode, load JSON sample, verify structural changes
  await cdp.clickRequired(`document.querySelectorAll('[role="tab"]')[1]`, "Text & JSON tab");
  await cdp.clickRequired(
    `[...document.querySelectorAll('button')].find(b => /JSON sample/i.test(b.textContent || ''))`,
    "JSON sample button",
  );
  await cdp.waitFor(
    `document.body.innerText.includes('Structural changes') && document.body.innerText.includes('9 JSON changes')`,
    "JSON sample structural diff",
  );

  const change = `document.querySelector('input[aria-label="Go to change"]')`;
  await cdp.waitFor(`${change}?.value === '1'`, "first changed text block");
  await cdp.eval(`(() => { const field = ${change}; field.value = '4'; field.form.requestSubmit(); })()`);
  await cdp.waitFor(`${change}?.value === '4'`, "jump to fourth changed block");

  // 8. Edit one side in its pane, format its source, and close the editor with Escape
  const editor = `document.querySelector('textarea[aria-label="Original text"]')`;
  await cdp.clickRequired(`document.querySelector('button[aria-label="Edit original text"]')`, "Edit original text button");
  await cdp.waitFor(`${editor} && document.activeElement === ${editor}`, "focused editor in the original pane");
  await cdp.clickRequired(buttonNamed("Format"), "Format button");
  await cdp.waitFor(`document.querySelector('[data-editor-line][data-status="changed"] mark')`, "change marks in the editor");
  await cdp.send("Input.insertText", { text: "x" });
  await cdp.waitFor(`document.body.innerText.includes('is not valid JSON')`, "comparison of the edited text");
  await cdp.eval(`${editor}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`!${editor} && document.activeElement?.getAttribute('aria-describedby') === 'line-navigation'`, "Escape to close the editor");

  // Declining a reset must keep both inputs, including edits to a file.
  const reset = buttonNamed("New comparison");
  const guarded = await cdp.eval<boolean>(`(() => {
    const confirm = window.confirm;
    let asked = false;
    window.confirm = () => { asked = true; return false; };
    try { (${reset}).click(); } finally { window.confirm = confirm; }
    return asked;
  })()`);
  assert(guarded, "Ask before discarding edited text");
  await cdp.clickRequired(`document.querySelector('button[aria-label="Edit original text"]')`, "reopen original editor");
  await cdp.waitFor(`${editor}?.value.startsWith('x')`, "edited text survives cancelled reset");

  assert(errors.length === 0, `Expected 0 browser errors, got ${errors.length}:\n${errors.join("\n")}`);
  console.log("Smoke test passed: CSP (HTML + Worker), Theme, Spreadsheet, Settings, Grid Nav, Search, Changed columns, Hidden columns, Rows set aside, Filter, Full view, Save/Report/Delete, Text/JSON, and Text editor verified with 0 errors.");
} finally {
  cdp?.close();
  chrome?.kill();
  server?.kill();
  rmSync(profileDir, { recursive: true, force: true });
}
