import { hashCells } from "../src/core/valueHash";
import { createBlockParser, type OpenBlockParsers } from "../src/core/xlsx/sheetBlocks";
import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { generalText } from "../src/core/format";
import { cellIndex, readCell, type PackedWorkbook, type PackedGrid } from "../src/core/pack";
import { parseWorkbook } from "../src/core/parse";
import { movableFormula } from "../src/core/xlsx/sharedFormula";
import { attribute, attributes, decodeXml, XmlScanner, type XmlTag } from "../src/core/xlsx/xml";
import { XlsxPackage } from "../src/core/xlsx/zip";

const encoder = new TextEncoder();

/** A real ZIP archive with deflated parts. `declared` overrides the uncompressed size in the directory. */
function zip(parts: Record<string, string>, declared?: number): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const nameBytes = encoder.encode(name);
    const raw = encoder.encode(content);
    const data = new Uint8Array(deflateRawSync(raw));
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, 8, true);
    local.setUint16(26, nameBytes.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(10, 8, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, declared ?? raw.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);
    directory.push(new Uint8Array(central.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, Object.keys(parts).length, true);
  end.setUint32(12, directory.reduce((n, d) => n + d.length, 0), true);
  end.setUint32(16, offset, true);
  // Copied, because the bytes of a small Buffer sit in a larger shared one.
  return new Uint8Array(Buffer.concat([...chunks, ...directory, new Uint8Array(end.buffer)])).buffer;
}

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function xlsx({ sheet, strings = [], formats = "", workbookPr = "" }: { sheet: string; strings?: string[]; formats?: string; workbookPr?: string }): ArrayBuffer {
  return zip({
    "[Content_Types].xml": "<Types/>",
    "_rels/.rels": `<Relationships><Relationship Id="r1" Type="${REL}/officeDocument" Target="/xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook>${workbookPr}<sheets><sheet name="A &amp; B" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet>${formats || '<cellXfs><xf numFmtId="0"/></cellXfs>'}</styleSheet>`,
    "xl/sharedStrings.xml": `<sst>${strings.join("")}</sst>`,
    "xl/worksheets/sheet1.xml": sheet,
  });
}

const rows = (xml: string): string => `<worksheet><sheetData>${xml}</sheetData></worksheet>`;

function read(wb: PackedWorkbook, row: number, col: number) {
  const { grid } = wb.sheets[0]!;
  const i = cellIndex(grid, row, col);
  return i < 0 ? null : readCell(grid, i);
}

describe("streaming sheet parser", () => {
  test("reads cells that span many inflated chunks", async () => {
    const count = 30_000;
    const xml = Array.from({ length: count }, (_, r) => `<row r="${r + 1}"><c r="A${r + 1}"><v>${r}</v></c><c r="B${r + 1}" t="inlineStr"><is><t>é😀 ${r}</t></is></c></row>`);
    const wb = await parseWorkbook(xlsx({ sheet: rows(xml.join("")) }), "big.xlsx");
    const { grid } = wb.sheets[0]!;
    expect([grid.rowCount, grid.colCount, grid.cols.length]).toEqual([count, 2, count * 2]);
    for (let r = 0; r < count; r += 997) {
      expect(read(wb, r, 0)).toEqual({ type: "n", raw: String(r), text: String(r), formula: null });
      expect(read(wb, r, 1)?.text).toBe(`é😀 ${r}`);
    }
  });

  test("reads prefixed tags, rich text without phonetics, missing references and unordered cells", async () => {
    const wb = await parseWorkbook(
      xlsx({
        strings: ["<si><r><t>Hello </t></r><r><t>world</t></r><rPh sb='0' eb='1'><t>HIDDEN</t></rPh></si>", "<si/>"],
        sheet: `<x:worksheet><x:sheetData><x:row r='2'><x:c r='C2' t='s'><x:v>0</x:v></x:c><x:c r='A2'><x:v>1</x:v></x:c></x:row><x:row><x:c><x:v>7</x:v></x:c><x:c t="s"><x:v>1</x:v></x:c><x:c s="0"/></x:row></x:sheetData><x:mergeCells><x:mergeCell ref="A1:B1"/></x:mergeCells></x:worksheet>`,
      }),
      "x.xlsx",
    );
    expect(wb.sheets[0]).toMatchObject({ name: "A & B", merges: ["A1:B1"], grid: { rowCount: 3, colCount: 3 } });
    expect([read(wb, 1, 0)?.text, read(wb, 1, 2)?.text, read(wb, 2, 0)?.text, read(wb, 2, 1)?.text]).toEqual(["1", "Hello world", "7", ""]);
    expect(read(wb, 2, 2)).toBeNull();
  });

  test("moves shared formulas to each cell and keeps formulas without a cached value", async () => {
    const wb = await parseWorkbook(
      xlsx({
        sheet: rows(
          `<row r="1"><c r="C1"><f t="shared" ref="C1:C2" si="0">A1*$B$1+_xlfn.SUM(A:A)</f><v>2</v></c></row><row r="2"><c r="C2"><f t="shared" si="0"/><v>4</v></c><c r="D2"><f>A1&lt;2</f></c></row>`,
        ),
      }),
      "f.xlsx",
    );
    expect(read(wb, 0, 2)?.formula).toBe("A1*$B$1+SUM(A:A)");
    expect(read(wb, 1, 2)).toEqual({ type: "n", raw: "4", text: "4", formula: "A2*$B$1+SUM(A:A)" });
    expect(read(wb, 1, 3)).toEqual({ type: "n", raw: "0", text: "0", formula: "A1<2" });
  });

  test("applies number formats and both date systems", async () => {
    const formats = `<numFmts><numFmt numFmtId="164" formatCode="[&gt;100]&quot;big&quot;;0.0"/></numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs>`;
    const sheet = rows(`<row r="1"><c r="A1" s="1"><v>45352</v></c><c r="B1" s="2"><v>500</v></c><c r="C1" s="1"><v>1e+21</v></c></row>`);
    const wb1900 = await parseWorkbook(xlsx({ sheet, formats }), "1900.xlsx");
    expect(read(wb1900, 0, 0)).toEqual({ type: "d", raw: "2024-03-01T00:00:00.000Z", text: "3/1/24", formula: null });
    expect(read(wb1900, 0, 1)?.text).toBe("big");
    // Out-of-range dates keep their number, so two different ones still compare as different.
    expect(read(wb1900, 0, 2)).toEqual({ type: "n", raw: "1e+21", text: "1e+21", formula: null });
    const wb1904 = await parseWorkbook(xlsx({ sheet, formats, workbookPr: '<workbookPr date1904="1"/>' }), "1904.xlsx");
    expect(read(wb1904, 0, 0)?.raw).toBe("2028-03-02T00:00:00.000Z");
  });

  test.each([
    ["truncated XML", "<worksheet><sheetData><row r='1'>", /incomplete XML/],
    ["a missing shared string", rows(`<row r="1"><c r="A1" t="s"><v>5</v></c></row>`), /missing text/],
    ["a row beyond Excel's limit", rows(`<row r="1048577"><c r="A1048577"><v>1</v></c></row>`), /row limit/],
    ["a column beyond Excel's limit", rows(`<row r="1"><c r="XFE1"><v>1</v></c></row>`), /column limit/],
    ["rows out of order", rows(`<row r="2"/><row r="1"/>`), /out of order/],
  ])("rejects %s", async (_label, sheet, pattern) => {
    await expect(parseWorkbook(xlsx({ sheet }), "bad.xlsx")).rejects.toThrow(pattern);
  });
});

test("a part whose compressed data is damaged is rejected", async () => {
  const buffer = zip({ "[Content_Types].xml": "<Types/>", "a.xml": "<a>".padEnd(5_000, "text ") });
  const bytes = new Uint8Array(buffer);
  bytes.fill(0xff, 30 + "[Content_Types].xml".length + 12 + 30 + "a.xml".length, 30 + "[Content_Types].xml".length + 12 + 30 + "a.xml".length + 20);
  await expect(new XlsxPackage(bytes, () => {}).readText("a.xml", () => {})).rejects.toThrow(/corrupted/);
});

test("XML events do not depend on where the chunks split", () => {
  const xml = `<?xml version="1.0"?><!-- <no> --><a k="x>y"><b/>t&amp;1<![CDATA[<raw&amp;>]]><n:c d='"'>_x0041_&#x1F600;</n:c></a>`;
  const events = (size: number): string => {
    const out: string[] = [];
    const scanner = new XmlScanner("t.xml", {
      open: (name, tag) => out.push(`<${name}${JSON.stringify([...attributes(tag)])}`),
      close: (name) => out.push(`/${name}`),
      text: (value) => out.push(`"${value}`),
    });
    for (let i = 0; i < xml.length; i += size) scanner.push(xml.slice(i, i + size));
    scanner.end();
    return out.join("\n");
  };
  const whole = events(xml.length);
  expect(whole).toBe(['<a[["k","x>y"]]', "<b[]", "/b", '"t&1', '"<raw&amp;>', '<c[["d","\\""]]', '"A😀', "/c", "/a"].join("\n"));
  for (let size = 1; size < 20; size++) expect(events(size)).toBe(whole);
});

test("an endless XML token is rejected instead of rescanned forever", () => {
  const scanner = new XmlScanner("t.xml", { open() {}, close() {}, text() {} });
  scanner.push("<a>");
  expect(() => {
    for (let i = 0; i < 100; i++) scanner.push("x".repeat(100_000));
  }).toThrow(/too long/);
});

test("attribute reads exact names only", () => {
  const source = `c xr:r="no" rr="no" r="B2" s='3'`;
  const tag: XmlTag = { xml: `<${source}>`, start: 1, end: source.length + 1 };
  expect([attribute(tag, "r"), attribute(tag, "s"), attribute(tag, "t")]).toEqual(["B2", "3", undefined]);
  expect(decodeXml("a_b &unknown; &#99999999; \r\n")).toBe("a_b &unknown; &#99999999; \n");
});

test("a shared formula moves relative references only", () => {
  const at = movableFormula({ formula: "A1+$A1+A$1+$A$1+LOG10(B2)+Sheet1!C3+TAXES2024", row: 4, col: 6 });
  expect(at(6, 7)).toBe("B3+$A3+B$1+$A$1+LOG10(C4)+Sheet1!D5+TAXES2024");
});

/** In two parts, as a comparison with pauses computes them. */
function exactHashes(grid: PackedGrid, seed: number): Int32Array {
  const hashes = new Int32Array(grid.cols.length);
  const half = hashes.length >> 1;
  for (const [from, to] of [[0, half], [half, hashes.length]] as const) hashCells(grid, { ignoreCase: false, trimWhitespace: false }, seed, hashes, from, to);
  return hashes;
}

test("plain cells read the same as cells in any other form", async () => {
  const numbers = ["0", "-0", "7", "-7", "007", "00", "1.50", "1.0", "0.5", "-12.25", ".5", "5.", "-", "1.2.3", "0.00001", "0.000001", "0.0000001", "0.00000012", "1e3", "1E-7", "123456789012345", "1234567890123456", "12345678901.2345", "0.1000000000000000055", "+5", " 5", "5 ", "1_0", "5&#48;", "1_x0030_"];
  const cells = [
    ...numbers.flatMap((v) => [`<c r="A1"><v>${v}</v></c>`, `<c r="B1" s="1"><v>${v}</v></c>`]),
    '<c r="C1" t="b"><v>1</v></c>', '<c r="C1" t="b"><v>0</v></c>', '<c r="C1" t="b"><v>true</v></c>',
    '<c r="C1" t="s"><v>1</v></c>', '<c r="C1" s="1" t="s"><v>0</v></c>', '<c r="C1" t="str"><v>a&amp;b</v></c>', '<c r="C1" t="e"><v>#N/A</v></c>',
    '<c><v>4</v></c>', "<c r='D1'><v>4</v></c>", '<c r="D1" cm="1"><v>4</v></c>', '<c r="D1" s="1"/>', '<c r="D1"><v></v></c>', '<c r="D1" t="n"><f>A1+1</f><v>4</v></c>',
    '<c r="E1" t="str"><f>A1&amp;"x"</f><v>4x</v></c>', '<c r="E1" t="str"><f>B1</f><v>text</v></c>', '<c r="E1"><f>_xlfn.X(A1)</f><v>4</v></c>', '<c r="E1"><f>B1</f></c>', '<c r="E1" t="str"><f></f><v></v></c>',
    '<c r="F1" t="inlineStr"><is><t>plain</t></is></c>', '<c r="F1" t="inlineStr"><is><t>é_x000D_</t></is></c>', '<c r="F1" t="inlineStr"><is><r><t>a</t></r><r><t>b</t></r></is></c>', '<c r="A1"><v>1</v></c>', '<c r="AAA1"><v>1</v></c>', '<c r="G1" t="s"><v>2</v></c>',
  ];
  // Two cells per row also cover a cell without a reference, and cells out of column order.
  const sheetOf = (xml: string[]) => rows(xml.map((c, i) => `<row r="${i + 1}"><c r="B${i + 1}"><v>9</v></c>${c}</row>`).join(""));
  const parts = {
    formats: '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>',
    strings: ["<si><t>zero</t></si>", "<si><t>one</t></si>", "<si><t>\uFEFFé€😀</t></si>"],
  };
  const gridOf = async (xml: string[]) => (await parseWorkbook(xlsx({ sheet: sheetOf(xml), ...parts }), "c.xlsx")).sheets[0]!.grid;
  const grid = await gridOf(cells);
  // A space inside the tag is the same XML, but not the plain form.
  expect(grid).toEqual(await gridOf(cells.map((c) => c.replace("</c>", "</c >").replace("/>", " />"))));
  expect(grid.valueHashes!.hashes).toEqual(exactHashes(grid, grid.valueHashes!.seed));
});

test("shared formulas read the same in any form", async () => {
  const define = (ref: string, id: number, formula: string, value = "<v>1</v>") => `<c r="${ref}"><f t="shared" ref="A1:Z99" si="${id}">${formula}</f>${value}</c>`;
  const use = (ref: string, id: number) => `<c r="${ref}"><f t="shared" si="${id}"/><v>2</v></c>`;
  const list = [
    [define("A1", 0, "B1+$C$1"), use("D1", 0), use("E1", 7)],
    [use("A2", 0), `<c r="B2" t="str"><f si="0" t="shared"></f><v>x</v></c>`, define("C2", 1, "A1&amp;B1"), use("D2", 1)],
    // The error value sends the row to the tokenizer after its first cells were read, one of them an old use of id 0.
    [use("A3", 0), define("B3", 0, "Z9*2"), use("C3", 0), `<c r="D3" t="e"><v>#N/A</v></c>`],
    [use("A4", 0), define("C4", 2, "SUM(é1)"), use("D4", 2), use("E4", 1)],
    [use("A5", 2), `<c r="B5"><f t="array" ref="B5:B6">A1</f><v>3</v></c>`, `<c r="C5"><f si="0">A9</f><v>3</v></c>`, `<c r="D5"><f/><v>3</v></c>`],
    [`<c r="A6"><f t="shared" si="0"/></c>`, `<c r="B6"><f t="shared" si="00"/><v>1</v></c>`, define("C6", 3, "_xlfn.X(A1)"), use("D6", 3)],
  ];
  const sheetOf = (change: (cell: string) => string) => rows(list.map((cells, r) => `<row r="${r + 1}">${cells.map(change).join("")}</row>`).join(""));
  const gridOf = async (sheet: string) => (await parseWorkbook(xlsx({ sheet }), "f.xlsx")).sheets[0]!.grid;
  const grid = await gridOf(sheetOf((c) => c));
  expect(grid).toEqual(await gridOf(sheetOf((c) => c.replace("</c>", "</c >"))));
  const formulaAt = (row: number, col: number) => readCell(grid, cellIndex(grid, row, col)).formula;
  expect([formulaAt(0, 3), formulaAt(0, 4), formulaAt(1, 1), formulaAt(2, 0), formulaAt(2, 2), formulaAt(3, 0)]).toEqual(["E1+$C$1", null, "C2+$C$1", "B3+$C$1", "AA9*2", "Y10*2"]);
});

describe("parsing in blocks", () => {
  /** Runs the block parsers in this thread, with blocks of a few rows. */
  const inBlocks = (log: string[]): OpenBlockParsers => (workbook) => {
    const parse = createBlockParser({ ...workbook, hashSeed: 1 });
    return {
    parallel: 3,
    blockBytes: 128 * 1024,
    parse: async (block) => {
      try {
        const parsed = parse(block);
        log.push("parsed");
        return parsed;
      } catch (err) {
        log.push("failed");
        throw err;
      }
    },
    close: () => log.push("closed"),
    };
  };
  /** Every sheet goes through the XML tokenizer. */
  const asWhole: OpenBlockParsers = () => ({ parallel: 1, blockBytes: 128 * 1024, parse: () => Promise.reject(new Error("no blocks")), close() {} });
  const COUNT = 9000;
  const gridRows = (cellsOf: (r: number) => string, rowTag = (r: number) => `<row r="${r}">`) =>
    Array.from({ length: COUNT }, (_, i) => `${rowTag(i + 1)}${cellsOf(i + 1)}</row>`).join("");
  const plain = (r: number) => `<c r="A${r}"><v>${r}</v></c><c r="C${r}" t="s"><v>${r % 2}</v></c><c r="D${r}" t="inlineStr"><is><t>é€😀 ${r}</t></is></c>`;
  const shared = (r: number) => `<c r="B${r}"><f t="shared" si="0"${r === 2 ? ` ref="B2:B${COUNT}">A2*2` : ">"}</f><v>${r * 2}</v></c>`;

  const compare = async (sheet: string) => {
    const file = () => xlsx({ sheet, strings: ["<si><t>zero</t></si>", "<si><t>one</t></si>"], formats: '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>' });
    const log: string[] = [];
    const settle = (p: Promise<PackedWorkbook>) => p.then((wb) => ({ wb }), (err: Error) => ({ error: err.message }));
    const whole = await settle(parseWorkbook(file(), "w.xlsx", () => {}, asWhole));
    const blocks = await settle(parseWorkbook(file(), "w.xlsx", () => {}, inBlocks(log)));
    const hashes: Array<Int32Array | undefined> = [];
    if ("wb" in blocks) {
      for (const { grid } of blocks.wb.sheets) {
        hashes.push(grid.valueHashes?.hashes);
        if (grid.valueHashes) expect(grid.valueHashes.hashes).toEqual(exactHashes(grid, 1));
        delete grid.valueHashes;
      }
    }
    expect(blocks).toEqual(whole);
    expect(log.at(-1)).toBe("closed");
    return { usedBlocks: hashes[0] !== undefined, blockCount: log.filter((l) => l === "parsed").length, whole };
  };

  test("gives the same grid as parsing the sheet as a whole", async () => {
    const merges = '</sheetData><mergeCells><mergeCell ref="A5:B6"/><mergeCell ref="A1:B2"/></mergeCells></worksheet>';
    const sheets = [
      rows(gridRows(plain)),
      `<worksheet><cols><col min="1"/></cols><sheetData>${gridRows((r) => plain(r).replace('"/>', '" />'))}${merges}`,
      // Shared formulas that cross every block, and an id that a later block defines again.
      rows(gridRows((r) => (r === 1 ? "" : shared(r)))),
      rows(gridRows((r) => (r === 6000 ? `<c r="B6000"><f t="shared" si="0" ref="B6000:B9000">A6000*9</f><v>1</v></c>` : r === 1 ? "" : shared(r)))),
      rows(gridRows((r) => `<c r="B${r}"><f t="shared" si="7"/><v>1</v></c>`)),
      rows(`\n  ${gridRows(plain).replaceAll("</row>", "</row>\r\n  ")}`),
      // Gaps, empty rows at the end, and rows with other attributes.
      rows(gridRows((r) => (r > 8000 || r % 3 === 0 ? "" : plain(r * 5)), (r) => `<row spans="1:4" r="${r * 5}" ht="15">`)),
    ];
    for (const sheet of sheets) {
      const { usedBlocks, blockCount } = await compare(sheet);
      expect(usedBlocks).toBe(true);
      expect(blockCount).toBeGreaterThan(1);
    }
  });

  test("reads an irregular or damaged sheet as a whole", async () => {
    const sheets = [
      rows(gridRows(plain, () => "<row>")),
      rows(gridRows((r) => (r === 100 ? '<c r="A100" t="inlineStr"><is><t>_xD83D_</t></is></c>' : plain(r)))),
      rows(gridRows((r) => plain(r) + (r === 100 ? `<!-- ${'<row r="3">'.repeat(40_000)} -->` : ""))),
      rows(gridRows((r) => (r === 1 ? "" : shared(r).replace(/<v>.*<\/v>/, "")))),
      rows(gridRows(plain, (r) => `<row r="${r === 7000 ? 5 : r}">`)),
      rows(gridRows((r) => (r === 7000 ? '<c r="A7000" t="s"><v>99</v></c>' : plain(r)))),
      rows(gridRows(plain)).replace("</sheetData></worksheet>", ""),
      `<x:worksheet><x:sheetData>${gridRows(plain).replaceAll("<row", "<x:row").replaceAll("</row", "</x:row")}</x:sheetData></x:worksheet>`,
    ];
    const errors: boolean[] = [];
    for (const sheet of sheets) {
      const { usedBlocks, whole } = await compare(sheet);
      expect(usedBlocks).toBe(false);
      errors.push("error" in whole);
    }
    expect(errors).toEqual([false, false, false, false, true, true, true, false]);
  });
});

test("generalText matches Excel's 11-character General format", () => {
  expect([0.1 + 0.2, 1234.5, 123456789.123, 1e21, 1e-10, -5].map((n) => generalText(n, String(n)))).toEqual([
    "0.3", "1234.5", "123456789.1", "1E+21", "1E-10", "-5",
  ]);
});

test("parseWorkbook reports rising progress that ends at 1, also when the declared size is wrong", async () => {
  const sheet = rows(Array.from({ length: 20_000 }, (_, r) => `<row r="${r + 1}"><c r="A${r + 1}"><v>${(r * 7919) % 100_003}</v></c></row>`).join(""));
  const seen: number[] = [];
  await parseWorkbook(xlsx({ sheet }), "p.xlsx", (fraction) => seen.push(fraction));
  expect(seen.length).toBeGreaterThan(2);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen.at(-1)).toBe(1);
  expect(seen.some((f) => f > 0 && f < 1)).toBe(true);

  const parts = { "[Content_Types].xml": "<Types/>", "xl/workbook.xml": '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>', "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="s.xml"/></Relationships>`, "xl/s.xml": sheet };
  const forged: number[] = [];
  await parseWorkbook(zip(parts, 1), "forged.xlsx", (fraction) => forged.push(fraction));
  expect(forged.every((f) => f >= 0 && f <= 1)).toBe(true);
});
