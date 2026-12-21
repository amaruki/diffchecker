import { Button } from "@/components/ui/button";
import { Icon } from "./Icon";

interface NavKeys {
  /** Shown in the button's tooltip. */
  hint: string;
  /** Value for `aria-keyshortcuts`. */
  aria: string;
}

export const DIFF_KEYS = { prev: { hint: "p or k", aria: "p k Shift+F8" }, next: { hint: "n or j", aria: "n j F8" } };
export const SEARCH_KEYS = { prev: { hint: "Shift+Enter", aria: "Shift+Enter" }, next: { hint: "Enter", aria: "Enter" } };

interface DiffNavProps {
  onPrev: () => void;
  onNext: () => void;
  /** Number of navigation stops. */
  total: number;
  /** Index of the current stop, or -1 when the selection is not on one. */
  current: number;
  /** Singular noun for one stop: "Difference", "Change". */
  noun: string;
  emptyText: string;
  keys?: { prev: NavKeys; next: NavKeys };
}

/** Previous / Next buttons with the position counter. Shared by both modes and by search. */
export function DiffNav({ onPrev, onNext, total, current, noun, emptyText, keys = DIFF_KEYS }: DiffNavProps) {
  const lower = noun.toLowerCase();
  return (
    <div className="flex items-center gap-2" role="group" aria-label={`${noun} navigation`}>
      <div className="inline-flex items-center">
        <Button
          variant="outline"
          size="icon-xs"
          className="rounded-r-none border-r-0 shadow-none"
          onClick={onPrev}
          disabled={total === 0}
          aria-label={`Previous ${lower}`}
          title={`Previous ${lower} (${keys.prev.hint})`}
          aria-keyshortcuts={keys.prev.aria}
        >
          <Icon name="up" size={14} />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          className="rounded-l-none shadow-none"
          onClick={onNext}
          disabled={total === 0}
          aria-label={`Next ${lower}`}
          title={`Next ${lower} (${keys.next.hint})`}
          aria-keyshortcuts={keys.next.aria}
        >
          <Icon name="down" size={14} />
        </Button>
      </div>
      <span className="whitespace-nowrap font-mono text-xs tabular-nums" aria-live="polite">
        {total === 0 ? (
          <span className="font-sans text-muted-foreground">{emptyText}</span>
        ) : current < 0 ? (
          <span className="font-sans text-muted-foreground">
            0 / {total.toLocaleString()}
          </span>
        ) : (
          <>
            <strong className="font-semibold text-foreground">{(current + 1).toLocaleString()}</strong>
            <span className="text-muted-foreground"> / {total.toLocaleString()}</span>
          </>
        )}
      </span>
    </div>
  );
}
