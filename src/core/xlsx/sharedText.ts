/** The shared strings of a workbook as UTF-8, so cells copy them without a string each, and threads receive them fast. */
export interface SharedText {
  bytes: Uint8Array<ArrayBuffer>;
  /** End of each string in `bytes`. */
  byteEnds: Int32Array;
  /** End of each string in characters (UTF-16 units), as PackedGrid counts them. */
  charEnds: Int32Array;
}

/** Null for text that UTF-8 cannot hold: half of a surrogate pair, which an OOXML escape can produce. */
export function encodeSharedText(strings: readonly string[]): SharedText | null {
  const charEnds = new Int32Array(strings.length);
  let chars = 0;
  for (let i = 0; i < strings.length; i++) charEnds[i] = chars += strings[i]!.length;
  const text = strings.join("");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length === chars) return { bytes, byteEnds: charEnds, charEnds };
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== text) return null;

  const byteEnds = new Int32Array(strings.length);
  let at = 0;
  let seen = 0;
  for (let i = 0; i < strings.length; i++) {
    while (seen < charEnds[i]!) {
      const lead = bytes[at]!;
      seen += lead >= 0xf0 ? 2 : 1;
      at += lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    }
    // Two halves in neighboring strings form a valid pair only in the joined text.
    if (seen !== charEnds[i]) return null;
    byteEnds[i] = at;
  }
  return { bytes, byteEnds, charEnds };
}

export function decodeSharedText({ bytes, byteEnds }: SharedText): string[] {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  return Array.from(byteEnds, (end, i) => decoder.decode(bytes.subarray(i === 0 ? 0 : byteEnds[i - 1], end)));
}
