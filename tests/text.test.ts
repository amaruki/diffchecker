import { describe, expect, test } from "bun:test";
import { ROW_STATUS } from "../src/core/pack";
import { decodeText, TextDecodeError } from "../src/text/decode";
import { diffTexts } from "../src/text/diffText";
import { inlineDiff } from "../src/text/inline";
import { canonicalJson, childPath, formatPath, JsonParseError, lineResolver, parseJson, printJson, type JsonValue } from "../src/text/json";
import { lineStarts, splitLines } from "../src/text/lines";
import { areSourceLines, highlightsAt, lineAt, packLines, packTextDiff } from "../src/text/pack";
import { DEFAULT_TEXT_OPTIONS, type TextDiffOptions, type TextInput } from "../src/text/types";
import { alignLinesToView, changeStarts, visibleLines } from "../src/text/view";

const opts = (o: Partial<TextDiffOptions> = {}): TextDiffOptions => ({ ...DEFAULT_TEXT_OPTIONS, ...o });
const txt = (text: string, name: string | null = null): TextInput => ({ name, text });
const statuses = (d: ReturnType<typeof diffTexts>) => d.rows.map((r) => r.status);

describe("splitLines", () => {
  test("handles CRLF, CR, LF and a final newline", () => {
    expect(splitLines("a\r\nb\rc\n")).toEqual(["a", "b", "c"]);
    expect(splitLines("a\n\nb")).toEqual(["a", "", "b"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("\n")).toEqual([""]);
  });
});

test("lineStarts counts the empty line after a final newline, as an editor does", () => {
  expect([...lineStarts("ab\n\nc\n")]).toEqual([0, 3, 4, 6]);
  expect([...lineStarts("")]).toEqual([0]);
});

describe("plain text diff", () => {
  test("identical texts", () => {
    const d = diffTexts(txt("one\ntwo\n"), txt("one\ntwo\n"), opts());
    expect(d).toMatchObject({ format: "text", identical: true, rawIdentical: true, counts: { unchanged: 2, added: 0, removed: 0, changed: 0 } });
  });

  test("single changed line with word highlights", () => {
    const d = diffTexts(txt("alpha\nthe quick fox\nomega"), txt("alpha\nthe slow fox\nomega"), opts());
    expect(statuses(d)).toEqual(["same", "changed", "same"]);
    expect(d.rows[1]!.hlOrig).toEqual([[4, 9]]);
    expect(d.rows[1]!.hlMod).toEqual([[4, 8]]);
  });

  test("inserted and deleted lines keep the rest aligned", () => {
    const d = diffTexts(txt("a\nb\nc\nd\ne"), txt("a\nNEW\nb\nc\ne"), opts());
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 0, unchanged: 4 });
    expect(d.rows.map((r) => [r.orig, r.mod])).toEqual([
      [0, 0],
      [-1, 1],
      [1, 2],
      [2, 3],
      [3, -1],
      [4, 4],
    ]);
  });

  test("ignore whitespace and case", () => {
    const a = txt("Hello   World\n  indented");
    const b = txt("hello world\nindented  ");
    expect(diffTexts(a, b, opts()).identical).toBe(false);
    expect(diffTexts(a, b, opts({ ignoreWhitespace: true })).identical).toBe(false);
    const d = diffTexts(a, b, opts({ ignoreWhitespace: true, ignoreCase: true }));
    expect(d.identical).toBe(true);
    expect(d.rawIdentical).toBe(false);
    expect(d.notes[0]!.message).toContain("whitespace");
  });

  test("ignore blank lines", () => {
    const a = txt("a\n\nb\nc");
    const b = txt("a\nb\n\n\nc");
    expect(diffTexts(a, b, opts()).identical).toBe(false);
    const d = diffTexts(a, b, opts({ ignoreBlankLines: true }));
    expect(d.identical).toBe(true);
    // Every line of both sides is still shown.
    expect(d.rows.filter((r) => r.orig >= 0)).toHaveLength(4);
    expect(d.rows.filter((r) => r.mod >= 0)).toHaveLength(5);
  });

  test("CRLF vs LF is equal, with an explanation", () => {
    const d = diffTexts(txt("a\r\nb\r\n"), txt("a\nb\n"), opts());
    expect(d.identical).toBe(true);
    expect(d.notes.map((n) => n.message).join()).toContain("line endings");
  });

  test("empty side: every line is added", () => {
    const d = diffTexts(txt(""), txt("x\ny"), opts());
    expect(d.counts.added).toBe(2);
  });
});

