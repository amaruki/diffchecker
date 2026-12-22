import { alignBySequence, type RowPair } from "../core/align";
import { ascending } from "../core/ascending";
import { Interner } from "../core/intern";
import { isObject, lineCounter, objectKeys, type ArrayPairing, type JsonValue } from "./json";

/**
 * Pairs the lines of two printed JSON documents by structure, with the same array pairing as the
 * change list, so both views show an element next to the same counterpart. The lines follow the
 * layout of printJson.
 */
export function alignJsonLines(
  a: JsonValue | undefined,
  b: JsonValue | undefined,
  { sortKeys, pairArrays }: { sortKeys: boolean; pairArrays: ArrayPairing },
): RowPair[] {
  const lineCount = lineCounter();
  const pairs: RowPair[] = [];
  /** The next line of each document. */
  let lineA = 0;
  let lineB = 0;

  const both = (lines: number) => {
    for (let i = 0; i < lines; i++) pairs.push({ orig: lineA++, mod: lineB++ });
  };
  const onlyA = (lines: number) => {
    for (let i = 0; i < lines; i++) pairs.push({ orig: lineA++, mod: -1 });
  };
  const onlyB = (lines: number) => {
    for (let i = 0; i < lines; i++) pairs.push({ orig: -1, mod: lineB++ });
  };

  const walk = (x: JsonValue, y: JsonValue): void => {
    if (isObject(x) && isObject(y)) {
      const keysX = objectKeys(x, sortKeys);
      const keysY = objectKeys(y, sortKeys);
      if (keysX.length > 0 && keysY.length > 0) {
        both(1);
        for (const { orig, mod } of pairKeys(keysX, keysY, sortKeys)) {
          if (mod === -1) onlyA(lineCount(x[keysX[orig]!]!));
          else if (orig === -1) onlyB(lineCount(y[keysY[mod]!]!));
          else walk(x[keysX[orig]!]!, y[keysY[mod]!]!);
        }
        both(1);
        return;
      }
    } else if (Array.isArray(x) && Array.isArray(y) && x.length > 0 && y.length > 0) {
      const { pairs: elements, exact } = pairArrays(x, y);
      both(1);
      for (const p of elements) {
        if (p.mod === -1) onlyA(lineCount(x[p.orig]!));
        else if (p.orig === -1) onlyB(lineCount(y[p.mod]!));
        else if (exact(p)) both(lineCount(x[p.orig]!));
        else walk(x[p.orig]!, y[p.mod]!);
      }
      both(1);
      return;
    }
    // One change in the list: its first lines hold the key, and the rest has no counterpart.
    both(1);
    onlyA(lineCount(x) - 1);
    onlyB(lineCount(y) - 1);
  };

  if (a !== undefined && b !== undefined) walk(a, b);
  else if (a !== undefined) onlyA(lineCount(a));
  else if (b !== undefined) onlyB(lineCount(b));
  return pairs;
}

/** Pairs equal keys, by index. A key that moved to another place has no pair, because lines cannot cross. */
function pairKeys(a: string[], b: string[], isSorted: boolean): RowPair[] {
  if (a.length === b.length && a.every((key, i) => key === b[i])) return a.map((_, i) => ({ orig: i, mod: i }));
  return isSorted ? mergeKeys(a, b) : pairUnsortedKeys(a, b);
}

function mergeKeys(a: string[], b: string[]): RowPair[] {
  const pairs: RowPair[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (j === b.length || (i < a.length && a[i]! < b[j]!)) pairs.push({ orig: i++, mod: -1 });
    else if (i === a.length || b[j]! < a[i]!) pairs.push({ orig: -1, mod: j++ });
    else pairs.push({ orig: i++, mod: j++ });
  }
  return pairs;
}

function pairUnsortedKeys(a: string[], b: string[]): RowPair[] {
  const names = new Interner();
  const ids = (keys: string[]) => ({ index: ascending(keys.length), id: Int32Array.from(keys, (key) => names.id(key)) });
  const pairs: RowPair[] = [];
  /** Added keys wait here, so the removed keys of a gap show together above them. */
  let added: RowPair[] = [];
  for (const { orig, mod } of alignBySequence(ids(a), ids(b))) {
    if (orig !== -1 && mod !== -1 && a[orig] === b[mod]) {
      for (const pair of added) pairs.push(pair);
      added = [];
      pairs.push({ orig, mod });
      continue;
    }
    if (orig !== -1) pairs.push({ orig, mod: -1 });
    if (mod !== -1) added.push({ orig: -1, mod });
  }
  for (const pair of added) pairs.push(pair);
  return pairs;
}
