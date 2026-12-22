/** [0, 1, … count - 1]. A plain loop, because `Int32Array.from` with a callback is many times slower on a million entries. */
export function ascending(count: number): Int32Array<ArrayBuffer> {
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) out[i] = i;
  return out;
}
