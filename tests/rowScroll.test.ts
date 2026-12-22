import { describe, expect, test } from "bun:test";
import { MAX_HEIGHT, offsetOf, revealRow, scrollTopFor, type RowGeometry } from "../src/ui/rowScroll";

const view = (scrollTop: number) => ({ scrollTop, clientHeight: 630 });
const short: RowGeometry = { count: 1000, rowHeight: 28, headerHeight: 30 };
const tall: RowGeometry = { count: 2_000_000, rowHeight: 28, headerHeight: 30 };

describe("rows below the height limit", () => {
  test("an offset is the scroll position", () => {
    expect(offsetOf(view(1234), short)).toBe(1234);
    expect(scrollTopFor(view(0), 1234, short)).toBe(1234);
  });

  test("a row in view does not scroll, and a row out of view does", () => {
    const el = view(2800);
    revealRow(el, 105, short, 286);
    expect(el.scrollTop).toBe(2800);
    revealRow(el, 500, short, 286);
    expect(el.scrollTop).toBe(500 * 28 - 286);
  });
});

describe("rows above the height limit", () => {
  const height = tall.count * tall.rowHeight;

  test("both ends of the scroll range meet both ends of the rows", () => {
    expect(offsetOf(view(0), tall)).toBe(0);
    // The scroll content is MAX_HEIGHT plus the header.
    expect(offsetOf(view(MAX_HEIGHT + 30 - 630), tall)).toBeCloseTo(height - 600, 3);
  });

  test("every row can be brought into view", () => {
    for (const row of [0, 1, 999_999, 1_234_567, tall.count - 1]) {
      const el = view(row < 1000 ? MAX_HEIGHT : 0);
      revealRow(el, row, tall, 286);
      const offset = offsetOf(el, tall);
      expect(offset).toBeLessThanOrEqual(row * 28 + 0.001);
      // The browser limits scrollTop at the end, so the last row must fit at that limit too.
      expect(Math.min(offset, height - 600) + 600).toBeGreaterThanOrEqual((row + 1) * 28 - 0.001);
    }
  });
});