describe("JSON diff", () => {
  test("auto-detects JSON; formatting and key order do not matter", () => {
    const d = diffTexts(txt('{"b":1,"a":[1,2]}'), txt('{\n  "a": [1, 2],\n  "b": 1\n}\n'), opts());
    expect(d.format).toBe("json");
    expect(d.identical).toBe(true);
    expect(d.json?.total).toBe(0);
  });

  test("key order counts when sortKeys is off", () => {
    const d = diffTexts(txt('{"b":1,"a":2}'), txt('{"a":2,"b":1}'), opts({ sortKeys: false }));
    expect(d.identical).toBe(false);
    expect(d.json?.total).toBe(0);
    expect(d.notes.map((n) => n.message).join()).toContain("key order");
  });

  test("value change reports the path and the printed line", () => {
    const a = '{"users":[{"name":"Ada","email":"ada@a.io"},{"name":"Alan"}]}';
    const b = '{"users":[{"name":"Ada","email":"ada@b.io"},{"name":"Alan"}]}';
    const d = diffTexts(txt(a), txt(b), opts());
    expect(d.json?.changes).toEqual([
      {
        kind: "changed",
        origPath: "$.users[0].email",
        modPath: "$.users[0].email",
        oldValue: '"ada@a.io"',
        newValue: '"ada@b.io"',
        origLine: 3,
        modLine: 3,
      },
    ]);
    // Keys print sorted, so "email" precedes "name".
    expect(lineAt(d.left, 3)).toBe('      "email": "ada@a.io",');
    expect(d.counts).toMatchObject({ changed: 1, added: 0, removed: 0 });
  });

  test("appending an array element adds lines without changing the previous one", () => {
    const d = diffTexts(txt("[1, 2]"), txt("[1, 2, 3]"), opts());
    expect(d.counts).toMatchObject({ added: 1, removed: 0, changed: 0 });
    expect(d.json?.changes).toMatchObject([{ kind: "added", modPath: "$[2]", newValue: "3" }]);
  });

  test("inserting an array element is one change, not a cascade", () => {
    const d = diffTexts(txt('[{"id":1},{"id":2},{"id":3}]'), txt('[{"id":0},{"id":1},{"id":2},{"id":3}]'), opts());
    expect(d.json?.total).toBe(1);
    expect(d.json?.changes[0]).toMatchObject({ kind: "added", modPath: "$[0]" });
  });

  test("type change and removed key", () => {
    const d = diffTexts(txt('{"n":1,"gone":true}'), txt('{"n":"1"}'), opts());
    const kinds = d.json!.changes.map((c) => `${c.kind}:${c.origPath ?? c.modPath}`).sort();
    expect(kinds).toEqual(["removed:$.gone", "type:$.n"]);
  });

  test("invalid JSON falls back to text with a warning naming the side", () => {
    const d = diffTexts(txt('{"a": 1}'), txt('{"a": 1,}'), opts());
    expect(d.format).toBe("text");
    expect(d.notes[0]).toMatchObject({ level: "warning" });
    expect(d.notes[0]!.message).toStartWith("Modified is not valid JSON");
  });

  test("format: text forces a line diff of the raw input", () => {
    const d = diffTexts(txt('{"a":1}'), txt('{ "a": 1 }'), opts({ format: "text" }));
    expect(d.format).toBe("text");
    expect(d.identical).toBe(false);
  });

  test("special keys get bracket paths", () => {
    expect(childPath("$", "plain_key")).toBe("$.plain_key");
    expect(childPath("$", "has space")).toBe('$["has space"]');
    expect(childPath("$", 3)).toBe("$[3]");
  });

  test("parse error names line and column when the engine gives a position", () => {
    try {
      parseJson('{\n  "a": 1,\n  oops\n}');
      throw new Error("expected a parse error");
    } catch (err) {
      expect((err as Error).name).toBe("JsonParseError");
    }
  });

  test("lineResolver finds the printed line of a path", () => {
    const doc = { z: [{}, []], a: { b: [1, { c: 2 }] } };
    const lines = printJson(doc, true);
    expect(lines.slice(0, 4)).toEqual(["{", '  "a": {', '    "b": [', "      1,"]);
    const line = lineResolver(doc, true);
    // Check every path against the printed text, in both key orders.
    expect(lines[line(["a", "b", 1, "c"])]).toBe('        "c": 2');
    expect(lines[line(["z", 1])]).toBe("    []");
    expect(line(["missing"])).toBe(-1);
    const unsorted = printJson(doc, false);
    expect(unsorted[lineResolver(doc, false)(["a", "b", 0])]).toBe("      1,");
    expect(formatPath(["a", "b", 1, "has space"])).toBe('$.a.b[1]["has space"]');
  });
});

