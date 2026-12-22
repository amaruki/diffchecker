import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  onJump?: (index: number) => void;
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
export function DiffNav({ onPrev, onNext, onJump, total, current, noun, emptyText, keys = DIFF_KEYS }: DiffNavProps) {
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
      <div className="whitespace-nowrap text-[13px] tabular-nums" aria-live="polite">
        {total === 0 ? (
          <span className="text-muted-foreground">{emptyText}</span>
        ) : onJump ? (
          <form
            className="inline-flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem("position") as HTMLInputElement;
              onJump(field.valueAsNumber - 1);
              field.blur();
            }}
          >
            <Input
              key={`${current}:${total}`}
              name="position"
              type="number"
              inputMode="numeric"
              enterKeyHint="go"
              aria-label={`Go to ${lower}`}
              title={`Enter a ${lower} number and press Enter`}
              min={1}
              max={total}
              required
              defaultValue={current < 0 ? "" : current + 1}
              placeholder="–"
              className="min-h-7 px-1 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              style={{ width: `max(44px, ${String(total).length + 2}ch)` }}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => e.currentTarget.form?.reset()}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
            />
            <span className="text-muted-foreground">
              of {total.toLocaleString()} <span className="max-[900px]:sr-only">{total === 1 ? lower : lower + "s"}</span>
            </span>
          </form>
        ) : current < 0 ? (
          <span className="text-muted-foreground">
            0 / {total.toLocaleString()}
          </span>
        ) : (
          <>
            <strong className="font-semibold text-foreground">{(current + 1).toLocaleString()}</strong>
            <span className="text-muted-foreground"> / {total.toLocaleString()}</span>
          </>
        )}
      </div>
    </div>
  );
}
