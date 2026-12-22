import { SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { DiffNav, SEARCH_KEYS } from "./DiffNav";
import { lowerBound, upperBound } from "./navigation";
import type { SearchState } from "./sheetSearch";
import { spinner } from "./styles";

interface SheetSearchBarProps {
  text: string;
  onTextChange: (text: string) => void;
  state: SearchState;
  /** Sorted positions of the matches; see `stopKey`. */
  stops: Float64Array;
  /** Position of the selected cell, or -1. */
  current: number;
  onGoTo: (stop: number) => void;
}

/** Search field of the current sheet with Previous / Next over its matches. Wraps around at both ends. */
export function SheetSearchBar({ text, onTextChange, state, stops, current, onGoTo }: SheetSearchBarProps) {
  const next = () => {
    if (stops.length > 0) onGoTo(stops[upperBound(stops, current)] ?? stops[0]!);
  };
  const prev = () => {
    if (stops.length > 0) onGoTo(stops[(current < 0 ? stops.length : lowerBound(stops, current)) - 1] ?? stops[stops.length - 1]!);
  };
  const at = lowerBound(stops, current);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" role="search">
      <div className="relative min-w-0">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          type="search"
          aria-label="Search this sheet"
          title="Search this sheet"
          placeholder="Find a value…"
          className="min-h-8 w-48 pl-8"
          value={text}
          onChange={(e) => onTextChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.shiftKey) prev();
              else next();
            } else if (e.key === "Escape") {
              onTextChange("");
            }
          }}
        />
      </div>
      {state.status === "running" && (
        <span className="text-xs text-muted-foreground" role="status">
          <span className={spinner} /> Searching…
        </span>
      )}
      {state.status === "failed" && (
        <span className="text-xs text-remove wrap-anywhere" role="alert">
          {state.error}
        </span>
      )}
      {state.status === "done" && (
        <DiffNav onPrev={prev} onNext={next} total={stops.length} current={stops[at] === current ? at : -1} noun="Match" emptyText="No matches" keys={SEARCH_KEYS} />
      )}
    </div>
  );
}