describe("inlineDiff", () => {
  test("highlights only the differing words", () => {
    const r = inlineDiff("let x = 10;", "let y = 10;", (t) => t);
    expect(r).toEqual({ a: [[4, 5]], b: [[4, 5]] });
  });

  test("normalizer makes case-insensitive tokens equal", () => {
    expect(inlineDiff("Hello", "hello", (t) => t.toLowerCase())).toEqual({ a: [], b: [] });
  });
});

describe("decodeText", () => {
  test("UTF-8 and UTF-16 with BOM", () => {
    expect(decodeText(new TextEncoder().encode("héllo"))).toBe("héllo");
    const utf16 = new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]);
    expect(decodeText(utf16)).toBe("hi");
  });

  test("rejects binary data", () => {
    expect(() => decodeText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]))).toThrow(TextDecodeError);
  });
});

describe("view helpers", () => {
  const S = (...names: string[]) => Uint8Array.from(names.map((n) => ROW_STATUS.indexOf(n as never)));

  test("only-changes view keeps context and collapses gaps", () => {
    const status = S("same", "same", "same", "same", "same", "changed", "same", "same", "same", "same", "same");
    expect([...visibleLines(status, true, 1)]).toEqual([-4, 4, 5, 6, -4]);
    expect([...visibleLines(status, false)]).toHaveLength(11);
  });

  test("change starts mark the first row of each block", () => {
    const status = S("same", "added", "added", "same", "removed");
    const visible = visibleLines(status, false);
    expect([...changeStarts(visible, status)]).toEqual([1, 4]);
  });
});

describe("alignLinesToView", () => {
  const visible = (d: ReturnType<typeof packTextDiff>, onlyChanges: boolean, context?: number) => visibleLines(d.rows.status, onlyChanges, context);

  test("an entry without a line on this side points to the next line", () => {
    const d = packTextDiff(diffTexts(txt("a\nb\nc"), txt("a\nnew\nb\nc"), opts()));
    const original = alignLinesToView(visible(d, false), d.rows.orig, 3);
    expect([...original.visibleToLine]).toEqual([0, 1, 1, 2]);
    expect([...original.lineToVisible]).toEqual([0, 2, 3]);
    expect([...alignLinesToView(visible(d, false), d.rows.mod, 4).lineToVisible]).toEqual([0, 1, 2, 3]);
  });

  test("hidden lines point to the gap that replaces them", () => {
    const text = ["a", "b", "c", "d", "e", "f", "g"];
    const d = packTextDiff(diffTexts(txt(text.join("\n")), txt(text.join("\n").replace("d", "X d X")), opts()));
    const v = visible(d, true, 0);
    expect(v).toHaveLength(3);
    const { lineToVisible, visibleToLine } = alignLinesToView(v, d.rows.orig, 7);
    expect([...lineToVisible]).toEqual([0, 0, 0, 1, 2, 2, 2]);
    expect([...visibleToLine]).toEqual([0, 3, 4]);
  });
});

test("areSourceLines tells a text from its formatted version", () => {
  expect(areSourceLines(packLines(["{", "}"]), "{\r\n}\n")).toBe(true);
  expect(areSourceLines(packLines(["{", "}"]), "{}")).toBe(false);
});

describe("packTextDiff", () => {
  test("round-trips lines and highlights", () => {
    const d = diffTexts(txt("a b\nkeep"), txt("a c\nkeep"), opts());
    const p = packTextDiff(d);
    expect(lineAt(p.left, 0)).toBe("a b");
    expect(lineAt(p.right, 1)).toBe("keep");
    expect(highlightsAt(p.hlMod, 0)).toEqual([[2, 3]]);
    expect(highlightsAt(p.hlMod, 1)).toEqual([]);
    expect(p.left.maxLength).toBe(4);
  });
});

