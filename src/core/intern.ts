import { cyrb53 } from "./hash";

/**
 * Above this length V8 derives a string's hash from the length alone, so many long strings
 * of one length would share one Map bucket. Those are grouped by a hash of the content first.
 */
const MAX_NATIVE_HASH_CHARS = 16_000;

/**
 * Gives equal strings the same small integer, counted from 0. Comparing the numbers is exact,
 * and code that compares strings often then reads an array instead of the text.
 */
export class Interner {
  size = 0;
  private readonly ids = new Map<string, number>();
  private readonly longIds = new Map<number, Array<{ text: string; id: number }>>();

  id(text: string): number {
    if (text.length > MAX_NATIVE_HASH_CHARS) return this.longId(text);
    const known = this.ids.get(text);
    if (known !== undefined) return known;
    this.ids.set(text, this.size);
    return this.size++;
  }

  private longId(text: string): number {
    const hash = cyrb53(text);
    let group = this.longIds.get(hash);
    if (!group) this.longIds.set(hash, (group = []));
    const known = group.find((entry) => entry.text === text);
    if (known) return known.id;
    group.push({ text, id: this.size });
    return this.size++;
  }
}
