import { utils } from "xlsx";
import { parseIsoDate, serialToMs, type CellFormat } from "../format";
import { GridBuilder, type PackedSheet, type StoredType } from "../pack";
import { MAX_SHEET_COLS, MAX_SHEET_ROWS, MAX_WORKBOOK_CELLS, MAX_WORKBOOK_CHARS, MAX_WORKBOOK_ROWS, WorkbookParseError } from "./limits";
import { shiftFormula } from "./sharedFormula";
import { attribute, eachAttribute, type XmlHandler, type XmlTag } from "./xml";

/** Workbook-level data that every sheet reads. */
export interface WorkbookContext {
  strings: string[];
  /** By style index. Never empty: a cell without a style uses entry 0, as in Excel. */
  formats: CellFormat[];
  date1904: boolean;
  /** Totals over the sheets parsed so far. */
  used: { cells: number; rows: number; chars: number };
}

interface CellContent {
  type: StoredType;
  raw: string;
}

interface ParsedCell extends CellContent {
  col: number;
  formatId: number;
  formula: string;
}

interface SharedFormula {
  formula: string;
  row: number;
  col: number;
}

const FUTURE_FUNCTION_PREFIX = /_xlfn\./g;

/** 0-based column of the cell reference at `start`, such as "AB12"; -1 when it has no column letters. */
function columnAt(xml: string, start: number, end: number): number {
  let col = 0;
  for (let i = start; i < end; i++) {
    const c = xml.charCodeAt(i) - 64;
    if (c < 1 || c > 26) break;
    col = col * 26 + c;
  }
  return col - 1;
}

/** Excel writes cells in column order; some generators do not. The last cell at a position wins. */
function inColumnOrder(cells: ParsedCell[]): ParsedCell[] {
  if (cells.every((c, i) => i === 0 || c.col > cells[i - 1]!.col)) return cells;
  return [...new Map(cells.map((c) => [c.col, c])).values()].sort((a, b) => a.col - b.col);
}

/** Writes the cells of one worksheet part straight into a packed grid, one row at a time. */
export class SheetHandler implements XmlHandler {
  private readonly grid: GridBuilder;
  private readonly merges: string[] = [];
  private readonly shared = new Map<string, SharedFormula>();

  private row = -1;
  private inRow = false;
  private rowCells: ParsedCell[] = [];

  private inCell = false;
  private col = -1;
  private cellType = "";
  private formatId = 0;
  private value = "";
  private hasValue = false;
  private inline = "";
  private formula = "";
  private sharedId: string | undefined;

  /** The element whose character data belongs to the current cell. */
  private target: "value" | "formula" | "inline" | null = null;
  private inPhonetic = false;

  constructor(
    private readonly name: string,
    private readonly context: WorkbookContext,
  ) {
    this.grid = new GridBuilder(context.formats, context.date1904);
  }

  open(name: string, tag: XmlTag): void {
    if (this.inCell) {
      if (name === "v") {
        this.target = "value";
      } else if (name === "f") {
        this.target = "formula";
        this.sharedId = attribute(tag, "t") === "shared" ? attribute(tag, "si") : undefined;
      } else if (name === "rPh") {
        this.inPhonetic = true;
      } else if (name === "t" && !this.inPhonetic) {
        this.target = "inline";
      }
    } else if (this.inRow) {
      if (name === "c") this.openCell(tag);
    } else if (name === "row") {
      this.openRow(tag);
    } else if (name === "mergeCell") {
      const ref = attribute(tag, "ref");
      if (ref) this.merges.push(utils.encode_range(utils.decode_range(ref)));
    }
  }

  close(name: string): void {
    if (this.inCell) {
      if (name === "c") this.closeCell();
      else if (name === "rPh") this.inPhonetic = false;
      else if (name === "v" || name === "f" || name === "t") this.target = null;
    } else if (name === "row" && this.inRow) {
      this.closeRow();
    }
  }

  text(value: string): void {
    if (this.target === "value") {
      this.value += value;
      this.hasValue = true;
    } else if (this.target === "formula") {
      this.formula += value;
    } else if (this.target === "inline") {
      this.inline += value;
    }
  }

  finish(): PackedSheet {
    const { used } = this.context;
    const grid = this.grid.finish();
    used.rows += grid.rowCount;
    if (used.rows > MAX_WORKBOOK_ROWS) {
      throw new WorkbookParseError(`This workbook exceeds the ${MAX_WORKBOOK_ROWS.toLocaleString()}-row browser safety limit.`);
    }
    return { name: this.name, merges: this.merges.sort(), grid };
  }

