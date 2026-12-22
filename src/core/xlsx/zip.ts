import { MAX_UNCOMPRESSED_BYTES, MAX_WORKBOOK_BYTES, MAX_ZIP_ENTRIES, WorkbookParseError } from "./limits";

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
/** OLE compound file: legacy .xls, or an encrypted .xlsx. */
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const ZIP64_EXTRA_ID = 0x0001;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
/** Compressed bytes handed to the inflater at a time; small slices let backpressure bound memory. */
const INFLATE_SLICE = 64 * 1024;
/** Longest time that reading keeps the thread from its messages. */
const YIELD_AFTER_MS = 30;

/**
 * Streams over bytes in memory resolve as microtasks, which hold back every message to the thread.
 * A message to itself lets them through, without the 4 ms that browsers add to repeated timers.
 */
function nextTask(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

interface ZipEntry {
  method: number;
  compressedSize: number;
  /** As declared by the file, which can be wrong. */
  uncompressedSize: number;
  headerOffset: number;
}

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  return magic.every((b, i) => bytes[i] === b);
}

/** ZIP writers disagree on case and separators ("xl\\SharedStrings.xml"), so parts match without them. */
function partKey(name: string): string {
  return name.replaceAll("\\", "/").replace(/^\//, "").toLowerCase();
}

/**
 * Read the ZIP Central Directory before anything is inflated.
 * Rejects ZIP decompression bombs, excessive entry counts, and non-OOXML ZIPs fast.
 */
function readDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const len = bytes.length;
  if (len < 22) {
    throw new WorkbookParseError("The file is corrupted or truncated and is not a valid .xlsx workbook.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = Math.max(0, len - 65_557);
  let eocdOffset = -1;
  for (let i = len - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === len) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new WorkbookParseError("The file is corrupted or truncated (ZIP directory not found).");
  }

  let entryCount = view.getUint16(eocdOffset + 10, true);
  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  // If ZIP64 sentinel values are present, read the ZIP64 EOCD locator/record when available.
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (eocdOffset < 20 || view.getUint32(eocdOffset - 20, true) !== 0x07064b50) {
      throw new WorkbookParseError("The file is corrupted or uses an unsupported ZIP64 archive layout.");
    }
    const z64Offset = Number(view.getBigUint64(eocdOffset - 12, true));
    if (!Number.isSafeInteger(z64Offset) || z64Offset < 0 || z64Offset + 56 > len || view.getUint32(z64Offset, true) !== 0x06064b50) {
      throw new WorkbookParseError("The file is corrupted or uses an unsupported ZIP64 archive layout.");
    }
    const z64Entries = Number(view.getBigUint64(z64Offset + 32, true));
    const z64CdSize = Number(view.getBigUint64(z64Offset + 40, true));
    const z64CdOffset = Number(view.getBigUint64(z64Offset + 48, true));
    if (entryCount === 0xffff) entryCount = z64Entries;
    if (cdSize === 0xffffffff) cdSize = z64CdSize;
    if (cdOffset === 0xffffffff) cdOffset = z64CdOffset;
  }

  if (!Number.isSafeInteger(entryCount) || entryCount > MAX_ZIP_ENTRIES) {
    throw new WorkbookParseError(`This archive contains too many entries (limit is ${MAX_ZIP_ENTRIES.toLocaleString()}).`);
  }
  if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) || cdOffset < 0 || cdOffset + cdSize > len) {
    throw new WorkbookParseError("The file is corrupted or truncated (invalid ZIP directory bounds).");
  }

  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntry>();
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let totalUncompressed = 0;
  let seen = 0;

  while (pos + 46 <= cdEnd && seen < entryCount) {
    if (view.getUint32(pos, true) !== CD_HEADER_SIG) {
      throw new WorkbookParseError("The file is corrupted (invalid ZIP entry header).");
    }
    let compressedSize = view.getUint32(pos + 20, true);
    let uncompressedSize = view.getUint32(pos + 24, true);
    let headerOffset = view.getUint32(pos + 42, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd) {
      throw new WorkbookParseError("The file is corrupted or truncated (ZIP entry exceeds directory).");
    }

    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || headerOffset === 0xffffffff) {
      // The ZIP64 extra field holds only the fields that overflowed, in this fixed order.
      let ex = pos + 46 + nameLen;
      const exEnd = ex + extraLen;
      let resolved = false;
      while (ex + 4 <= exEnd) {
        const id = view.getUint16(ex, true);
        const fieldEnd = ex + 4 + view.getUint16(ex + 2, true);
        if (id === ZIP64_EXTRA_ID && fieldEnd <= exEnd) {
          let at = ex + 4;
          const next = (): number => {
            if (at + 8 > fieldEnd) return NaN;
            at += 8;
            return Number(view.getBigUint64(at - 8, true));
          };
          if (uncompressedSize === 0xffffffff) uncompressedSize = next();
          if (compressedSize === 0xffffffff) compressedSize = next();
          if (headerOffset === 0xffffffff) headerOffset = next();
          resolved = true;
          break;
        }
        ex = fieldEnd;
      }
      if (!resolved || ![uncompressedSize, compressedSize, headerOffset].every(Number.isSafeInteger)) {
        throw new WorkbookParseError("The workbook exceeds the safe uncompressed size limit.");
      }
    }

    // Also guard against a forged 0 uncompressed size with a non-zero compressed payload.
    totalUncompressed += Math.max(uncompressedSize, compressedSize);
    assertInflatedSize(totalUncompressed);

    entries.set(partKey(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))), {
      method: view.getUint16(pos + 10, true),
      compressedSize,
      uncompressedSize,
      headerOffset,
    });
    pos = nextPos;
    seen++;
  }

  if (seen === 0) {
    throw new WorkbookParseError("The archive is empty and is not a valid .xlsx workbook.");
  }
  if (!entries.has("[content_types].xml")) {
    throw new WorkbookParseError("This ZIP archive is not a valid .xlsx workbook (missing [Content_Types].xml).");
  }
  return entries;
}

