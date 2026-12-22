import { describe, expect, test } from "bun:test";
import { Interner } from "../src/core/intern";
import { alignByIndex, alignByKey, alignBySequence, type RowIds } from "../src/core/align";

const refs = (interner: Interner, sigs: string[]): RowIds => ({
  index: Int32Array.from(sigs, (_, i) => i),
  id: Int32Array.from(sigs, (sig) => interner.id(sig)),
});
const align = (a: string[], b: string[]) => {
  const interner = new Interner();
  return alignBySequence(refs(interner, a), refs(interner, b));
};
const pairs = (a: string[], b: string[]) => align(a, b).map((p) => [p.orig, p.mod]);

describe("alignBySequence", () => {
  test("empty inputs", () => {
    expect(pairs([], [])).toEqual([]);
    expect(pairs(["a"], [])).toEqual([[0, -1]]);
    expect(pairs([], ["a"])).toEqual([[-1, 0]]);
  });

  test("insertion and deletion keep the rest aligned", () => {
    expect(pairs(["a", "b", "c", "d"], ["a", "x", "b", "d"])).toEqual([
      [0, 0],
      [-1, 1],
      [1, 2],
      [2, -1],
      [3, 3],
    ]);
  });

  test("completely different rows pair by position", () => {
    expect(pairs(["a", "b"], ["x", "y", "z"])).toEqual([
      [0, 0],
      [1, 1],
      [-1, 2],
    ]);
  });

  test("moved block keeps the longest in-order run", () => {
    const out = pairs(["a", "b", "c", "d", "e"], ["c", "d", "e", "a", "b"]);
    const matched = out.filter(([o, m]) => o !== -1 && m !== -1);
    expect(matched).toContainEqual([2, 0]);
    expect(matched).toContainEqual([3, 1]);
    expect(matched).toContainEqual([4, 2]);
  });

  test("50k rows with 100 inserts and 100 deletes", () => {
    const base = Array.from({ length: 50_000 }, (_, i) => `row-${i}`);
    const mod = [...base];
    for (let k = 0; k < 100; k++) mod.splice(k * 400 + 7, 1);
    for (let k = 0; k < 100; k++) mod.splice(k * 450 + 3, 0, `new-${k}`);
    const out = align(base, mod);
    const removed = out.filter((p) => p.mod === -1).length;
    const added = out.filter((p) => p.orig === -1).length;
    const paired = out.filter((p) => p.orig !== -1 && p.mod !== -1);
    expect(paired.every((p) => base[p.orig] === mod[p.mod])).toBe(true);
    expect([removed, added, paired.length]).toEqual([100, 100, 49_900]);
  });
});

describe("alignByIndex", () => {
  test("pairs equal indexes and reports the tail", () => {
    const a = Int32Array.of(0, 1, 2);
    const b = Int32Array.of(0, 2, 3);
    expect(alignByIndex(a, b).map((p) => [p.orig, p.mod])).toEqual([
      [0, 0],
      [1, -1],
      [2, 2],
      [-1, 3],
    ]);
  });
});

describe("alignByKey", () => {
  test("removed rows appear near their original position", () => {
    const keys = new Interner();
    expect(alignByKey(refs(keys, ["k1", "k2", "k3"]), refs(keys, ["k1", "k3"])).map((p) => [p.orig, p.mod])).toEqual([
      [0, 0],
      [1, -1],
      [2, 1],
    ]);
  });

  test("the first of several equal keys pairs with the first, and the rest stay in order", () => {
    const keys = new Interner();
    expect(alignByKey(refs(keys, ["x", "y", "x", "x"]), refs(keys, ["x", "new", "x", "y"])).map((p) => [p.orig, p.mod])).toEqual([
      [0, 0],
      [-1, 1],
      [2, 2],
      [1, 3],
      [3, -1],
    ]);
  });
});
