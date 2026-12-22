import { describe, expect, test } from "bun:test";
import { Interner } from "../src/core/intern";

describe("Interner", () => {
  test("equal strings share an id and different strings do not", () => {
    const interner = new Interner();
    const long = "x".repeat(20_000);
    const texts = ["", "a", "b", `${long}a`, `${long}b`];
    expect(texts.map((t) => interner.id(t))).toEqual([0, 1, 2, 3, 4]);
    expect(texts.map((t) => interner.id(`${t} `.slice(0, -1)))).toEqual([0, 1, 2, 3, 4]);
    expect(interner.size).toBe(5);
  });
});