function assertInflatedSize(total: number): void {
  if (total > MAX_UNCOMPRESSED_BYTES) {
    throw new WorkbookParseError(
      `This workbook expands beyond the ${MAX_UNCOMPRESSED_BYTES / 1024 / 1024} MB browser safety limit.`,
    );
  }
}

/** Compressed bytes as a pull stream of small slices. */
function sliceStream(data: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array<ArrayBuffer>> {
  let pos = 0;
  return new ReadableStream({
    pull(controller) {
      if (pos >= data.length) {
        controller.close();
        return;
      }
      controller.enqueue(data.subarray(pos, pos + INFLATE_SLICE));
      pos += INFLATE_SLICE;
    },
  });
}

/** Read access to the parts of an .xlsx package. Parts are inflated on demand, as a stream. */
export class XlsxPackage {
  private readonly entries: Map<string, ZipEntry>;
  /** Bytes inflated so far across all parts: the declared sizes in the directory can be forged. */
  private inflated = 0;
  /** Bytes inflated so far per part, so reading a part again does not count twice. */
  private readonly inflatedOf = new Map<string, number>();

  /** `onInflated` receives the bytes inflated so far, across all parts. */
  constructor(
    private readonly bytes: Uint8Array<ArrayBuffer>,
    private readonly onInflated: (bytes: number) => void,
  ) {
    if (bytes.length === 0) throw new WorkbookParseError("The file is empty.");
    if (bytes.length > MAX_WORKBOOK_BYTES) {
      throw new WorkbookParseError(
        `The file is ${(bytes.length / 1024 / 1024).toFixed(0)} MB. The limit is ${MAX_WORKBOOK_BYTES / 1024 / 1024} MB.`,
      );
    }
    if (startsWith(bytes, CFB_MAGIC)) {
      throw new WorkbookParseError(
        "This file is a legacy .xls workbook or a password-protected .xlsx. Save it as an unencrypted .xlsx and try again.",
      );
    }
    if (!startsWith(bytes, ZIP_MAGIC)) {
      throw new WorkbookParseError("This is not an .xlsx file. An .xlsx file is a ZIP archive, and this file is not one.");
    }
    this.entries = readDirectory(bytes);
  }

  has(part: string): boolean {
    return this.entries.has(partKey(part));
  }

  /** Declared size of a part when inflated; 0 when the package does not have it. */
  sizeOf(part: string): number {
    return this.entries.get(partKey(part))?.uncompressedSize ?? 0;
  }

  /** Decode a part as UTF-8 and pass it to `onText` piece by piece. */
  async readText(part: string, onText: (text: string) => void): Promise<void> {
    const decoder = new TextDecoder("utf-8");
    await this.readBytes(part, (bytes) => onText(decoder.decode(bytes, { stream: true })));
    onText(decoder.decode());
  }

  /** Pass a part to `onBytes` piece by piece. Waits for each call, so the caller controls the pace. */
  async readBytes(part: string, onBytes: (bytes: Uint8Array) => void | Promise<void>): Promise<void> {
    this.inflated -= this.inflatedOf.get(part) ?? 0;
    this.inflatedOf.set(part, 0);
    const reader = this.open(part).getReader();
    let resumed = performance.now();
    for (;;) {
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await reader.read();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new WorkbookParseError(`The file is corrupted or truncated (${part}: ${detail}).`);
      }
      if (result.done) break;
      this.inflated += result.value.length;
      this.inflatedOf.set(part, this.inflatedOf.get(part)! + result.value.length);
      assertInflatedSize(this.inflated);
      await onBytes(result.value);
      this.onInflated(this.inflated);
      if (performance.now() - resumed > YIELD_AFTER_MS) {
        await nextTask();
        resumed = performance.now();
      }
    }
  }

  private open(part: string): ReadableStream<Uint8Array> {
    const entry = this.entries.get(partKey(part));
    if (!entry) throw new WorkbookParseError(`The file is corrupted (missing ${part}).`);
    const { bytes } = this;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const h = entry.headerOffset;
    if (h + 30 > bytes.length || view.getUint32(h, true) !== LOCAL_HEADER_SIG) {
      throw new WorkbookParseError(`The file is corrupted (invalid ZIP header for ${part}).`);
    }
    const start = h + 30 + view.getUint16(h + 26, true) + view.getUint16(h + 28, true);
    const end = start + entry.compressedSize;
    if (end > bytes.length) throw new WorkbookParseError(`The file is corrupted or truncated (${part}).`);
    const raw = sliceStream(bytes.subarray(start, end));
    if (entry.method === METHOD_STORED) return raw;
    if (entry.method === METHOD_DEFLATE) return raw.pipeThrough(new DecompressionStream("deflate-raw"));
    throw new WorkbookParseError(`The file uses an unsupported ZIP compression method (${entry.method}).`);
  }
}
