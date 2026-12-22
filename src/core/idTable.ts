/**
 * Gives equal items the same small integer, counted from 0. Items are numbers that the caller can
 * hash and compare in place, so millions of rows or lines need no string each. Equality is always
 * confirmed with `isSame`: a hash collision costs time but never changes a result.
 */
export class IdTable {
  size = 0;
  /** id + 1 of the item stored in each slot; 0 = free. At most half full. */
  private readonly slots: Int32Array;
  private readonly hashes: Int32Array;
  /** First item that received each id. */
  private readonly firstItems: Int32Array;

  constructor(
    itemCount: number,
    private readonly isSame: (a: number, b: number) => boolean,
  ) {
    let slotCount = 16;
    while (slotCount < itemCount * 2) slotCount *= 2;
    this.slots = new Int32Array(slotCount);
    this.hashes = new Int32Array(itemCount);
    this.firstItems = new Int32Array(itemCount);
  }

  id(hash: number, item: number): number {
    const mask = this.slots.length - 1;
    let slot = mix(hash) & mask;
    for (let stored = this.slots[slot]!; stored !== 0; stored = this.slots[slot]!) {
      const id = stored - 1;
      if (this.hashes[id] === hash && this.isSame(this.firstItems[id]!, item)) return id;
      slot = (slot + 1) & mask;
    }
    this.hashes[this.size] = hash;
    this.firstItems[this.size] = item;
    this.slots[slot] = ++this.size;
    return this.size - 1;
  }
}

/** Random per page load, so a file cannot be built to make its rows collide. */
export const HASH_SEED = (Math.random() * 2 ** 32) | 0;

/** Add one 32-bit value to a running hash. */
export function addToHash(hash: number, value: number): number {
  const h = Math.imul(hash ^ value, 0x5bd1e995);
  return h ^ (h >>> 15);
}

/** Add the characters text[start, end) to a running hash, without a substring. */
export function addTextToHash(hash: number, text: string, start: number, end: number): number {
  let h = hash;
  for (let i = start; i < end; i++) h = addToHash(h, text.charCodeAt(i));
  return h;
}

/** True when a[aStart, aEnd) and b[bStart, bEnd) hold the same characters. */
export function isSameText(a: string, aStart: number, aEnd: number, b: string, bStart: number, bEnd: number): boolean {
  if (aEnd - aStart !== bEnd - bStart) return false;
  for (let i = aStart, j = bStart; i < aEnd; i++, j++) if (a.charCodeAt(i) !== b.charCodeAt(j)) return false;
  return true;
}

function mix(hash: number): number {
  const h = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return h ^ (h >>> 16);
}
