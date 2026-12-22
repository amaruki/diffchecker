import { utils } from "xlsx";
import { parseIsoDate, serialToMs, type CellFormat } from "../format";
import { GridBuilder, type CellSink, type PackedSheet, type StoredType } from "../pack";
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

/** The cells of the current row. One set of arrays serves every row, because a large sheet has millions of cells. */
class RowCells {
  count = 0;
  readonly cols: number[] = [];
  readonly types: StoredType[] = [];
  readonly raws: string[] = [];
  readonly formatIds: number[] = [];
  readonly formulas: string[] = [];
  private isAscending = true;

  clear(): void {
    this.count = 0;
    this.isAscending = true;
  }

  add(col: number, type: StoredType, raw: string, formatId: number, formula: string): void {
    const i = this.count++;
    if (i > 0 && col <= this.cols[i - 1]!) this.isAscending = false;
    this.cols[i] = col;
    this.types[i] = type;
    this.raws[i] = raw;
    this.formatIds[i] = formatId;
    this.formulas[i] = formula;
  }

  /** Positions in column order, or null when that is the order of arrival. The last cell at a column wins. */
  order(): number[] | null {
    if (this.isAscending) return null;
    const byCol = new Map<number, number>();
    for (let i = 0; i < this.count; i++) byCol.set(this.cols[i]!, i);
    return [...byCol].sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  }
}

export interface SharedFormula {
  formula: string;
  row: number;
  col: number;
}

/** A cell that uses a shared formula which its own text does not define. */
export interface SharedFormulaUse {
  id: string;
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

/** Writes the cells of one worksheet part straight into a packed grid, one row at a time. */
export class SheetHandler implements XmlHandler {
  private readonly merges: string[] = [];
  readonly shared = new Map<string, SharedFormula>();
  readonly unresolved: SharedFormulaUse[] = [];
  hasUnorderedCells = false;

  private row = -1;
  private inRow = false;
  private readonly rowCells = new RowCells();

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
    private readonly grid: CellSink = new GridBuilder(context.formats, context.date1904),
  ) {}

  /** The last row read, with or without cells. Set it when something else read the rows before the next one. */
  get lastRow(): number {
    return this.row;
  }

  set lastRow(row: number) {
    this.row = row;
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
    this.rowCells.clear();
  }

  private closeRow(): void {
    this.inRow = false;
    const cells = this.rowCells;
    if (cells.count === 0) return;
    const order = cells.order();
    const count = order?.length ?? cells.count;
    if (order) this.hasUnorderedCells = true;
    if (this.row >= MAX_SHEET_ROWS) {
      throw new WorkbookParseError(`Sheet "${this.name}" exceeds the ${MAX_SHEET_ROWS.toLocaleString()}-row limit.`);
    }
    const { used } = this.context;
    used.cells += count;
    if (used.cells > MAX_WORKBOOK_CELLS) {
      throw new WorkbookParseError(`This workbook exceeds the ${MAX_WORKBOOK_CELLS.toLocaleString()}-cell browser safety limit.`);
    }
    for (let k = 0; k < count; k++) {
      const i = order ? order[k]! : k;
      const raw = cells.raws[i]!;
      const formula = cells.formulas[i]!;
      used.chars += Math.max(raw.length, formula.length);
      this.grid.add(this.row, cells.cols[i]!, cells.types[i]!, raw, cells.formatIds[i]!, formula);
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
    this.rowCells.add(this.col, content.type, content.raw, this.formatId, formula);
  }

  /** The cell's own formula, or the one it shares with an earlier cell, moved to this position. */
  private resolveFormula(): string {
    const id = this.sharedId;
    if (this.formula !== "") {
      const formula = this.formula.replace(FUTURE_FUNCTION_PREFIX, "");
      if (id !== undefined) this.shared.set(id, { formula, row: this.row, col: this.col });
      return formula;
    }
    if (id === undefined) return "";
    const source = this.shared.get(id);
    if (source) return shiftFormula(source.formula, this.row - source.row, this.col - source.col);
    this.unresolved.push({ id, row: this.row, col: this.col });
    return "";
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
