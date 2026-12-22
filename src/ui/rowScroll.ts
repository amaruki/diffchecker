import { elementScroll, observeElementOffset, useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { useLayoutEffect, useReducer, type RefObject } from "react";

/**
 * Scrolling through more rows than an element can be tall. Firefox limits an element to about
 * 17.9 million pixels and Chrome to 33.5 million, which two unrelated sheets can exceed. Above
 * MAX_HEIGHT the element stays at that height, and its scroll position stands for a larger offset.
 * An offset is the distance in pixels from the first row as if there were no limit.
 */
export const MAX_HEIGHT = 16_000_000;

export interface RowGeometry {
  count: number;
  rowHeight: number;
  /** Height above the first row inside the scroll content (a sticky header). */
  headerHeight: number;
}

type Scroller = Pick<HTMLElement, "scrollTop" | "clientHeight">;

const heightOf = ({ count, rowHeight }: RowGeometry): number => count * rowHeight;

/** Offset pixels per scrolled pixel, so that both ends of the range meet. */
function scaleOf(el: Scroller, rows: RowGeometry): number {
  const height = heightOf(rows);
  if (height <= MAX_HEIGHT) return 1;
  const view = el.clientHeight - rows.headerHeight;
  return (height - view) / (MAX_HEIGHT - view);
}

export const offsetOf = (el: Scroller, rows: RowGeometry): number => el.scrollTop * scaleOf(el, rows);

export const scrollTopFor = (el: Scroller, offset: number, rows: RowGeometry): number => offset / scaleOf(el, rows);

/** The rows to render, and where to place them inside an element of `height` pixels. */
export function useRowScroll(
  scrollRef: RefObject<HTMLDivElement | null>,
  { count, rowHeight, headerHeight }: RowGeometry,
  overscan: number,
): { items: VirtualItem[]; height: number; topOf: (item: VirtualItem) => number } {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const isScaled = count * rowHeight > MAX_HEIGHT;
  const rowV = useVirtualizer<HTMLDivElement, Element>({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan,
    useFlushSync: false,
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (_, isScrolling) => {
        const rows = { count: instance.options.count, rowHeight, headerHeight };
        report(offsetOf(instance.scrollElement!, rows), isScrolling);
        // Scaled rows move by more than the element scrolled, so each step needs new places.
        if (heightOf(rows) > MAX_HEIGHT) render();
      }),
    scrollToFn: (offset, { adjustments = 0, behavior }, instance) => {
      const rows = { count: instance.options.count, rowHeight, headerHeight };
      const el = instance.scrollElement;
      if (el) elementScroll(scrollTopFor(el, offset + adjustments, rows), { behavior }, instance);
    },
  });

  // Another number of rows changes the scale. Keep the offset, which the rendered rows belong to.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && isScaled) el.scrollTop = scrollTopFor(el, rowV.scrollOffset ?? 0, { count, rowHeight, headerHeight });
  }, [scrollRef, rowV, isScaled, count, rowHeight, headerHeight]);

  const el = scrollRef.current;
  const offset = rowV.scrollOffset ?? 0;
  const shift = el && isScaled ? offset - scrollTopFor(el, offset, { count, rowHeight, headerHeight }) : 0;
  return {
    items: rowV.getVirtualItems(),
    height: headerHeight + Math.min(MAX_HEIGHT, count * rowHeight),
    topOf: (item) => headerHeight + item.start - shift,
  };
}

/** Puts a row `above` pixels below the top of the view, unless it is in view already. */
export function revealRow(el: Scroller, row: number, rows: RowGeometry, above: number): void {
  const top = row * rows.rowHeight;
  const view = el.clientHeight - rows.headerHeight;
  const offset = offsetOf(el, rows);
  if (top < offset || top + rows.rowHeight > offset + view) el.scrollTop = scrollTopFor(el, Math.max(0, top - above), rows);
}
