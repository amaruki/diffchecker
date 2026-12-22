import { cellFormula, cellIndex, joinGrids, withFormulas, type PackedSheet } from "../pack";
import type { CellFormat } from "../format";
import { MAX_WORKBOOK_CELLS, MAX_WORKBOOK_CHARS, MAX_WORKBOOK_ROWS } from "./limits";
import { RowContext, RowReader } from "./rowReader";
import { decodeSharedText, type SharedText } from "./sharedText";
import { movableFormula, SharedFormulas, type FormulaAt, type SharedFormula, type SharedFormulaUse } from "./sharedFormula";
import { SheetHandler, type WorkbookContext } from "./sheet";
import { XmlScanner } from "./xml";
import type { XlsxPackage } from "./zip";

/**
 * Reads a worksheet part in blocks of whole rows, which several threads can parse at the same time.
 * This serves the regular sheets that spreadsheet programs write. Anything else fails here, and
 * the caller reads the part again as a whole, which gives the exact result or error message.
 */

/** <worksheet><sheetData>: the elements around every row. */
const ROW_DEPTH = 2;
/** Enough of a block to hold its first row tag. */
const ROW_TAG_BYTES = 1024;
const FIRST_ROW = /^<row\s(?:[^>]*\s)?r="(\d{1,7})"/;
/** Small enough to share the work evenly, large enough to keep the number of messages low. */
export const BLOCK_BYTES = 4 * 1024 * 1024;
/** Room for a chunk of the inflater after the end of a block. */
const MIN_BUFFER_BYTES = 256 * 1024;
/** Blocks that wait for a free parser, so that no parser waits for the reader. */
const WAITING_BLOCKS = 2;

/** What a block parser needs to know of the workbook. */
export interface BlockContext {
  text: SharedText;
  formats: CellFormat[];
  date1904: boolean;
  /** Seed of the value hashes that come with the grid. */
  hashSeed: number;
}

/** `largestPart` is the size in bytes of the largest worksheet part. */
export type OpenBlockParsers = (workbook: Omit<BlockContext, "hashSeed">, largestPart: number) => BlockParsers;

export interface SheetBlock {
  bytes: Uint8Array<ArrayBuffer>;
  isFirst: boolean;
  isLast: boolean;
}

export interface ParsedBlock {
  /** The bytes of the block, which the reader fills again. */
  bytes: Uint8Array<ArrayBuffer>;
  /** Row 0 of `sheet.grid` is this row of the worksheet. */
  firstRow: number;
  lastRow: number;
  sheet: PackedSheet;
  /** Shared formulas that later blocks can use, by id. */
  shared: Map<string, SharedFormula>;
  /** Cells that use a shared formula from an earlier block. */
  unresolved: SharedFormulaUse[];
}

/** Parses blocks, several at a time. */
export interface BlockParsers {
  /** Blocks that parse at the same time. */
  parallel: number;
  blockBytes: number;
  /** Takes ownership of the bytes. */
  parse(block: SheetBlock): Promise<ParsedBlock>;
  close(): void;
}

/** Parser for the blocks of one workbook. */
export function createBlockParser({ text, formats, date1904, hashSeed }: BlockContext): (block: SheetBlock) => ParsedBlock {
  const rows = new RowContext(text, formats, date1904, hashSeed);
  let strings: string[] | null = null;
  return ({ bytes, isFirst, isLast }) => {
    const decoder = new TextDecoder("utf-8");
    const firstRow = isFirst ? 0 : Number(FIRST_ROW.exec(decoder.decode(bytes.subarray(0, ROW_TAG_BYTES)))?.[1]) - 1;
    if (!(firstRow >= 0)) throw new Error("The block does not start with a numbered row.");

    const shared = new SharedFormulas();
    const reader = new RowReader(bytes, rows, firstRow, shared);
    const context: WorkbookContext = {
      get strings() {
        return (strings ??= decodeSharedText(text));
      },
      formats,
      date1904,
      used: { cells: 0, rows: 0, chars: 0 },
    };
    const handler = new SheetHandler("", context, reader, shared);
    const scanner = new XmlScanner("block", handler, isFirst ? 0 : ROW_DEPTH);
    let at = isFirst ? nextRowTag(bytes, 0) : 0;
    if (at > 0) scanner.push(decoder.decode(bytes.subarray(0, at)));
    while (at < bytes.length) {
      const after = isRowTag(bytes, at) ? reader.readRow(at) : -1;
      if (after >= 0) {
        at = after;
        while (isSpace(bytes[at]!)) at++;
        continue;
      }
      const next = nextRowTag(bytes, at + 1);
      handler.lastRow = reader.lastRow;
      scanner.push(decoder.decode(bytes.subarray(at, next)));
      // A "<row" inside a comment or another unfinished token is no row.
      if (next < bytes.length && scanner.isInToken) throw new Error("A row tag is inside another token.");
      reader.lastRow = handler.lastRow;
      at = next;
    }
    scanner.end(isLast ? 0 : ROW_DEPTH);
    const { defined, unresolved } = shared;
    if (unresolved.length > 0 && handler.hasUnorderedCells) throw new Error("Cells out of order use a formula from an earlier block.");
    return { bytes, firstRow, lastRow: reader.lastRow, sheet: handler.finish(), shared: defined, unresolved };
  };
}

/** Parses blocks in this thread. */
export function inThisThread(context: BlockContext): BlockParsers {
  const parse = createBlockParser(context);
  return { parallel: 1, blockBytes: BLOCK_BYTES, parse: async (block) => parse(block), close() {} };
}

const isSpace = (c: number): boolean => c === 32 || c === 10 || c === 13 || c === 9;

