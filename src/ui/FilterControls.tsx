import { ChevronDownIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { EmptyOperator, FilterCondition, ValueOperator } from "../core/filterRows";
import type { SheetRowMasks } from "../worker/protocol";
import { columnName } from "./columns";
import { spinner } from "./styles";
import { plural } from "./summary";
import type { RequestState } from "./useWorkerRequest";

type Operator = ValueOperator | EmptyOperator;

const OPERATORS: ReadonlyArray<readonly [Operator, string]> = [
  ["contains", "contains"],
  ["notContains", "does not contain"],
  ["equals", "equals"],
  ["notEquals", "does not equal"],
  ["empty", "is empty"],
  ["notEmpty", "is not empty"],
];

interface FilterControlsProps {
  columnCount: number;
  /** Text in the first row of a column, which names it in most sheets; "" when empty. */
  header: (column: number) => string;
  conditions: readonly FilterCondition[];
  onChange: (conditions: FilterCondition[]) => void;
  state: RequestState<SheetRowMasks>;
  /** Rows shown in the grid while the filter is on. */
  shownRows: number;
}

/** Chooses the rows of the current sheet that are shown. The comparison itself does not change. */
export function FilterControls(props: FilterControlsProps) {
  const [open, setOpen] = useState(false);
  const { state, shownRows, onChange } = props;
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        Filter
          {state.status === "running" && <span className={spinner} role="status" aria-label="Filtering" />}
          {state.status === "done" && <Badge tone="accent">{plural(shownRows, "row")}</Badge>}
          <ChevronDownIcon className="text-muted-foreground" aria-hidden />
        </PopoverTrigger>
        <PopoverContent className="w-[36rem]">
          <ConditionForm
            {...props}
            onChange={(next) => {
              setOpen(false);
              onChange(next);
            }}
          />
        </PopoverContent>
      </Popover>
      {state.status === "failed" && (
        <span className="text-xs text-remove wrap-anywhere" role="alert">
          {state.error}
        </span>
      )}
    </>
  );
}

/** A row of the form. It keeps the typed value while the operator is one that needs none. */
interface Draft {
  id: number;
  column: number;
  operator: Operator;
  value: string;
}

const needsValue = (operator: Operator): operator is ValueOperator => operator !== "empty" && operator !== "notEmpty";

function toCondition({ column, operator, value }: Draft): FilterCondition {
  return needsValue(operator) ? { column, operator, value: value.trim() } : { column, operator };
}

function ConditionForm({ columnCount, header, conditions, onChange }: FilterControlsProps) {
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    conditions.length === 0
      ? [{ id: 0, column: 0, operator: "contains", value: "" }]
      : conditions.map((c, id) => ({ id, column: c.column, operator: c.operator, value: "value" in c ? c.value : "" })),
  );
  const complete = drafts.every((d) => !needsValue(d.operator) || d.value.trim() !== "");
  const update = (id: number, change: Partial<Draft>) => setDrafts(drafts.map((d) => (d.id === id ? { ...d, ...change } : d)));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) onChange(drafts.map(toCondition));
      }}
    >
      <PopoverTitle className="px-3 pt-3 pb-2">Show rows where</PopoverTitle>
      <div className="workbench-scroll flex max-h-[min(20rem,50svh)] flex-col gap-3 overflow-auto overscroll-contain px-3 py-1">
        {drafts.map((draft) => (
          <div key={draft.id} className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-[1_1_10rem]">
              <NativeSelect aria-label="Column" value={draft.column} onChange={(e) => update(draft.id, { column: Number(e.currentTarget.value) })}>
                {Array.from({ length: columnCount }, (_, c) => (
                  <NativeSelectOption key={c} value={c}>
                    {[columnName(c), header(c)].filter(Boolean).join(" · ")}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="min-w-0 flex-[1_1_8rem]">
              <NativeSelect
                aria-label="Condition"
                value={draft.operator}
                onChange={(e) => {
                  const operator = OPERATORS.find(([id]) => id === e.currentTarget.value)?.[0];
                  if (operator) update(draft.id, { operator });
                }}
              >
                {OPERATORS.map(([id, label]) => (
                  <NativeSelectOption key={id} value={id}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {needsValue(draft.operator) && (
              <Input
                aria-label="Value"
                className="w-auto flex-[1_1_8rem]"
                value={draft.value}
                onChange={(e) => update(draft.id, { value: e.currentTarget.value })}
              />
            )}
            {drafts.length > 1 && (
              <Button variant="ghost" size="icon-xs" aria-label="Remove condition" onClick={() => setDrafts(drafts.filter((d) => d.id !== draft.id))}>
                <XIcon aria-hidden />
              </Button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border p-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDrafts([...drafts, { id: Math.max(...drafts.map((d) => d.id)) + 1, column: 0, operator: "contains", value: "" }])}
        >
          Add condition
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {conditions.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => onChange([])}>
              Clear filter
            </Button>
          )}
          <Button type="submit" size="sm" disabled={!complete}>
            Apply
          </Button>
        </div>
      </div>
    </form>
  );
}
