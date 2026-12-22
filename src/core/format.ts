import { SSF } from "xlsx";

/**
 * Number formats: how a stored value becomes the text Excel shows. Runs only for cells on
 * screen, because formatting every cell of a large workbook takes longer than parsing it.
 */

/** The display-related part of one cell style (a `cellXfs` entry). */
export interface CellFormat {
  /** Number format code, e.g. "#,##0.00". */
  code: string;
  isDate: boolean;
  /** False when text shows unchanged, which skips the formatter for most string cells. */
  affectsText: boolean;
}

export const GENERAL_CODE = "General";
const DAY_MS = 86_400_000;
/** Largest distance from 1970 that a JavaScript Date can hold. */
const MAX_DATE_MS = 8.64e15;
const EPOCH_1900 = Date.UTC(1899, 11, 30);
/** Days between the 1900 and 1904 date systems. */
const OFFSET_1904 = 1462;

/** Format ids that Excel defines by locale without writing their codes to the file: [first, last, code]. */
const LOCALE_FORMATS: ReadonlyArray<readonly [number, number, string]> = [
  [5, 5, '"$"#,##0_);\\("$"#,##0\\)'],
  [6, 6, '"$"#,##0_);[Red]\\("$"#,##0\\)'],
  [7, 7, '"$"#,##0.00_);\\("$"#,##0.00\\)'],
  [8, 8, '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'],
  [27, 31, "m/d/yy"],
  [32, 35, "h:mm:ss"],
  [36, 36, "m/d/yy"],
  [41, 41, '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)'],
  [42, 42, '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)'],
  [43, 43, '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)'],
  [44, 44, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)'],
  [50, 58, "m/d/yy"],
];

/** Copied once: SheetJS lets any later `read` call add workbook-specific codes to its shared table. */
const BUILT_IN_FORMATS: Readonly<Record<number, string>> = { ...SSF.get_table() };

/** `custom` holds the format codes the workbook defines, by id. */
export function resolveFormat(id: number, custom: ReadonlyMap<number, string>): CellFormat {
  const code =
    custom.get(id) ??
    LOCALE_FORMATS.find(([first, last]) => id >= first && id <= last)?.[2] ??
    BUILT_IN_FORMATS[id] ??
    GENERAL_CODE;
  return {
    code,
    isDate: SSF.is_date(code),
    affectsText: code !== "@" && (code.includes("@") || code.split(";").length > 3),
  };
}

export const GENERAL_FORMAT: CellFormat = { code: GENERAL_CODE, isDate: false, affectsText: false };

/** Display text of a value under a format. Codes SheetJS cannot interpret show the value in General format. */
function display(value: number | string, format: CellFormat, date1904: boolean): string {
  try {
    return SSF.format(format.code, value, { date1904 });
  } catch {
    return typeof value === "number" ? SSF.format(GENERAL_CODE, value) : value;
  }
}

/** Text that a string or boolean cell shows; formats such as `"<"@">"` add to it. */
export function displayText(value: string, format: CellFormat): string {
  return format.affectsText && value !== "" ? display(value, format, false) : value;
}

export function displayNumber(value: number, format: CellFormat, date1904: boolean): string {
  if (format.code === GENERAL_CODE) return generalText(value, String(value));
  // The formatter returns nothing for a number it cannot show as a date.
  return display(value, format, date1904) || String(value);
}

export function displayDate(serial: number, format: CellFormat, date1904: boolean): string {
  return display(serial, format, date1904);
}

/** General format shows at most 11 characters, so a shorter plain decimal is its own display text; SheetJS is slow at that. */
export function generalText(value: number, raw: string): string {
  const size = Math.abs(value);
  const isPlain = value === 0 || (size >= 1e-4 && size < 1e10);
  return isPlain && raw.length <= 11 ? raw : SSF.format(GENERAL_CODE, value);
}

/** Milliseconds since the Unix epoch; NaN for serials without a real date: Excel's fictitious 1900-02-29 and out-of-range values. */
export function serialToMs(value: number, date1904: boolean): number {
  const serial = date1904 ? value + OFFSET_1904 : value;
  if (serial >= 60 && serial < 61) return NaN;
  // What `new Date(ms).getTime()` returns, without an object per date.
  const ms = Math.trunc((serial > 60 ? serial : serial + 1) * DAY_MS + EPOCH_1900);
  return Math.abs(ms) <= MAX_DATE_MS ? ms + 0 : NaN;
}

export function msToSerial(ms: number, date1904: boolean): number {
  const serial = (ms - EPOCH_1900) / DAY_MS;
  if (!date1904) return serial < 60 ? serial - 1 : serial;
  const shifted = serial - OFFSET_1904;
  return shifted < -1402 ? shifted - 1 : shifted;
}

const ISO_TIME = /^(\d+):(\d+)(?::(\d+))?(?:\.(\d+))?$/;
const ISO_LOCAL = /^(\d+)-(\d+)-(\d+)(?:[T ](\d+):(\d+)(?::(\d+))?(?:\.(\d+))?)?$/;

const millis = (fraction: string | undefined): number => (fraction === undefined ? 0 : Number(fraction.padEnd(3, "0").slice(0, 3)));

/** Dates without a time zone are read as UTC, so the result does not depend on the browser's zone. */
export function parseIsoDate(source: string, date1904: boolean): number {
  const time = ISO_TIME.exec(source);
  if (time) {
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
    return base + ((Number(time[1]) * 60 + Number(time[2])) * 60 + Number(time[3] ?? 0)) * 1000 + millis(time[4]);
  }
  const m = ISO_LOCAL.exec(source);
  if (!m) return Date.parse(source);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), millis(m[7]));
}