  private openRow(tag: XmlTag): void {
    const previous = this.row;
    const ref = attribute(tag, "r");
    this.row = ref === undefined ? previous + 1 : parseInt(ref, 10) - 1;
    if (!(this.row > previous)) {
      throw new WorkbookParseError(`Sheet "${this.name}" has rows out of order. Open it in Excel, save it, and try again.`);
    }
    this.inRow = true;
    this.col = -1;
    this.rowCells = [];
  }

  private closeRow(): void {
    this.inRow = false;
    const cells = inColumnOrder(this.rowCells);
    if (cells.length === 0) return;
    if (this.row >= MAX_SHEET_ROWS) {
      throw new WorkbookParseError(`Sheet "${this.name}" exceeds the ${MAX_SHEET_ROWS.toLocaleString()}-row limit.`);
    }
    const { used } = this.context;
    used.cells += cells.length;
    if (used.cells > MAX_WORKBOOK_CELLS) {
      throw new WorkbookParseError(`This workbook exceeds the ${MAX_WORKBOOK_CELLS.toLocaleString()}-cell browser safety limit.`);
    }
    for (const c of cells) {
      used.chars += Math.max(c.raw.length, c.formula.length);
      this.grid.add(this.row, c.col, c.type, c.raw, c.formatId, c.formula);
    }
    if (used.chars > MAX_WORKBOOK_CHARS) {
      throw new WorkbookParseError("This workbook contains more text than the browser can hold.");
    }
  }

  private openCell(tag: XmlTag): void {
    const { xml } = tag;
    let col = -1;
    this.cellType = "n";
    this.formatId = 0;
    eachAttribute(tag, (nameStart, nameEnd, valueStart, valueEnd) => {
      if (nameEnd - nameStart !== 1) return;
      const name = xml.charCodeAt(nameStart);
      if (name === 114 /* r */) col = columnAt(xml, valueStart, valueEnd);
      else if (name === 115 /* s */) this.formatId = Number(xml.slice(valueStart, valueEnd));
      else if (name === 116 /* t */) this.cellType = xml.slice(valueStart, valueEnd);
    });
    this.col = col >= 0 ? col : this.col + 1;
    this.value = "";
    this.hasValue = false;
    this.inline = "";
    this.formula = "";
    this.sharedId = undefined;
    this.inCell = true;
  }

  private closeCell(): void {
    this.inCell = false;
    this.target = null;
    const formula = this.resolveFormula();
    const content = this.readContent(formula !== "");
    if (!content) return;
    if (this.col >= MAX_SHEET_COLS) {
      throw new WorkbookParseError(`Sheet "${this.name}" exceeds the ${MAX_SHEET_COLS.toLocaleString()}-column limit.`);
    }
    this.rowCells.push({ col: this.col, type: content.type, raw: content.raw, formatId: this.formatId, formula });
  }

  /** The cell's own formula, or the one it shares with an earlier cell, moved to this position. */
  private resolveFormula(): string {
    const id = this.sharedId;
    if (this.formula !== "") {
      const formula = this.formula.replace(FUTURE_FUNCTION_PREFIX, "");
      if (id !== undefined) this.shared.set(id, { formula, row: this.row, col: this.col });
      return formula;
    }
    const source = id === undefined ? undefined : this.shared.get(id);
    return source ? shiftFormula(source.formula, this.row - source.row, this.col - source.col) : "";
  }

  /** Null when the cell holds only a style. */
  private readContent(hasFormula: boolean): CellContent | null {
    const { value } = this;
    switch (this.cellType) {
      case "n":
        if (this.hasValue) return this.readNumber(parseFloat(value));
        // A formula that was never calculated: Excel shows 0 until it recalculates.
        return hasFormula ? this.readNumber(0) : null;
      case "s": {
        if (!this.hasValue) return null;
        const raw = this.context.strings[Number(value)];
        if (raw === undefined) throw new WorkbookParseError(`The file is corrupted (sheet "${this.name}" refers to missing text).`);
        return { type: "s", raw };
      }
      case "inlineStr":
        return { type: "s", raw: this.inline };
      case "b":
        return { type: "b", raw: String(value === "1" || value === "true") };
      case "d": {
        if (!this.hasValue) return null;
        const ms = parseIsoDate(value, this.context.date1904);
        return { type: "dateIso", raw: Number.isNaN(ms) ? value : new Date(ms).toISOString() };
      }
      case "e":
        return { type: "e", raw: value };
      default:
        return { type: "s", raw: value };
    }
  }

  /** Numbers under a date format are dates, so a changed date shows and compares as one. */
  private readNumber(value: number): CellContent {
    const { formats, date1904 } = this.context;
    const isDate = formats[this.formatId]?.isDate === true && !Number.isNaN(serialToMs(value, date1904));
    return { type: isDate ? "dateSerial" : "n", raw: String(value) };
  }
}
