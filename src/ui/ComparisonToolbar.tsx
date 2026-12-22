import { Badge } from "@/components/ui/badge";
import { useId, type ReactNode } from "react";
import { ChevronDownIcon, LockKeyholeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FieldGroup, FieldLabel } from "@/components/ui/field";
import { toolRow } from "./styles";

interface ComparisonToolbarProps {
  /** Shown at the start of the row. */
  lead?: ReactNode;
  intake?: boolean;
  compact?: boolean;
  children: ReactNode;
  actions: ReactNode;
  filter: ReactNode;
  customized: boolean;
  /** Optional expandable sub-row or inline status message below the main toolbar row. */
  subrow?: ReactNode;
}

export function ComparisonToolbar({ lead, intake, compact, children, actions, filter, customized, subrow }: ComparisonToolbarProps) {
  return (
    <Collapsible className="shrink-0" role="region" aria-label="Comparison controls">
      <div className={intake ? "flex flex-wrap items-center justify-between gap-1" : toolRow}>
        {lead}
        {intake && <div className="flex flex-wrap items-center gap-1 max-sm:[&_button]:px-0.5">{actions}</div>}
        <div className={compact ? "hidden min-[901px]:contents" : "contents"}>
          {filter && <div className="mr-2 flex flex-wrap items-center gap-x-3 empty:hidden">{filter}</div>}
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" />} className={intake ? "group/settings max-sm:px-1" : "group/settings"}>
            Settings
            {customized && <Badge tone="accent">Custom</Badge>}
            <ChevronDownIcon className="text-muted-foreground motion-safe:transition-transform group-data-panel-open/settings:rotate-180" aria-hidden />
          </CollapsibleTrigger>
          {!intake && <div className="ml-auto flex flex-wrap items-center gap-1 max-sm:ml-0">{actions}</div>}
        </div>
      </div>
      {subrow}
      <CollapsibleContent keepMounted className={compact ? "max-[900px]:hidden" : undefined}>
        <FieldGroup className="grid items-start gap-x-8 gap-y-4 border-b border-border bg-surface-subtle px-3 pt-3 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          {children}
        </FieldGroup>
      </CollapsibleContent>
      {intake && (
        <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <LockKeyholeIcon className="size-3.5" aria-hidden /> Files stay in your browser
        </p>
      )}
    </Collapsible>
  );
}

interface ComparisonCheckboxProps {
  children: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
}

export function ComparisonCheckbox({ children, checked, onChange }: ComparisonCheckboxProps) {
  const id = useId();
  return (
    <div className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-10">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} />
      <FieldLabel htmlFor={id} className="flex min-h-8 min-w-0 flex-1 cursor-pointer select-none items-center text-[13px] font-normal text-foreground pointer-coarse:min-h-10">
        {children}
      </FieldLabel>
    </div>
  );
}
