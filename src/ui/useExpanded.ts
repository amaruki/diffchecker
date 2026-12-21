import { useEffect, type RefObject } from "react";

/**
 * While `expanded`, the element covers the window: everything outside it becomes inert, so
 * keyboard focus cannot move to covered controls, and Escape calls `onExit`.
 */
export function useExpanded(ref: RefObject<HTMLElement | null>, expanded: boolean, onExit: () => void): void {
  useEffect(() => {
    if (!expanded) return;
    const covered: HTMLElement[] = [];
    for (let el = ref.current; el && el !== document.body; el = el.parentElement) {
      for (const sibling of el.parentElement?.children ?? []) {
        if (sibling === el || !(sibling instanceof HTMLElement) || sibling.inert) continue;
        sibling.inert = true;
        covered.push(sibling);
      }
    }
    return () => covered.forEach((el) => (el.inert = false));
  }, [ref, expanded]);

  useEffect(() => {
    if (!expanded) return;
    // Capture phase: a popover or search field that also handles Escape has not reacted yet.
    // A closing popover stays in the page for its animation, so only an open one counts.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[data-slot="popover-content"][data-open]')) return;
      if (e.target instanceof HTMLInputElement && e.target.value !== "") return;
      onExit();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [expanded, onExit]);
}
