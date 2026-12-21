/** Thrown for any file the app cannot read. `message` is shown to the user as is. */
export class WorkbookParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbookParseError";
  }
}

/** Files above this size are rejected before parsing to protect browser memory. */
export const MAX_WORKBOOK_BYTES = 100 * 1024 * 1024;
/**
 * Maximum total uncompressed ZIP bytes. Parts are inflated as a stream and never held whole,
 * so this bounds the parse time of a ZIP bomb; the cell and text limits below bound memory.
 */
export const MAX_UNCOMPRESSED_BYTES = 2048 * 1024 * 1024;
/** Maximum ZIP archive entry count allowed. */
export const MAX_ZIP_ENTRIES = 10_000;
/** Maximum non-empty cells allowed across all sheets in a single workbook. */
export const MAX_WORKBOOK_CELLS = 15_000_000;
/** Maximum total rows allocated across all sheets combined (guards multi-sheet sparse row bombs). */
export const MAX_WORKBOOK_ROWS = 2_000_000;
/**
 * Maximum characters per packed text field of a workbook, and for its shared string table.
 * Stays below V8's string length limit (2^29 - 24) and stops one long shared string that
 * millions of cells reference from exhausting memory.
 */
export const MAX_WORKBOOK_CHARS = 2 ** 28;
/** Excel's maximum row count; guards against malformed sparse-row metadata. */
export const MAX_SHEET_ROWS = 1_048_576;
/** Excel's maximum column count (A..XFD). */
export const MAX_SHEET_COLS = 16_384;