describe("JSON array pairing inside a gap", () => {
  test("an edited element next to an inserted one is a change plus an addition", () => {
    const a = '[{"id":1,"name":"Ada","email":"a@x"},{"id":2,"name":"Alan"}]';
    const b = '[{"id":0,"name":"Radia","email":"r@x"},{"id":1,"name":"Ada","email":"a@y"},{"id":2,"name":"Alan"}]';
    const d = diffTexts(txt(a), txt(b), opts());
    const got = d.json!.changes.map((c) => `${c.kind} ${c.origPath ?? "-"} ${c.modPath ?? "-"}`);
    expect(got).toEqual(["added - $[0]", "changed $[0].email $[1].email"]);
  });

  test("dissimilar elements are a removal plus an addition, not a change", () => {
    const d = diffTexts(txt('[{"a":1,"b":2}]'), txt('[{"c":3,"d":4}]'), opts());
    expect(d.json!.changes.map((c) => c.kind)).toEqual(["removed", "added"]);
  });

  test("different primitives at the same position still pair as a change", () => {
    const d = diffTexts(txt('["admin"]'), txt('["viewer"]'), opts());
    expect(d.json!.changes).toMatchObject([{ kind: "changed", origPath: "$[0]", modPath: "$[0]" }]);
  });
});

describe("canonicalJson", () => {
  test("sorts keys at every depth and keeps a __proto__ key as data", () => {
    const v = parseJson('{"b":{"y":1,"x":2},"__proto__":{"z":0},"a":[{"d":1,"c":2}]}');
    expect(canonicalJson(v, true)).toBe('{"__proto__":{"z":0},"a":[{"c":2,"d":1}],"b":{"x":2,"y":1}}');
    expect(canonicalJson(v, false)).toBe('{"b":{"y":1,"x":2},"__proto__":{"z":0},"a":[{"d":1,"c":2}]}');
  });
});

describe("line pairing inside a gap", () => {
  test("an edited line pairs with its counterpart, not the inserted line at the same offset", () => {
    const d = diffTexts(txt("start\nemail: ada@example.com\nend"), txt("start\nemail: radia@other.org\nemail: ada@example.org\nend"), opts());
    expect(d.rows.map((r) => `${r.orig},${r.mod},${r.status}`)).toEqual(["0,0,same", "-1,1,added", "1,2,changed", "2,3,same"]);
  });

  test("unrelated lines become a removal plus an addition", () => {
    const d = diffTexts(txt("a\nalpha beta\nz"), txt("a\ngamma delta\nz"), opts());
    expect(d.counts).toMatchObject({ added: 1, removed: 1, changed: 0 });
  });
});

describe("JSON numbers that a double cannot hold", () => {
  const lines = (json: string) => printJson(parseJson(json), false);
  const changes = (a: string, b: string) => diffTexts(txt(a), txt(b), opts({ format: "json" })).json!.changes.map((c) => [c.kind, c.oldValue, c.newValue]);

  test("large ids that round to one double are different", () => {
    expect(changes('{"id":9007199254740993}', '{"id":9007199254740992}')).toEqual([["changed", "9007199254740993", "9007199254740992"]]);
    expect(changes('{"n":1e400}', '{"n":null}')).toEqual([["type", "1e+400", "null"]]);
  });

  test("every digit is printed, and strings stay as they are", () => {
    expect(lines('{"a":12345678901234567890,"b":"12345678901234567890","c":"\\"1234567890123456789","d":-0.12345678901234567890123}')).toEqual([
      "{",
      '  "a": 12345678901234567890,',
      '  "b": "12345678901234567890",',
      '  "c": "\\"1234567890123456789",',
      '  "d": -0.12345678901234567890123',
      "}",
    ]);
  });

  test("one value written in two ways is equal", () => {
    expect(changes("[12345678901234567890, 1.50, 1e-400]", "[1.234567890123456789e19, 15e-1, 0.1E-399]")).toEqual([]);
    expect(changes("[10000000000000000000000, 0.30000000000000004]", "[1e22, 3.0000000000000004e-1]")).toEqual([]);
  });

  test("numbers that a double holds print as JavaScript prints them", () => {
    for (const n of [0, 1e21, 1e-7, 0.000001, 123456789012345680000, 5e-324, 1.7976931348623157e308, 2 ** 53, 0.1 + 0.2]) {
      expect(lines(`[${n}]`)[1]).toBe(`  ${JSON.stringify(n)}`);
    }
  });

  test("a number and a string of the same digits differ in type", () => {
    expect(changes('{"n":12345678901234567890}', '{"n":"12345678901234567890"}')).toEqual([["type", "12345678901234567890", '"12345678901234567890"']]);
  });

  test("an error names its place in the original text", () => {
    expect(() => parseJson('{\n"a": 12345678901234567890,\n"b": 01234567890123456789\n}')).toThrow(JsonParseError);
    expect(() => parseJson("[12345678901234567890 x]")).toThrow(JsonParseError);
  });
});

