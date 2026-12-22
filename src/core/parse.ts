import { GENERAL_FORMAT, type CellFormat } from "./format";
import { HASH_SEED } from "./idTable";
import { GridBuilder, type PackedSheet, type PackedWorkbook } from "./pack";
import { WorkbookParseError } from "./xlsx/limits";
import { SharedStringsHandler } from "./xlsx/sharedStrings";
import { encodeSharedText } from "./xlsx/sharedText";
import { inThisThread, parseSheetInBlocks, type BlockParsers, type OpenBlockParsers } from "./xlsx/sheetBlocks";
import { SheetHandler, type WorkbookContext } from "./xlsx/sheet";
import { StylesHandler } from "./xlsx/styles";
import { attributes, XmlScanner, type XmlHandler } from "./xlsx/xml";
import { XlsxPackage } from "./xlsx/zip";

interface Relationship {
  id: string;
  /** Last segment of the relationship type, e.g. "worksheet". Transitional and strict files differ only before it. */
  kind: string;
  /** Part name inside the package. */
  target: string;
}

const LAST_SEGMENT = /[^/]*$/;

async function parsePart<H extends XmlHandler>(pkg: XlsxPackage, part: string, handler: H): Promise<H> {
  const scanner = new XmlScanner(part, handler);
  await pkg.readText(part, (text) => scanner.push(text));
  scanner.end();
  return handler;
}

/** Call `onOpen` for every element of a small part. */
async function readElements(pkg: XlsxPackage, part: string, onOpen: (name: string, attrs: Map<string, string>) => void): Promise<void> {
  await parsePart(pkg, part, { open: (name, tag) => onOpen(name, attributes(tag)), close() {}, text() {} });
}

/** Relationships of `source` ("" for the package itself). */
async function readRelationships(pkg: XlsxPackage, source: string): Promise<Relationship[]> {
  const file = LAST_SEGMENT.exec(source)![0];
  const folder = source.slice(0, source.length - file.length);
  const out: Relationship[] = [];
  await readElements(pkg, `${folder}_rels/${file}.rels`, (name, attrs) => {
    if (name !== "Relationship" || attrs.get("TargetMode") === "External") return;
    out.push({
      id: attrs.get("Id") ?? "",
      kind: LAST_SEGMENT.exec(attrs.get("Type") ?? "")![0],
      target: resolvePart(folder, attrs.get("Target") ?? ""),
    });
  });
  return out;
}

/** Resolve a relationship target against the folder of the part that declares it. */
function resolvePart(folder: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const path: string[] = [];
  for (const segment of `${folder}${target}`.split("/")) {
    if (segment === "..") path.pop();
    else if (segment !== "." && segment !== "") path.push(segment);
  }
  return path.join("/");
}

/** `sheets` keep workbook order; `relId` points to the part that holds the sheet. */
async function readWorkbookPart(pkg: XlsxPackage, part: string): Promise<{ sheets: Array<{ name: string; relId: string }>; date1904: boolean }> {
  const sheets: Array<{ name: string; relId: string }> = [];
  let date1904 = false;
  await readElements(pkg, part, (name, attrs) => {
    if (name === "workbookPr") {
      const flag = attrs.get("date1904");
      date1904 = flag === "1" || flag === "true";
    } else if (name === "sheet") {
      // The prefix of r:id is the file's choice, so match on the local name.
      const relId = [...attrs].find(([key]) => key.endsWith(":id"))?.[1] ?? "";
      sheets.push({ name: attrs.get("name") ?? "", relId });
    }
  });
  return { sheets, date1904 };
}

/** Chart, dialog and macro sheets have no cells; they show as empty sheets. */
function emptySheet(name: string): PackedSheet {
  return { name, merges: [], grid: new GridBuilder().finish() };
}

async function parseSheet(pkg: XlsxPackage, part: string, name: string, context: WorkbookContext, parsers: BlockParsers | null): Promise<PackedSheet> {
  if (parsers) {
    try {
      return await parseSheetInBlocks(pkg, part, name, context, parsers);
    } catch {
      // The part is irregular or damaged, or a thread stopped. Reading it as a whole below settles
      // which, and throws the message for the user when the file is at fault.
    }
  }
  return (await parsePart(pkg, part, new SheetHandler(name, context))).finish();
}

/**
 * Parse an .xlsx or .xlsm file. Sheets stream from the inflater into packed grids, because
 * a large sheet's XML exceeds V8's string limit and an object per cell exhausts the heap.
 * `onProgress` receives the share of the content read so far, from 0 to 1.
 * `openParsers` can give large sheets more threads; by default, everything parses in this one.
 */
export async function parseWorkbook(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress: (fraction: number) => void = () => {},
  openParsers: OpenBlockParsers = (workbook) => inThisThread({ ...workbook, hashSeed: HASH_SEED }),
): Promise<PackedWorkbook> {
  /** Unknown until the relationships name the parts to read. */
  let expected = Infinity;
  const pkg = new XlsxPackage(new Uint8Array(buffer), (inflated) => onProgress(Math.min(1, inflated / expected)));
  const workbookPart = pkg.has("_rels/.rels")
    ? ((await readRelationships(pkg, "")).find((r) => r.kind === "officeDocument")?.target ?? "xl/workbook.xml")
    : "xl/workbook.xml";
  if (workbookPart.endsWith(".bin")) {
    throw new WorkbookParseError('Unsupported format "xlsb". Only .xlsx and .xlsm files are supported.');
  }
  if (!pkg.has(workbookPart)) throw new WorkbookParseError("This file is not an Excel workbook.");

  const { sheets, date1904 } = await readWorkbookPart(pkg, workbookPart);
  if (sheets.length === 0) throw new WorkbookParseError("The workbook contains no sheets.");
  const relationships = await readRelationships(pkg, workbookPart);
  const partOf = (kind: string) => relationships.find((r) => r.kind === kind)?.target;

  const stylesPart = partOf("styles");
  const stringsPart = partOf("sharedStrings");
  const sheetParts = relationships.filter((r) => r.kind === "worksheet").map((r) => r.target);
  expected = [stylesPart, stringsPart, ...sheetParts].reduce((sum, part) => sum + (part ? pkg.sizeOf(part) : 0), 0);
  const formats: CellFormat[] = stylesPart ? (await parsePart(pkg, stylesPart, new StylesHandler())).formats : [];
  if (formats.length === 0) formats.push(GENERAL_FORMAT);
  const context: WorkbookContext = {
    formats,
    strings: stringsPart ? (await parsePart(pkg, stringsPart, new SharedStringsHandler())).strings : [],
    date1904,
    used: { cells: 0, rows: 0, chars: 0 },
  };

  const largestSheet = sheetParts.reduce((max, part) => Math.max(max, pkg.sizeOf(part)), 0);
  const text = encodeSharedText(context.strings);
  const parsers = text && openParsers({ formats, text, date1904 }, largestSheet);
  try {
    const parsed: PackedSheet[] = [];
    for (const { name, relId } of sheets) {
      const rel = relationships.find((r) => r.id === relId);
      if (!rel) throw new WorkbookParseError(`The file is corrupted (sheet "${name}" has no content).`);
      parsed.push(rel.kind === "worksheet" ? await parseSheet(pkg, rel.target, name, context, parsers) : emptySheet(name));
    }
    return { fileName, sheets: parsed };
  } finally {
    parsers?.close();
  }
}