/** True when "<row" and a space start at `i`. */
const isRowTag = (bytes: Uint8Array, i: number): boolean =>
  bytes[i] === 60 && bytes[i + 1] === 114 && bytes[i + 2] === 111 && bytes[i + 3] === 119 && bytes[i + 4] === 32;

/** Index of the first "<row" tag from `start` on, or the end. */
function nextRowTag(bytes: Uint8Array, start: number): number {
  let i = start;
  while (i < bytes.length && !isRowTag(bytes, i)) i++;
  return i;
}

/** Index of the last "<row" tag in bytes[0, end), or -1. */
function lastRowTag(bytes: Uint8Array, end: number): number {
  for (let i = end - 5; i > 0; i--) {
    if (isRowTag(bytes, i)) return i;
  }
  return -1;
}

async function readBlocks(pkg: XlsxPackage, part: string, parsers: BlockParsers): Promise<ParsedBlock[]> {
  const results: Array<Promise<ParsedBlock>> = [];
  const total = { rows: 0, cells: 0, chars: 0 };
  const running = new Set<Promise<unknown>>();
  const start = (bytes: Uint8Array<ArrayBuffer>, isLast: boolean): void => {
    const result = parsers.parse({ bytes, isFirst: results.length === 0, isLast }).then((block) => {
      spare.push(new Uint8Array(block.bytes.buffer));
      const { grid } = block.sheet;
      total.rows += grid.rowCount;
      total.cells += grid.cols.length;
      total.chars += grid.raw.length;
      // Before the join, so a hostile file cannot fill the memory with blocks.
      if (total.rows > MAX_WORKBOOK_ROWS || total.cells > MAX_WORKBOOK_CELLS || total.chars > MAX_WORKBOOK_CHARS) throw new Error("The sheet exceeds a limit.");
      return block;
    });
    results.push(result);
    const done: Promise<unknown> = result.finally(() => running.delete(done));
    running.add(done);
    // The race below or Promise.all reports a failure; without this it would also count as unhandled.
    done.catch(() => {});
  };

  const capacity = Math.min(parsers.blockBytes * 2, Math.max(MIN_BUFFER_BYTES, pkg.sizeOf(part)));
  /** Buffers of parsed blocks. Reusing them keeps the threads from waiting for memory. */
  const spare: Array<Uint8Array<ArrayBuffer>> = [];
  let buffer = new Uint8Array(capacity);
  let length = 0;
  await pkg.readBytes(part, async (chunk) => {
    if (length + chunk.length > buffer.length) throw new Error("A row is larger than a block, or the declared size is wrong.");
    buffer.set(chunk, length);
    length += chunk.length;
    if (length < parsers.blockBytes) return;
    const cut = lastRowTag(buffer, length);
    if (cut < 0) throw new Error("The part has no plain rows.");
    const block = buffer;
    buffer = spare.pop() ?? new Uint8Array(capacity);
    buffer.set(block.subarray(cut, length));
    length -= cut;
    start(block.subarray(0, cut), false);
    while (running.size >= parsers.parallel + WAITING_BLOCKS) await Promise.race(running);
  });
  start(buffer.subarray(0, length), true);
  return Promise.all(results);
}

/** Gives cells the shared formulas that earlier blocks define. */
function resolveFormulas(blocks: readonly ParsedBlock[]): void {
  const shared = new Map<string, FormulaAt>();
  for (const { firstRow, sheet, unresolved, shared: own } of blocks) {
    const formulas = new Map<number, string>();
    for (const { id, row, col } of unresolved) {
      const formulaAt = shared.get(id);
      if (!formulaAt) continue;
      const cell = cellIndex(sheet.grid, row - firstRow, col);
      // A formula that was never calculated: the block left the cell out, because it saw no formula.
      if (cell < 0) throw new Error("A cell without a value uses a formula from an earlier block.");
      formulas.set(cell, formulaAt(row, col));
    }
    if (formulas.size > 0) sheet.grid = withFormulas(sheet.grid, formulas);
    for (const [id, formula] of own) shared.set(id, movableFormula(formula));
  }
}

/** Characters as SheetHandler counts them: the longer of value and formula, per cell. */
function countChars({ grid }: PackedSheet): number {
  if (grid.formula === "") return grid.raw.length;
  let chars = 0;
  for (let i = 0; i < grid.cols.length; i++) {
    const rawLength = grid.rawEnd[i]! - (i === 0 ? 0 : grid.rawEnd[i - 1]!);
    chars += Math.max(rawLength, cellFormula(grid, i)?.length ?? 0);
  }
  return chars;
}

/** Parse the part in blocks. Fails when the part is not regular; `context.used` changes only on success. */
export async function parseSheetInBlocks(
  pkg: XlsxPackage,
  part: string,
  name: string,
  context: WorkbookContext,
  parsers: BlockParsers,
): Promise<PackedSheet> {
  const blocks = await readBlocks(pkg, part, parsers);
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i]!.firstRow <= blocks[i - 1]!.lastRow) throw new Error("Rows are out of order.");
  }
  resolveFormulas(blocks);

  const used = { ...context.used };
  for (const { sheet } of blocks) {
    used.cells += sheet.grid.cols.length;
    used.chars += countChars(sheet);
  }
  if (used.cells > MAX_WORKBOOK_CELLS || used.chars > MAX_WORKBOOK_CHARS) throw new Error("The workbook exceeds a limit.");
  const grid = joinGrids(blocks.map(({ firstRow, sheet }) => ({ firstRow, grid: sheet.grid })));
  used.rows += grid.rowCount;
  if (used.rows > MAX_WORKBOOK_ROWS) throw new Error("The workbook exceeds a limit.");
  Object.assign(context.used, used);
  return { name, merges: blocks.flatMap(({ sheet }) => sheet.merges).sort(), grid };
}