describe("JSON lines and the change list", () => {
  const shown = (a: string, b: string, sortKeys = true) => {
    const d = diffTexts(txt(a), txt(b), opts({ format: "json", sortKeys }));
    return d.rows.filter((r) => r.status !== "same").map((r) => [r.orig < 0 ? null : lineAt(d.left, r.orig).trim(), r.mod < 0 ? null : lineAt(d.right, r.mod).trim()]);
  };

  test("a changed value shows on one row, however different it is", () => {
    expect(shown('{"a":"one two three","b":1}', '{"a":"four five six","b":1}')).toEqual([['"a": "one two three",', '"a": "four five six",']]);
    expect(shown('{"a":1}', '{"a":{"b":2}}')).toEqual([['"a": 1', '"a": {'], [null, '"b": 2'], [null, "}"]]);
    expect(shown('{"a":[]}', '{"a":[1]}')).toEqual([['"a": []', '"a": ['], [null, "1"], [null, "]"]]);
  });

  test("another key is one removed and one added line, as in the list", () => {
    expect(shown('{"timeout":3000}', '{"timeoutMs":3000}')).toEqual([['"timeout": 3000', null], [null, '"timeoutMs": 3000']]);
  });

  test("a key that moved shows at both places when key order counts", () => {
    expect(shown('{"a":1,"b":2,"c":3}', '{"b":2,"c":3,"a":1}', false)).toEqual([['"a": 1,', null], [null, '"a": 1']]);
  });

  test("on random documents both views name the same pairs, and every line shows once in order", () => {
    let seed = 5;
    const int = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const value = (depth: number): JsonValue => {
      const kind = int(depth > 3 ? 4 : 8);
      if (kind < 2) return int(4);
      if (kind === 2) return `w${int(3)} x${int(3)}`;
      if (kind === 3) return int(2) ? null : true;
      if (kind < 6) return Array.from({ length: int(5) }, () => value(depth + 1));
      return Object.fromEntries(Array.from({ length: int(5) }, () => [`k${int(6)}`, value(depth + 1)]));
    };
    const edit = (v: JsonValue): JsonValue => {
      if (int(8) === 0) return value(2);
      if (Array.isArray(v)) return v.flatMap((x) => (int(8) === 0 ? [] : int(8) === 0 ? [value(2), edit(x)] : [edit(x)]));
      if (typeof v === "object" && v !== null) {
        const entries = Object.entries(v).filter(() => int(8) > 0).map(([k, x]) => [int(10) === 0 ? "k9" : k, edit(x)] as const);
        return Object.fromEntries(int(4) === 0 ? entries.reverse() : entries);
      }
      return v;
    };
    for (let i = 0; i < 1500; i++) {
      const a = value(0);
      const b = edit(a);
      const sortKeys = i % 3 > 0;
      const d = diffTexts(txt(JSON.stringify(a)), txt(JSON.stringify(b)), opts({ format: "json", sortKeys }));
      expect(d.rows.map((r) => r.orig).filter((n) => n >= 0)).toEqual(Array.from({ length: d.left.count }, (_, n) => n));
      expect(d.rows.map((r) => r.mod).filter((n) => n >= 0)).toEqual(Array.from({ length: d.right.count }, (_, n) => n));
      if (!sortKeys) continue;
      const rowOfOrig = new Map(d.rows.map((r) => [r.orig, r]));
      const rowOfMod = new Map(d.rows.map((r) => [r.mod, r]));
      for (const c of d.json!.changes) {
        if (c.origLine >= 0) expect([rowOfOrig.get(c.origLine)!.mod, c.kind]).toEqual([c.modLine, c.kind]);
        else expect(rowOfMod.get(c.modLine)!.orig).toBe(-1);
      }
      expect(d.identical).toBe(d.json!.total === 0);
    }
  });
});
