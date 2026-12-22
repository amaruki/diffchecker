import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const tones = {
  add: "bg-add-tint text-add",
  rem: "bg-remove-tint text-remove",
  chg: "bg-change-tint text-change",
  neutral: "bg-muted text-muted-foreground",
  accent: "bg-signal-subtle text-accent-foreground",
} as const;

export function Badge({
  className,
  tone = "neutral",
  ...props
}: ComponentProps<"span"> & { tone?: keyof typeof tones }) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] font-medium leading-tight tabular-nums",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
