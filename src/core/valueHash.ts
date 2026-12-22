import { serialToMs } from "./format";
import { addTextToHash, addToHash } from "./idTable";
import { canonicalNumber, normalizeText, type TextFolding } from "./normalize";
import { CELL_TYPE, STORED_TYPES, type PackedGrid, type StoredType } from "./pack";
import type { CellType } from "./types";

const TYPE_CODE: Record<CellType, number> = { s: 1, n: 2, b: 3, d: 4, e: 5 };
/** A number this short is already in the form that the comparison uses; see canonicalNumber. */
const MAX_CANONICAL_CHARS = 15;

const EXACT: TextFolding = { ignoreCase: false, trimWhitespace: false };

/** The hash that every value of a type starts from. */
export const seedOfType = (seed: number, type: StoredType): number => addToHash(seed, TYPE_CODE[CELL_TYPE[type]]);

export const addMomentToHash = (hash: number, ms: number): number => addToHash(addToHash(hash, ms | 0), Math.floor(ms / 2 ** 32) | 0);

/** Hash of one value. */
export function hashValue(type: StoredType, raw: string, date1904: boolean, seed: number, opts = EXACT): number {
  const h = seedOfType(seed, type);
  // The same moment can be stored as a day count or as ISO text.
  if (type === "dateSerial") return addMomentToHash(h, serialToMs(Number(raw), date1904));
  if (type === "dateIso") return addMomentToHash(h, Date.parse(raw));
  const text = type === "n" ? canonicalNumber(Number(raw)) : type === "s" ? normalizeText(raw, opts) : raw;
  return addTextToHash(h, text, 0, text.length);
}

/**
 * Sets hashes[from, to) to a hash per cell that equal values share under `opts`. Hashes compare
 * only with hashes of the same seed.
 */
export function hashCells(grid: PackedGrid, opts: TextFolding, seed: number, hashes: Int32Array, from: number, to: number): void {
  const { raw, rawEnd, types } = grid;
  const foldsText = opts.ignoreCase || opts.trimWhitespace;
  // Most cells hash as stored. This loop is hashValue for them, without a string per cell.
  const typeHashes = STORED_TYPES.map((type) => seedOfType(seed, type));
  const maxPlainChars = STORED_TYPES.map((type) => {
    if (type === "n") return MAX_CANONICAL_CHARS;
    return type === "dateSerial" || type === "dateIso" || (type === "s" && foldsText) ? -1 : Infinity;
  });
  let start = from === 0 ? 0 : rawEnd[from - 1]!;
  for (let i = from; i < to; i++) {
    const end = rawEnd[i]!;
    const type = types[i]!;
    hashes[i] = end - start <= maxPlainChars[type]! ? addTextToHash(typeHashes[type]!, raw, start, end) : hashValue(STORED_TYPES[type]!, raw.slice(start, end), grid.date1904, seed, opts);
    start = end;
  }
}
